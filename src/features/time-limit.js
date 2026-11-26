'use strict';

/**
 * Server-side Visitor Time Limit Manager.
 * - Tracked strictly per socket IP (never trusts X-Forwarded-For or spoofable headers).
 * - Administrators (isAdmin=true) are always exempt.
 * - Settings persist in data/config.json via configStore.save(); active per-IP leases live in memory for LAN beta.
 */

function createTimeLimitManager({ configStore, logger }) {
    // ip -> { sessionStartedAt, expiresAt, cooldownUntil }
    const leasesByIp = new Map();

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [ip, rec] of leasesByIp.entries()) {
            if (!rec) {
                leasesByIp.delete(ip);
                continue;
            }
            const staleAfter = Math.max(rec.expiresAt || 0, rec.cooldownUntil || 0) + 10 * 60 * 1000;
            if (now > staleAfter) leasesByIp.delete(ip);
        }
    }, 60 * 1000);
    if (cleanupTimer.unref) cleanupTimer.unref();

    function getSettings() {
        const sec = configStore.get().security || {};
        return {
            enabled: Boolean(sec.timeLimitEnabled),
            activeMinutes: Math.max(1, Math.min(1440, parseInt(sec.timeLimitMinutes, 10) || 15)),
            cooldownMinutes: Math.max(1, Math.min(1440, parseInt(sec.timeLimitCooldownMinutes, 10) || 45))
        };
    }

    function updateSettings({ enabled, activeMinutes, cooldownMinutes }) {
        const cfg = configStore.get();
        if (enabled !== undefined) cfg.security.timeLimitEnabled = Boolean(enabled);
        if (activeMinutes !== undefined) {
            const m = parseInt(activeMinutes, 10);
            if (!Number.isFinite(m) || m < 1 || m > 1440) {
                return { ok: false, status: 400, error: 'activeMinutes must be between 1 and 1440.' };
            }
            cfg.security.timeLimitMinutes = m;
        }
        if (cooldownMinutes !== undefined) {
            const c = parseInt(cooldownMinutes, 10);
            if (!Number.isFinite(c) || c < 1 || c > 1440) {
                return { ok: false, status: 400, error: 'cooldownMinutes must be between 1 and 1440.' };
            }
            cfg.security.timeLimitCooldownMinutes = c;
        }
        // Reset active in-memory leases when admin changes policy so new durations apply cleanly
        leasesByIp.clear();
        configStore.save();
        const saved = getSettings();
        if (logger) {
            logger.security(`Time limit updated & saved: enabled=${saved.enabled}, active=${saved.activeMinutes}m, cooldown=${saved.cooldownMinutes}m`);
        }
        return { ok: true, status: 200, settings: saved };
    }

    function getStatusForIp(socketIp, isAdmin = false) {
        const settings = getSettings();
        if (!settings.enabled) {
            return {
                enabled: false,
                exempt: Boolean(isAdmin),
                state: 'disabled',
                remainingSec: 0,
                cooldownSec: 0,
                activeMinutes: settings.activeMinutes,
                cooldownMinutes: settings.cooldownMinutes
            };
        }
        if (isAdmin) {
            return {
                enabled: true,
                exempt: true,
                state: 'exempt_admin',
                remainingSec: 0,
                cooldownSec: 0,
                activeMinutes: settings.activeMinutes,
                cooldownMinutes: settings.cooldownMinutes
            };
        }

        const now = Date.now();
        const rec = leasesByIp.get(socketIp);
        if (!rec) {
            return {
                enabled: true,
                exempt: false,
                state: 'idle',
                remainingSec: settings.activeMinutes * 60,
                cooldownSec: 0,
                activeMinutes: settings.activeMinutes,
                cooldownMinutes: settings.cooldownMinutes
            };
        }

        if (now < rec.expiresAt) {
            return {
                enabled: true,
                exempt: false,
                state: 'active',
                remainingSec: Math.ceil((rec.expiresAt - now) / 1000),
                cooldownSec: 0,
                activeMinutes: settings.activeMinutes,
                cooldownMinutes: settings.cooldownMinutes
            };
        }

        if (now < rec.cooldownUntil) {
            return {
                enabled: true,
                exempt: false,
                state: 'cooldown',
                remainingSec: 0,
                cooldownSec: Math.ceil((rec.cooldownUntil - now) / 1000),
                activeMinutes: settings.activeMinutes,
                cooldownMinutes: settings.cooldownMinutes
            };
        }

        leasesByIp.delete(socketIp);
        return {
            enabled: true,
            exempt: false,
            state: 'idle',
            remainingSec: settings.activeMinutes * 60,
            cooldownSec: 0,
            activeMinutes: settings.activeMinutes,
            cooldownMinutes: settings.cooldownMinutes
        };
    }

    /**
     * Checks and starts/advances a visitor's tuning lease on tuner commands.
     */
    function checkAndConsume(socketIp, isAdmin = false) {
        const settings = getSettings();
        if (!settings.enabled || isAdmin) {
            return { allowed: true, status: getStatusForIp(socketIp, isAdmin) };
        }

        const now = Date.now();
        let rec = leasesByIp.get(socketIp);

        if (rec && now >= rec.cooldownUntil) {
            leasesByIp.delete(socketIp);
            rec = null;
        }

        if (!rec) {
            const activeMs = settings.activeMinutes * 60 * 1000;
            const cooldownMs = settings.cooldownMinutes * 60 * 1000;
            rec = {
                sessionStartedAt: now,
                expiresAt: now + activeMs,
                cooldownUntil: now + activeMs + cooldownMs
            };
            leasesByIp.set(socketIp, rec);
            return { allowed: true, status: getStatusForIp(socketIp, false) };
        }

        if (now < rec.expiresAt) {
            return { allowed: true, status: getStatusForIp(socketIp, false) };
        }

        const cooldownSec = Math.max(1, Math.ceil((rec.cooldownUntil - now) / 1000));
        return {
            allowed: false,
            retryAfterSec: cooldownSec,
            error: `Tuning time limit reached (${settings.activeMinutes} min). Cooldown remaining: ${cooldownSec}s.`,
            status: getStatusForIp(socketIp, false)
        };
    }

    function clearLeases() {
        leasesByIp.clear();
    }

    return {
        getSettings,
        updateSettings,
        getStatusForIp,
        checkAndConsume,
        clearLeases
    };
}

module.exports = { createTimeLimitManager };
