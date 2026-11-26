'use strict';

/**
 * Unified WebSocket Hub (/ws) for live FM tuner telemetry, whitelisted commands,
 * FM hardware spectrum scan updates, real-time VU/MPX telemetry (~20 Hz),
 * on-demand binary Opus audio frames, live DAB+ status updates, and Admin client inspection (Step 5c).
 */

const guard = require('../security/http-guard');

let WebSocketPkg = null;
try {
    WebSocketPkg = require('ws');
} catch (e) {
    WebSocketPkg = null;
}

const WS_LIMITS = {
    maxPayloadBytes: 2048,
    maxClientsTotal: 64,
    maxClientsPerIp: 6
};

function isIpBanned(config, ip) {
    const norm = guard.normalizeIp(ip);
    if (!norm || guard.isLoopbackIp(norm)) return false;
    const list = (config.security && Array.isArray(config.security.banlist)) ? config.security.banlist : [];
    for (const row of list) {
        const entryIp = Array.isArray(row) ? row[0] : (row && typeof row === 'object' ? row.ip : row);
        if (guard.normalizeIp(entryIp) === norm) return true;
    }
    return false;
}

function sanitizeUa(raw) {
    return String(raw || '')
        .replace(/[\x00-\x1F\x7F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

function createWsHub({ server, getPort, configStore, authManager, tefDriver, spectrumStore, audioPipeline, dabController, timeLimit, logger }) {
    const clients = new Set();
    const connectionsPerIp = new Map();
    const rateLimiter = guard.createRateLimiter();
    let nextClientId = 1;

    if (!WebSocketPkg || !WebSocketPkg.WebSocketServer) {
        if (logger) logger.warn('[WS Hub] Package "ws" is not installed. Run "npm install" to enable live WebSocket telemetry.');
        return {
            getClientCount: () => 0,
            getConnectedClients: () => [],
            disconnectClientsByIp: () => 0,
            broadcast: () => {},
            broadcastTimeLimitUpdates: () => {},
            close: () => Promise.resolve()
        };
    }

    function sendSafe(ws, payloadObj) {
        if (!ws || ws.readyState !== 1) return;
        try {
            ws.send(JSON.stringify(payloadObj));
        } catch (e) {}
    }

    function broadcast(payloadObj) {
        const text = JSON.stringify(payloadObj);
        for (const ws of clients) {
            if (ws.readyState === 1) {
                try { ws.send(text); } catch (e) {}
            }
        }
    }

    function broadcastMeta() {
        broadcast({
            type: 'meta',
            data: {
                users: clients.size,
                serverTimeMs: Date.now()
            }
        });
    }

    function getConnectedClients() {
        const now = Date.now();
        const out = [];
        for (const ws of clients) {
            const auth = authManager.getAuthFromRequest(ws._req);
            out.push({
                id: ws._clientId,
                ip: ws._clientIp || 'unknown',
                role: auth.role || 'guest',
                isAdmin: Boolean(auth.isAdmin),
                isLoopback: guard.isLoopbackIp(ws._clientIp),
                connectedAt: ws._connectedAt || now,
                durationSec: Math.max(0, Math.floor((now - (ws._connectedAt || now)) / 1000)),
                listeningOpus: Boolean(ws._listeningOpus),
                userAgent: ws._userAgent || ''
            });
        }
        out.sort((a, b) => a.connectedAt - b.connectedAt);
        return out;
    }

    function disconnectClientsByIp(targetIp) {
        const norm = guard.normalizeIp(targetIp);
        if (!norm || guard.isLoopbackIp(norm)) return 0;
        let kicked = 0;
        for (const ws of Array.from(clients)) {
            if (guard.normalizeIp(ws._clientIp) === norm) {
                kicked++;
                if (audioPipeline) audioPipeline.removeOpusClient(ws);
                try { ws.close(4003, 'Banned by administrator'); } catch (e) {
                    try { ws.terminate(); } catch (e2) {}
                }
            }
        }
        return kicked;
    }

    function sendTimeLimitToClient(ws) {
        if (!timeLimit || !ws) return;
        const auth = authManager.getAuthFromRequest(ws._req);
        sendSafe(ws, { type: 'time_limit', data: timeLimit.getStatusForIp(ws._clientIp, auth.isAdmin) });
    }

    function broadcastTimeLimitUpdates() {
        if (!timeLimit) return;
        for (const ws of clients) {
            sendTimeLimitToClient(ws);
        }
    }

    function handleSpectrumScanRequest(ws, clientIp) {
        const auth = authManager.getAuthFromRequest(ws._req);
        if (!authManager.isTuneAuthorized(ws._req)) {
            sendSafe(ws, { type: 'error', error: 'Tuner control locked (sign in required).' });
            return;
        }
        if (timeLimit) {
            const tl = timeLimit.checkAndConsume(clientIp, auth.isAdmin);
            sendSafe(ws, { type: 'time_limit', data: tl.status });
            if (!tl.allowed) {
                sendSafe(ws, { type: 'error', error: tl.error, retryAfterSec: tl.retryAfterSec });
                return;
            }
        }
        if (spectrumStore) {
            const cd = spectrumStore.checkScanCooldown(clientIp, auth.isAdmin);
            if (!cd.allowed) {
                sendSafe(ws, {
                    type: 'error',
                    error: `Scan cooldown active. Retry in ${cd.retryAfterSec}s.`,
                    retryAfterSec: cd.retryAfterSec
                });
                return;
            }
        }
        const result = tefDriver.triggerSpectrumScan();
        if (!result.ok) {
            sendSafe(ws, { type: 'error', error: result.error });
            return;
        }
        if (spectrumStore) {
            spectrumStore.markScanTriggered(clientIp, auth.isAdmin);
        }
        sendSafe(ws, { type: 'cmd_ok', sent: 'SCAN_SPECTRUM' });
    }

    const wss = new WebSocketPkg.WebSocketServer({
        server,
        path: '/ws',
        maxPayload: WS_LIMITS.maxPayloadBytes,
        verifyClient: (info, cb) => {
            const req = info && info.req;
            const cfg = configStore.get();
            if (!cfg.setupCompleted) {
                cb(false, 503, 'Initial setup required');
                return;
            }
            const ip = guard.getClientIp(req);
            if (cfg.server.lanOnly && !guard.isPrivateOrLanIp(ip)) {
                if (logger) logger.security(`Blocked non-LAN WebSocket connection from ${ip}`);
                cb(false, 403, 'LAN-only mode');
                return;
            }
            if (isIpBanned(cfg, ip)) {
                cb(false, 403, 'Forbidden');
                return;
            }
            if (!guard.isSameOrigin(req, getPort())) {
                cb(false, 403, 'Forbidden Origin');
                return;
            }
            const ipCount = connectionsPerIp.get(ip) || 0;
            if (clients.size >= WS_LIMITS.maxClientsTotal || ipCount >= WS_LIMITS.maxClientsPerIp) {
                cb(false, 429, 'Too many WebSocket connections');
                return;
            }
            cb(true);
        }
    });

    wss.on('error', (err) => {
        if (logger) logger.error('[WS Hub] Server error:', err.message);
    });

    wss.on('connection', (ws, req) => {
        const clientIp = guard.getClientIp(req);
        ws._clientId = nextClientId++;
        ws._clientIp = clientIp;
        ws._connectedAt = Date.now();
        ws._req = req;
        ws._listeningOpus = false;
        ws._userAgent = sanitizeUa(req && req.headers && req.headers['user-agent']);

        clients.add(ws);
        connectionsPerIp.set(clientIp, (connectionsPerIp.get(clientIp) || 0) + 1);

        const tunerSnap = tefDriver.getState();
        sendSafe(ws, { type: 'tuner', data: tunerSnap });
        sendTimeLimitToClient(ws);

        if (audioPipeline) {
            audioPipeline.setWsClientCount(clients.size);
            sendSafe(ws, { type: 'audio_status', data: audioPipeline.getPublicStatus() });
        }
        if (dabController) {
            sendSafe(ws, { type: 'dab_status', data: dabController.getStatus() });
        }

        const curSpec = tefDriver.getSpectrumForCurrentAnt ? tefDriver.getSpectrumForCurrentAnt() : null;
        if (curSpec && curSpec.count > 0) {
            sendSafe(ws, {
                type: 'spectrum',
                data: {
                    ...curSpec,
                    sd: curSpec.spectrum,
                    scanning: Boolean(tunerSnap.spectrumScanning)
                }
            });
        }
        sendSafe(ws, {
            type: 'spectrum_status',
            data: {
                scanning: Boolean(tunerSnap.spectrumScanning),
                ant: tunerSnap.ant
            }
        });
        broadcastMeta();

        ws.on('message', (rawMsg) => {
            const text = String(rawMsg || '').trim();
            if (!text || text.length > WS_LIMITS.maxPayloadBytes) return;

            const rl = rateLimiter.consume(`ws:${clientIp}`, 30, 5000);
            if (!rl.allowed) {
                sendSafe(ws, { type: 'error', error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` });
                return;
            }

            let msg;
            try {
                msg = JSON.parse(text);
            } catch (e) {
                sendSafe(ws, { type: 'error', error: 'Invalid JSON message.' });
                return;
            }
            if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

            if (msg.type === 'ping') {
                sendSafe(ws, { type: 'pong', ts: Date.now() });
                return;
            }

            if (msg.type === 'opus_start') {
                if (!audioPipeline) {
                    sendSafe(ws, { type: 'audio_error', error: 'Audio pipeline unavailable.' });
                    return;
                }
                const res = audioPipeline.addOpusClient(ws, clientIp);
                if (!res.ok) {
                    sendSafe(ws, { type: 'audio_error', error: res.error });
                } else {
                    ws._listeningOpus = true;
                    sendSafe(ws, { type: 'opus_started', bitrate: res.bitrate });
                }
                return;
            }

            if (msg.type === 'opus_stop') {
                ws._listeningOpus = false;
                if (audioPipeline) audioPipeline.removeOpusClient(ws);
                sendSafe(ws, { type: 'opus_stopped' });
                return;
            }

            if (msg.type === 'spectrum_scan') {
                handleSpectrumScanRequest(ws, clientIp);
                return;
            }

            if (msg.type === 'tune' || msg.type === 'cmd') {
                if (msg.type === 'cmd' && String(msg.cmd || '').trim() === 'SCAN_SPECTRUM') {
                    handleSpectrumScanRequest(ws, clientIp);
                    return;
                }

                const auth = authManager.getAuthFromRequest(ws._req);
                if (!authManager.isTuneAuthorized(ws._req)) {
                    sendSafe(ws, { type: 'error', error: 'Tuner control locked (sign in required).' });
                    return;
                }

                if (timeLimit) {
                    const tl = timeLimit.checkAndConsume(clientIp, auth.isAdmin);
                    sendSafe(ws, { type: 'time_limit', data: tl.status });
                    if (!tl.allowed) {
                        sendSafe(ws, { type: 'error', error: tl.error, retryAfterSec: tl.retryAfterSec });
                        return;
                    }
                }

                let rawCmd = '';
                if (msg.type === 'tune') {
                    const mhz = Number(msg.freqMhz);
                    if (!Number.isFinite(mhz)) {
                        sendSafe(ws, { type: 'error', error: 'Invalid frequency.' });
                        return;
                    }
                    rawCmd = `T${Math.round(mhz * 1000)}`;
                } else {
                    rawCmd = String(msg.cmd || '');
                }

                const result = tefDriver.sendCommand(rawCmd);
                if (!result.ok) {
                    sendSafe(ws, { type: 'error', error: result.error });
                } else {
                    sendSafe(ws, { type: 'cmd_ok', sent: result.sent });
                }
            }
        });

        ws.on('error', () => {
            try { ws.terminate(); } catch (e) {}
        });

        ws.on('close', () => {
            ws._listeningOpus = false;
            clients.delete(ws);
            const c = connectionsPerIp.get(clientIp) || 1;
            if (c <= 1) connectionsPerIp.delete(clientIp);
            else connectionsPerIp.set(clientIp, c - 1);
            if (audioPipeline) {
                audioPipeline.removeOpusClient(ws);
                audioPipeline.setWsClientCount(clients.size);
            }
            broadcastMeta();
        });
    });

    const onTunerState = (snapshot) => {
        if (clients.size > 0) broadcast({ type: 'tuner', data: snapshot });
    };
    const onNowPlaying = (np) => {
        if (clients.size > 0) broadcast({ type: 'now_playing', data: np || null });
    };
    const onSpectrum = (specPayload) => {
        if (clients.size > 0) broadcast({ type: 'spectrum', data: specPayload });
    };
    const onSpectrumStatus = (statusPayload) => {
        if (clients.size > 0) broadcast({ type: 'spectrum_status', data: statusPayload });
    };
    const onAudioVu = (vuPayload) => {
        if (clients.size > 0) broadcast({ type: 'vu', data: vuPayload });
    };
    const onAudioStatus = (audioSt) => {
        if (clients.size > 0) broadcast({ type: 'audio_status', data: audioSt });
    };
    const onDabStatus = (dabSt) => {
        if (clients.size > 0) broadcast({ type: 'dab_status', data: dabSt });
    };

    tefDriver.on('state', onTunerState);
    tefDriver.on('now_playing', onNowPlaying);
    tefDriver.on('spectrum', onSpectrum);
    tefDriver.on('spectrum_status', onSpectrumStatus);
    if (audioPipeline) {
        audioPipeline.on('vu', onAudioVu);
        audioPipeline.on('status', onAudioStatus);
    }
    if (dabController) {
        dabController.on('status', onDabStatus);
    }

    function close() {
        tefDriver.off('state', onTunerState);
        tefDriver.off('now_playing', onNowPlaying);
        tefDriver.off('spectrum', onSpectrum);
        tefDriver.off('spectrum_status', onSpectrumStatus);
        if (audioPipeline) {
            audioPipeline.off('vu', onAudioVu);
            audioPipeline.off('status', onAudioStatus);
            audioPipeline.setWsClientCount(0);
        }
        if (dabController) {
            dabController.off('status', onDabStatus);
        }
        for (const ws of Array.from(clients)) {
            if (audioPipeline) audioPipeline.removeOpusClient(ws);
            try { ws.close(1001, 'Server shutting down'); } catch (e) {
                try { ws.terminate(); } catch (e2) {}
            }
        }
        clients.clear();
        connectionsPerIp.clear();
        return new Promise((resolve) => {
            wss.close(() => resolve());
        });
    }

    return {
        getClientCount: () => clients.size,
        getConnectedClients,
        disconnectClientsByIp,
        broadcast,
        broadcastTimeLimitUpdates,
        close
    };
}

module.exports = { createWsHub };
