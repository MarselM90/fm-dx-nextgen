'use strict';

/**
 * Local FM Spectrum Cache & Hardware Scan Cooldown Store (Step 2b-2).
 * - Parses TEF6686 raw band scan responses (U87500=12.4,87550=13.0,...).
 * - Persists normalized spectrum traces per antenna atomically to data/spectrum_cache.json.
 * - Enforces global + per-socket-IP scan cooldown to protect tuner hardware from spam.
 */

const fs = require('fs');
const path = require('path');

const MAX_SPECTRUM_POINTS = 2000;
const ALLOWED_ANTENNAS = new Set(['0', '1', '2', '3']);
const GLOBAL_SCAN_COOLDOWN_MS = 10 * 1000;
const VISITOR_IP_SCAN_COOLDOWN_MS = 15 * 1000;

function normalizeAntKey(antIdx) {
    const n = parseInt(antIdx, 10);
    if (Number.isFinite(n) && n >= 0 && n <= 3) return String(n);
    return '0';
}

function normalizeSpectrumPoints(rawPoints) {
    if (!Array.isArray(rawPoints)) return [];
    const byFreq = new Map();
    for (let i = 0; i < rawPoints.length && byFreq.size < MAX_SPECTRUM_POINTS; i++) {
        const item = rawPoints[i];
        if (!item || typeof item !== 'object') continue;
        const fRaw = parseFloat(item.freq);
        const sRaw = parseFloat(item.sig !== undefined ? item.sig : item.y);
        if (!Number.isFinite(fRaw) || !Number.isFinite(sRaw)) continue;
        const f = Number(fRaw.toFixed(3));
        if (f < 64.0 || f > 108.5) continue;
        const s = Number(Math.max(-40.0, Math.min(140.0, sRaw)).toFixed(1));
        byFreq.set(f, { freq: f, sig: s });
    }
    return Array.from(byFreq.values()).sort((a, b) => a.freq - b.freq);
}

/**
 * Parses TEF6686 hardware scan response payload (portion after leading 'U').
 * Handles trailing firmware markers such as "Z0", stray commas, or whitespace.
 */
function parseSpectrumRawString(rawU) {
    if (typeof rawU !== 'string' || !rawU.includes('=')) return [];
    let cleaned = rawU.replace(/\s+/g, '');
    if (/Z.$/.test(cleaned)) cleaned = cleaned.slice(0, -2);
    cleaned = cleaned.replace(/,+$/, '').replace(/[^\d.-]+$/, '');

    const points = [];
    const pairs = cleaned.split(',');
    for (let i = 0; i < pairs.length && points.length < MAX_SPECTRUM_POINTS; i++) {
        const pair = pairs[i];
        const eqIdx = pair.indexOf('=');
        if (eqIdx <= 0) continue;
        const khz = parseInt(pair.slice(0, eqIdx), 10);
        const sig = parseFloat(pair.slice(eqIdx + 1));
        if (!Number.isFinite(khz) || !Number.isFinite(sig)) continue;
        const mhz = khz / 1000;
        if (mhz < 64.0 || mhz > 108.5) continue;
        points.push({
            freq: Number(mhz.toFixed(3)),
            sig: Number(Math.max(-40.0, Math.min(140.0, sig)).toFixed(1))
        });
    }
    return normalizeSpectrumPoints(points);
}

function summarizePoints(points) {
    if (!Array.isArray(points) || points.length === 0) {
        return { count: 0, minFreq: null, maxFreq: null, minSig: null, maxSig: null, peakFreq: null };
    }
    let minSig = Infinity;
    let maxSig = -Infinity;
    let peakFreq = null;
    for (const pt of points) {
        if (pt.sig < minSig) minSig = pt.sig;
        if (pt.sig > maxSig) {
            maxSig = pt.sig;
            peakFreq = pt.freq;
        }
    }
    return {
        count: points.length,
        minFreq: points[0].freq,
        maxFreq: points[points.length - 1].freq,
        minSig: Number(minSig.toFixed(1)),
        maxSig: Number(maxSig.toFixed(1)),
        peakFreq
    };
}

