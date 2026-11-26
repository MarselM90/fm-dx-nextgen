'use strict';

/**
 * Authentication, scrypt password hashing, persistent HMAC session cookies,
 * server-side revocable sessions, per-IP progressive brute-force lockout,
 * and First-Run Setup PIN.
 *
 * Login progressive lockout thresholds (applied strictly per client IP):
 *   - 3 failed attempts  -> 15 seconds
 *   - 5 failed attempts  -> 60 seconds
 *   - 8 failed attempts  -> 5 minutes (300s)
 *   - 10+ failed attempts -> 15 minutes (900s)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };
const SESSION_COOKIE_NAME = 'ng_sid';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PIN_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function hashPassword(plainPassword) {
    const pwd = String(plainPassword || '');
    if (pwd.length < 1) throw new Error('Password cannot be empty');
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(pwd, salt, SCRYPT_PARAMS.keylen, {
        N: SCRYPT_PARAMS.N,
        r: SCRYPT_PARAMS.r,
        p: SCRYPT_PARAMS.p
    }).toString('hex');
    return `scrypt$N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$${salt}$${derived}`;
}

function verifyPassword(plainPassword, storedHash) {
    if (!plainPassword || !storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split('$');
    if (parts.length !== 4 || parts[0] !== 'scrypt') return false;

    const paramStr = parts[1];
    const salt = parts[2];
    const expectedHex = parts[3];
    if (!salt || !expectedHex || !/^[a-f0-9]+$/i.test(expectedHex)) return false;

    let N = SCRYPT_PARAMS.N;
    let r = SCRYPT_PARAMS.r;
    let p = SCRYPT_PARAMS.p;
    for (const kv of paramStr.split(',')) {
        const [k, v] = kv.split('=');
        const num = parseInt(v, 10);
        if (!Number.isFinite(num)) continue;
        if (k === 'N') N = num;
        else if (k === 'r') r = num;
        else if (k === 'p') p = num;
    }

    try {
        const expectedBuf = Buffer.from(expectedHex, 'hex');
        const actualBuf = crypto.scryptSync(String(plainPassword), salt, expectedBuf.length, { N, r, p });
        if (actualBuf.length !== expectedBuf.length) return false;
        return crypto.timingSafeEqual(actualBuf, expectedBuf);
    } catch (e) {
        return false;
    }
}

function timingSafeEqualStr(a, b) {
    const hA = crypto.createHash('sha256').update(String(a || ''), 'utf8').digest();
    const hB = crypto.createHash('sha256').update(String(b || ''), 'utf8').digest();
    return crypto.timingSafeEqual(hA, hB);
}

function generateSetupPin() {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let i = 0; i < 8; i++) {
        raw += PIN_CHARSET[bytes[i] % PIN_CHARSET.length];
    }
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function loadOrCreateHmacKey(dataDir) {
    const keyPath = path.join(dataDir, '.session.key');
    try {
        if (fs.existsSync(keyPath)) {
            const hex = fs.readFileSync(keyPath, 'utf8').trim();
            if (/^[a-f0-9]{64}$/i.test(hex)) {
                return Buffer.from(hex, 'hex');
            }
        }
    } catch (e) {}

    const key = crypto.randomBytes(32);
    try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(keyPath, key.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600 });
        if (process.platform !== 'win32') {
            try { fs.chmodSync(keyPath, 0o600); } catch (e) {}
        }
    } catch (e) {}
    return key;
}

function parseCookies(req) {
    const out = {};
    const header = (req && req.headers && req.headers.cookie) || '';
    for (const part of header.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) out[k] = v;
    }
    return out;
}

function createAuthManager({ configStore, logger }) {
    const hmacKey = loadOrCreateHmacKey(configStore.dataDir);
    const sessions = new Map(); // sid -> { role: 'admin'|'tune', ip, createdAt, expiresAt }
    const loginFailuresByIp = new Map(); // normalizedIp -> { count, lockedUntil, lastFailAt }
    const setupPinFailuresByIp = new Map(); // normalizedIp -> { count, lockedUntil }

    let setupPin = configStore.get().setupCompleted ? null : generateSetupPin();

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [sid, sess] of sessions.entries()) {
            if (!sess || sess.expiresAt <= now) sessions.delete(sid);
        }
        for (const [ip, rec] of loginFailuresByIp.entries()) {
            if (!rec || (now - rec.lastFailAt > 30 * 60 * 1000 && rec.lockedUntil <= now)) {
                loginFailuresByIp.delete(ip);
            }
        }
        for (const [ip, rec] of setupPinFailuresByIp.entries()) {
            if (!rec || rec.lockedUntil <= now) setupPinFailuresByIp.delete(ip);
        }
    }, 60 * 1000);
    if (cleanupTimer.unref) cleanupTimer.unref();

    function signSid(sid) {
        const sig = crypto.createHmac('sha256', hmacKey).update(sid).digest('base64url');
        return `${sid}.${sig}`;
    }

    function verifySignedCookie(rawValue) {
        if (!rawValue || typeof rawValue !== 'string') return null;
        const dot = rawValue.indexOf('.');
        if (dot <= 0) return null;
        const sid = rawValue.slice(0, dot);
        const sig = rawValue.slice(dot + 1);
        if (!sid || !sig) return null;
        const expected = crypto.createHmac('sha256', hmacKey).update(sid).digest('base64url');
        if (!timingSafeEqualStr(sig, expected)) return null;
        const sess = sessions.get(sid);
        if (!sess) return null;
        if (sess.expiresAt <= Date.now()) {
            sessions.delete(sid);
            return null;
        }
        return { sid, ...sess };
    }

    function buildCookieHeader(value, maxAgeSec, isSecure) {
        const attrs = [
            `${SESSION_COOKIE_NAME}=${value}`,
            'Path=/',
            'HttpOnly',
            'SameSite=Strict',
            `Max-Age=${maxAgeSec}`
        ];
        if (isSecure) attrs.push('Secure');
        return attrs.join('; ');
    }

    function createSession(role, ip, isSecure) {
        const sid = crypto.randomBytes(24).toString('base64url');
        const now = Date.now();
        sessions.set(sid, {
            role,
            ip: String(ip || 'unknown'),
            createdAt: now,
            expiresAt: now + SESSION_TTL_MS
        });
        return {
            sid,
            cookieHeader: buildCookieHeader(signSid(sid), Math.floor(SESSION_TTL_MS / 1000), isSecure)
        };
    }

    function revokeSessionFromRequest(req, isSecure) {
        const cookies = parseCookies(req);
        const sess = verifySignedCookie(cookies[SESSION_COOKIE_NAME]);
        if (sess) sessions.delete(sess.sid);
        return buildCookieHeader('', 0, isSecure);
    }

    function revokeAllSessions(roleFilter = null) {
        for (const [sid, sess] of sessions.entries()) {
            if (!roleFilter || sess.role === roleFilter) {
                sessions.delete(sid);
            }
        }
    }

    function getAuthFromRequest(req) {
        const cookies = parseCookies(req);
        const sess = verifySignedCookie(cookies[SESSION_COOKIE_NAME]);
        if (!sess) {
            return { isAdmin: false, isTune: false, role: 'guest', sid: null };
        }
        if (sess.role === 'admin') {
            return { isAdmin: true, isTune: true, role: 'admin', sid: sess.sid };
        }
        if (sess.role === 'tune') {
            return { isAdmin: false, isTune: true, role: 'tune', sid: sess.sid };
        }
        return { isAdmin: false, isTune: false, role: 'guest', sid: null };
    }

    function checkLoginLockout(ip) {
        const rec = loginFailuresByIp.get(ip);
        if (!rec) return { locked: false, retryAfterSec: 0 };
        const remain = rec.lockedUntil - Date.now();
        if (remain > 0) {
            return { locked: true, retryAfterSec: Math.ceil(remain / 1000) };
        }
        return { locked: false, retryAfterSec: 0 };
    }

    function recordLoginFailure(ip) {
        const now = Date.now();
        const rec = loginFailuresByIp.get(ip) || { count: 0, lockedUntil: 0, lastFailAt: now };
        if (now - rec.lastFailAt > 15 * 60 * 1000) {
            rec.count = 0;
        }
        rec.count += 1;
        rec.lastFailAt = now;

        // Progressive per-IP lockout ladder: 3 -> 15s, 5 -> 60s, 8 -> 5m, 10+ -> 15m
        let lockSec = 0;
        if (rec.count >= 10) lockSec = 900;
        else if (rec.count >= 8) lockSec = 300;
        else if (rec.count >= 5) lockSec = 60;
        else if (rec.count >= 3) lockSec = 15;

        if (lockSec > 0) {
            rec.lockedUntil = now + lockSec * 1000;
            if (logger) {
                logger.security(`Login brute-force lockout for IP ${ip}: ${rec.count} failures -> ${lockSec}s`);
            }
        }

        loginFailuresByIp.set(ip, rec);
        return rec;
    }

    function clearLoginFailures(ip) {
        loginFailuresByIp.delete(ip);
    }

    function authenticateLogin(plainPassword, ip, isSecure) {
        const lock = checkLoginLockout(ip);
        if (lock.locked) {
            return {
                ok: false,
                status: 429,
                retryAfterSec: lock.retryAfterSec,
                error: `Too many failed attempts. Retry in ${lock.retryAfterSec}s.`
            };
        }

        const cfg = configStore.get();
        const adminHash = cfg.security && cfg.security.adminPassHash;
        const tuneHash = cfg.security && cfg.security.tunePassHash;

        if (adminHash && verifyPassword(plainPassword, adminHash)) {
            clearLoginFailures(ip);
            const sess = createSession('admin', ip, isSecure);
            if (logger) logger.security(`Admin authenticated from ${ip}`);
            return { ok: true, status: 200, role: 'admin', isAdmin: true, isTune: true, cookieHeader: sess.cookieHeader };
        }

        if (tuneHash && verifyPassword(plainPassword, tuneHash)) {
            clearLoginFailures(ip);
            const sess = createSession('tune', ip, isSecure);
            if (logger) logger.security(`Tune user authenticated from ${ip}`);
            return { ok: true, status: 200, role: 'tune', isAdmin: false, isTune: true, cookieHeader: sess.cookieHeader };
        }

        const rec = recordLoginFailure(ip);
        if (rec.lockedUntil > Date.now()) {
            const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
            return { ok: false, status: 429, retryAfterSec: waitSec, error: `Invalid credentials. Locked for ${waitSec}s.` };
        }
        return { ok: false, status: 403, error: 'Invalid credentials.' };
    }

    function verifySetupPinForIp(rawPin, ip) {
        if (!setupPin || configStore.get().setupCompleted) {
            return { ok: false, status: 403, error: 'Setup already completed.' };
        }
        const now = Date.now();
        const failRec = setupPinFailuresByIp.get(ip);
        if (failRec && failRec.lockedUntil > now) {
            const waitSec = Math.ceil((failRec.lockedUntil - now) / 1000);
            return { ok: false, status: 429, retryAfterSec: waitSec, error: `Too many invalid PIN attempts. Retry in ${waitSec}s.` };
        }

        const normInput = String(rawPin || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const normExpected = setupPin.replace(/[^A-Z0-9]/g, '');
        if (normInput.length === 8 && timingSafeEqualStr(normInput, normExpected)) {
            setupPinFailuresByIp.delete(ip);
            return { ok: true };
        }

        const next = failRec ? { count: failRec.count + 1, lockedUntil: 0 } : { count: 1, lockedUntil: 0 };
        if (next.count >= 5) {
            next.lockedUntil = now + 120 * 1000;
            if (logger) logger.security(`Setup PIN lockout triggered for IP ${ip}`);
        }
        setupPinFailuresByIp.set(ip, next);
        return { ok: false, status: 403, error: 'Invalid Setup PIN. Check the server terminal.' };
    }

    function invalidateSetupPin() {
        setupPin = null;
        setupPinFailuresByIp.clear();
    }

    function isTuneAuthorized(req) {
        const cfg = configStore.get();
        const auth = getAuthFromRequest(req);
        if (auth.isAdmin) return true;
        if (cfg.security.lockToAdmin) return false;
        if (cfg.security.tuneLockEnabled && cfg.security.tunePassHash) {
            return auth.isTune;
        }
        if (!cfg.security.publicTuner) {
            return auth.isTune;
        }
        return true;
    }

    return {
        hashPassword,
        verifyPassword,
        getSetupPin: () => setupPin,
        verifySetupPinForIp,
        invalidateSetupPin,
        authenticateLogin,
        createSession,
        revokeSessionFromRequest,
        revokeAllSessions,
        getAuthFromRequest,
        isTuneAuthorized
    };
}

module.exports = {
    createAuthManager,
    hashPassword,
    verifyPassword,
    generateSetupPin
};
