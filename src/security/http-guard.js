'use strict';

/**
 * HTTP & network security guards:
 * - LAN-only mode enforcement (default ON for beta)
 * - CSP & hardening headers
 * - Same-Origin CSRF checks on mutating requests
 * - Rate limiting with automatic cleanup
 * - Safe JSON body parser (prototype-pollution filter + size limit)
 * - Safe static path resolver (realpath anti-traversal)
 * - SSRF guard for any future external URLs
 */

const fs = require('fs');
const net = require('net');
const path = require('path');
const { URL } = require('url');

function normalizeIp(rawIp) {
    let ip = String(rawIp || '').trim();
    if (!ip) return '';
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    if (ip === '::1') return '127.0.0.1';
    return ip.toLowerCase();
}

function isLoopbackIp(rawIp) {
    const ip = normalizeIp(rawIp);
    return ip === '127.0.0.1' || ip === 'localhost' || ip.startsWith('127.');
}

function isPrivateOrLanIp(rawIp) {
    const ip = normalizeIp(rawIp);
    if (!ip) return false;
    if (isLoopbackIp(ip)) return true;

    if (net.isIPv4(ip)) {
        const parts = ip.split('.').map((p) => parseInt(p, 10));
        if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return false;
        const [a, b] = parts;
        if (a === 10) return true; // 10.0.0.0/8
        if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 169 && b === 254) return true; // link-local
        return false;
    }

    if (net.isIPv6(ip)) {
        if (ip === '::1') return true;
        if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
        if (ip.startsWith('fe80:')) return true; // link-local
        return false;
    }

    return false;
}

function getClientIp(req) {
    const sockIp = normalizeIp(req && req.socket ? req.socket.remoteAddress : '');
    return sockIp || 'unknown';
}

function isRequestSecure(req) {
    if (req && req.socket && req.socket.encrypted) return true;
    // Only trust X-Forwarded-Proto if the immediate peer is loopback
    const sockIp = getClientIp(req);
    if (isLoopbackIp(sockIp) && req && req.headers) {
        return String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
    }
    return false;
}

function applySecurityHeaders(res, options = {}) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');

    const csp = options.csp || [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' ws: wss:",
        "media-src 'self' blob:",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'"
    ].join('; ');
    res.setHeader('Content-Security-Policy', csp);
}

function isSameOrigin(req, currentPort) {
    if (!req || !req.headers) return false;
    const secFetch = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
    if (secFetch === 'cross-site') return false;

    const reqHost = String(req.headers.host || '').trim().toLowerCase();
    const allowedHosts = new Set([
        `localhost:${currentPort}`,
        `127.0.0.1:${currentPort}`
    ]);
    if (reqHost) allowedHosts.add(reqHost);

    const origin = String(req.headers.origin || '').trim();
    if (origin) {
        if (origin.toLowerCase() === 'null') return false;
        try {
            const u = new URL(origin);
            if (!allowedHosts.has(u.host.toLowerCase())) return false;
        } catch (e) {
            return false;
        }
    }

    const referer = String(req.headers.referer || '').trim();
    if (referer) {
        try {
            const u = new URL(referer);
            if (!allowedHosts.has(u.host.toLowerCase())) return false;
        } catch (e) {
            return false;
        }
    }

    return true;
}

function stripDangerousKeys(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(stripDangerousKeys);
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        out[k] = stripDangerousKeys(v);
    }
    return out;
}

function readJsonBody(req, maxBytes = 65536) {
    return new Promise((resolve, reject) => {
        let total = 0;
        let chunks = [];
        let settled = false;

        req.on('error', (err) => {
            if (!settled) {
                settled = true;
                reject(Object.assign(new Error(err.message || 'Stream error'), { status: 400 }));
            }
        });

        req.on('data', (chunk) => {
            if (settled) return;
            total += chunk.length;
            if (total > maxBytes) {
                settled = true;
                req.destroy();
                reject(Object.assign(new Error('Payload too large'), { status: 413 }));
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', () => {
            if (settled) return;
            settled = true;
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) return resolve({});
            try {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    return reject(Object.assign(new Error('JSON body must be an object'), { status: 400 }));
                }
                resolve(stripDangerousKeys(parsed));
            } catch (e) {
                reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
            }
        });
    });
}

function createRateLimiter() {
    const buckets = new Map();

    const timer = setInterval(() => {
        const now = Date.now();
        for (const [k, entry] of buckets.entries()) {
            if (!entry || entry.resetAt <= now) buckets.delete(k);
        }
    }, 60 * 1000);
    if (timer.unref) timer.unref();

    function consume(key, maxHits, windowMs) {
        const now = Date.now();
        let entry = buckets.get(key);
        if (!entry || entry.resetAt <= now) {
            entry = { count: 1, resetAt: now + windowMs };
            buckets.set(key, entry);
            return { allowed: true, retryAfterSec: 0 };
        }
        if (entry.count >= maxHits) {
            return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
        }
        entry.count += 1;
        return { allowed: true, retryAfterSec: 0 };
    }

    return { consume };
}

function resolveSafeStaticFile(baseDir, rawRelPath) {
    if (!rawRelPath || typeof rawRelPath !== 'string' || rawRelPath.includes('\0')) return null;
    const segments = rawRelPath.split(/[\\/]+/).filter(Boolean);
    if (segments.length === 0) return null;
    if (segments.some((s) => s === '.' || s === '..' || s.startsWith('.'))) return null;

    let realBase;
    try {
        realBase = fs.realpathSync(baseDir);
    } catch (e) {
        return null;
    }

    const candidate = path.resolve(realBase, ...segments);
    if (candidate !== realBase && !candidate.startsWith(realBase + path.sep)) return null;

    try {
        const realTarget = fs.realpathSync(candidate);
        if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) return null;
        const st = fs.statSync(realTarget);
        if (!st.isFile()) return null;
        return realTarget;
    } catch (e) {
        return null;
    }
}

/**
 * SSRF protection for any external URLs configured by Admin.
 * Blocks non-http(s), credentials in URL, localhost, and private RFC1918/link-local IPs.
 */
function isSafeExternalHttpUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    try {
        const u = new URL(urlStr.trim());
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
        if (u.username || u.password) return false;
        const host = u.hostname.toLowerCase();
        if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
        if (isPrivateOrLanIp(host)) return false;
        return true;
    } catch (e) {
        return false;
    }
}

function sendJson(res, status, payload, extraHeaders = {}) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders
    });
    res.end(JSON.stringify(payload));
}

module.exports = {
    normalizeIp,
    isLoopbackIp,
    isPrivateOrLanIp,
    getClientIp,
    isRequestSecure,
    applySecurityHeaders,
    isSameOrigin,
    readJsonBody,
    createRateLimiter,
    resolveSafeStaticFile,
    isSafeExternalHttpUrl,
    sendJson
};