function createSpectrumStore({
    configStore,
    logger,
    globalCooldownMs = GLOBAL_SCAN_COOLDOWN_MS,
    visitorIpCooldownMs = VISITOR_IP_SCAN_COOLDOWN_MS
}) {
    const cachePath = path.join(configStore.dataDir, 'spectrum_cache.json');
    const byAnt = new Map(); // '0'..'3' -> { spectrum: [...], timestamp: ms, stepKhz, bwHz }
    let lastGlobalScanMs = 0;
    const lastScanByIp = new Map();

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [ip, until] of lastScanByIp.entries()) {
            if (now >= until) lastScanByIp.delete(ip);
        }
    }, 60 * 1000);
    if (cleanupTimer.unref) cleanupTimer.unref();

    function load() {
        byAnt.clear();
        try {
            if (!fs.existsSync(cachePath)) return;
            const rawText = fs.readFileSync(cachePath, 'utf8');
            const parsed = JSON.parse(rawText);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

            if (parsed.byAnt && typeof parsed.byAnt === 'object' && !Array.isArray(parsed.byAnt)) {
                for (const key of Object.keys(parsed.byAnt)) {
                    if (!ALLOWED_ANTENNAS.has(key)) continue;
                    const entry = parsed.byAnt[key];
                    if (!entry || typeof entry !== 'object') continue;
                    const pts = normalizeSpectrumPoints(entry.spectrum);
                    if (pts.length >= 10) {
                        byAnt.set(key, {
                            spectrum: pts,
                            timestamp: Number(entry.timestamp) || Date.now(),
                            stepKhz: Number(entry.stepKhz) || 50,
                            bwHz: Number(entry.bwHz) || 56000
                        });
                    }
                }
            } else if (Array.isArray(parsed.spectrum)) {
                const pts = normalizeSpectrumPoints(parsed.spectrum);
                if (pts.length >= 10) {
                    const key = normalizeAntKey(parsed.ant);
                    byAnt.set(key, {
                        spectrum: pts,
                        timestamp: Number(parsed.timestamp) || Date.now(),
                        stepKhz: Number(parsed.stepKhz) || 50,
                        bwHz: Number(parsed.bwHz) || 56000
                    });
                }
            }

            if (logger && byAnt.size > 0) {
                const totalEntries = Array.from(byAnt.entries())
                    .map(([k, v]) => `ANT${Number(k) + 1}:${v.spectrum.length}`)
                    .join(', ');
                logger.info(`[Spectrum] Loaded cached FM spectrum (${totalEntries}) from data/spectrum_cache.json`);
            }
        } catch (err) {
            if (logger) logger.warn('[Spectrum] Could not load data/spectrum_cache.json:', err.message);
        }
    }

    function persistToDisk(lastAntKey) {
        try {
            fs.mkdirSync(configStore.dataDir, { recursive: true });
            const serializedByAnt = {};
            for (const [k, v] of byAnt.entries()) {
                serializedByAnt[k] = {
                    spectrum: v.spectrum,
                    timestamp: v.timestamp,
                    stepKhz: v.stepKhz,
                    bwHz: v.bwHz
                };
            }
            const active = byAnt.get(lastAntKey) || null;
            const payload = JSON.stringify({
                schemaVersion: 1,
                ant: Number(lastAntKey),
                timestamp: active ? active.timestamp : Date.now(),
                byAnt: serializedByAnt
            });
            const tmpPath = `${cachePath}.${process.pid}.tmp`;
            fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tmpPath, cachePath);
        } catch (err) {
            if (logger) logger.warn('[Spectrum] Could not save data/spectrum_cache.json:', err.message);
        }
    }

    function saveForAntenna(antIdx, points, { timestamp = Date.now(), stepKhz = 50, bwHz = 56000 } = {}) {
        const key = normalizeAntKey(antIdx);
        const clean = normalizeSpectrumPoints(points);
        if (clean.length < 10) return null;
        const record = {
            spectrum: clean,
            timestamp: Number(timestamp) || Date.now(),
            stepKhz,
            bwHz
        };
        byAnt.set(key, record);
        persistToDisk(key);
        return getForAntenna(key);
    }

    function getForAntenna(antIdx) {
        const key = normalizeAntKey(antIdx);
        const rec = byAnt.get(key);
        if (!rec) {
            return {
                ant: Number(key),
                spectrum: [],
                timestamp: 0,
                stepKhz: 50,
                bwHz: 56000,
                ...summarizePoints([])
            };
        }
        return {
            ant: Number(key),
            spectrum: rec.spectrum.map((p) => ({ freq: p.freq, sig: p.sig })),
            timestamp: rec.timestamp,
            stepKhz: rec.stepKhz,
            bwHz: rec.bwHz,
            ...summarizePoints(rec.spectrum)
        };
    }

    function getAllMeta() {
        const out = {};
        for (const [k, v] of byAnt.entries()) {
            out[k] = {
                ant: Number(k),
                timestamp: v.timestamp,
                stepKhz: v.stepKhz,
                bwHz: v.bwHz,
                ...summarizePoints(v.spectrum)
            };
        }
        return out;
    }

    function checkScanCooldown(socketIp, isAdmin = false) {
        const now = Date.now();
        const globalWait = (lastGlobalScanMs + globalCooldownMs) - now;
        if (globalWait > 0) {
            return {
                allowed: false,
                scope: 'global',
                retryAfterSec: Math.max(1, Math.ceil(globalWait / 1000))
            };
        }
        if (!isAdmin && socketIp) {
            const ipUntil = lastScanByIp.get(socketIp) || 0;
            const ipWait = ipUntil - now;
            if (ipWait > 0) {
                return {
                    allowed: false,
                    scope: 'ip',
                    retryAfterSec: Math.max(1, Math.ceil(ipWait / 1000))
                };
            }
        }
        return { allowed: true, retryAfterSec: 0 };
    }

    function markScanTriggered(socketIp, isAdmin = false) {
        const now = Date.now();
        lastGlobalScanMs = now;
        if (!isAdmin && socketIp) {
            lastScanByIp.set(socketIp, now + visitorIpCooldownMs);
        }
    }

    function resetCooldowns() {
        lastGlobalScanMs = 0;
        lastScanByIp.clear();
    }

    load();

    return {
        load,
        saveForAntenna,
        getForAntenna,
        getAllMeta,
        checkScanCooldown,
        markScanTriggered,
        resetCooldowns,
        parseSpectrumRawString,
        normalizeSpectrumPoints,
        summarizePoints,
        cachePath
    };
}

module.exports = {
    createSpectrumStore,
    parseSpectrumRawString,
    normalizeSpectrumPoints,
    summarizePoints
};
