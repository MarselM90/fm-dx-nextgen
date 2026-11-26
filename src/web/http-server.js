'use strict';

/**
 * Core HTTP Server for FM-DX NextGen (Step 4):
 * Setup Wizard, Security, Auth, FM State/Cmd, Local TX Import, Local Logos/Artist Photos,
 * Local Now-Playing, Server-Side Visitor Time Limit, FM Hardware Spectrum Scan,
 * Cross-Platform FM Audio Streaming, and Cross-Platform DAB+ Controller (AbracaDABra --cli).
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { URL } = require('url');

const platform = require('../core/platform');
const guard = require('../security/http-guard');
const { hasDangerousKeysRawJson } = require('../fm/tx-local');
const { sanitizeDeviceInput } = require('../audio/audio-pipeline');
const alsaMixer = require('../audio/alsa-mixer');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf'
};

const SERIAL_PATH_RE = /^(?:COM\d{1,3}|\/dev\/[a-zA-Z0-9._/-]{2,64})$/;
const HOST_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_TX_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB strict upload cap

function probePortAvailable(port, host = '0.0.0.0') {
    return new Promise((resolve) => {
        const tester = net.createServer();
        tester.once('error', (err) => {
            resolve({ available: false, reason: err.code || err.message });
        });
        tester.once('listening', () => {
            tester.close(() => resolve({ available: true }));
        });
        try {
            tester.listen(port, host);
        } catch (err) {
            resolve({ available: false, reason: err.message });
        }
    });
}

function readRawTextBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
        let total = 0;
        const chunks = [];
        let done = false;
        req.on('error', (err) => {
            if (!done) {
                done = true;
                reject(Object.assign(new Error(err.message || 'Stream error'), { status: 400 }));
            }
        });
        req.on('data', (chunk) => {
            if (done) return;
            total += chunk.length;
            if (total > maxBytes) {
                done = true;
                req.destroy();
                reject(Object.assign(new Error(`Payload exceeds maximum limit (${Math.round(maxBytes / 1048576)} MB).`), { status: 413 }));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (!done) {
                done = true;
                resolve(Buffer.concat(chunks).toString('utf8'));
            }
        });
    });
}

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

function createHttpServer({
    baseDir,
    version,
    configStore,
    authManager,
    tefDriver,
    txLocal,
    logoLocal,
    nowPlayingLocal,
    spectrumStore,
    audioPipeline,
    dabController,
    timeLimit,
    getWsClientCount,
    getConnectedClients,
    disconnectClientsByIp,
    onConfigChanged,
    onSetupCompleted,
    onTimeLimitChanged,
    logger
}) {
    const publicDir = path.join(baseDir, 'public');
    const rateLimiter = guard.createRateLimiter();

    let currentPort = configStore.get().server.port || 8090;
    let currentBindHost = configStore.get().server.bindHost || '0.0.0.0';

    async function collectHardwareInventory() {
        const cfg = configStore.get();
        const [serialPorts, audioDevices, rtlSdrDevices] = await Promise.all([
            platform.listSerialPorts().catch(() => []),
            platform.listAudioDevices(baseDir).catch(() => []),
            platform.listRtlSdrDevices().catch(() => [])
        ]);
        const ffmpegInfo = platform.resolveFfmpegBinary(baseDir);
        const arecordInfo = platform.resolveArecordBinary();
        const abracaInfo = platform.resolveAbracaBinary(baseDir, cfg.dab.binaryPath);
        return {
            platform: platform.PLATFORM,
            arch: platform.ARCH,
            serialPorts,
            audioDevices,
            rtlSdrDevices,
            ffmpeg: { found: Boolean(ffmpegInfo.path), source: ffmpegInfo.source },
            arecord: { found: Boolean(arecordInfo.path), source: arecordInfo.source },
            abracadabra: { found: Boolean(abracaInfo.path), source: abracaInfo.source }
        };
    }

    function serveStaticFile(req, res, relPath) {
        const filePath = guard.resolveSafeStaticFile(publicDir, relPath);
        if (!filePath) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('404 Not Found');
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const isFont = ext === '.woff2' || ext === '.woff' || ext === '.ttf';
        const headers = {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': isFont ? 'public, max-age=604800' : 'no-cache, no-store, must-revalidate'
        };
        if (ext === '.svg') {
            headers['Content-Security-Policy'] = 'sandbox';
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        fs.createReadStream(filePath).pipe(res);
    }

    function serveValidatedImage(req, res, resolved) {
        if (!resolved || !resolved.ok) {
            return guard.sendJson(res, (resolved && resolved.status) || 404, {
                ok: false,
                error: (resolved && resolved.error) || 'Image not found.'
            });
        }
        const headers = {
            'Content-Type': resolved.contentType,
            'Content-Length': String(resolved.size),
            'Cache-Control': 'public, max-age=3600'
        };
        if (resolved.isSvg) {
            headers['Content-Security-Policy'] = 'sandbox';
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        fs.createReadStream(resolved.filePath).pipe(res);
    }

    function executeSpectrumScanRequest(req, res, clientIp) {
        if (!guard.isSameOrigin(req, currentPort)) {
            return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        }
        const auth = authManager.getAuthFromRequest(req);
        if (!authManager.isTuneAuthorized(req)) {
            return guard.sendJson(res, 403, { ok: false, error: 'Tuner control locked (sign in required).' });
        }
        const rl = rateLimiter.consume(`cmd:${clientIp}`, 25, 5000);
        if (!rl.allowed) {
            return guard.sendJson(res, 429, { ok: false, error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` }, {
                'Retry-After': String(rl.retryAfterSec)
            });
        }
        if (timeLimit) {
            const tl = timeLimit.checkAndConsume(clientIp, auth.isAdmin);
            if (!tl.allowed) {
                return guard.sendJson(res, 429, {
                    ok: false,
                    error: tl.error,
                    retryAfterSec: tl.retryAfterSec,
                    timeLimit: tl.status
                }, { 'Retry-After': String(tl.retryAfterSec) });
            }
        }
        if (spectrumStore) {
            const cd = spectrumStore.checkScanCooldown(clientIp, auth.isAdmin);
            if (!cd.allowed) {
                return guard.sendJson(res, 429, {
                    ok: false,
                    error: `Scan cooldown active. Retry in ${cd.retryAfterSec}s.`,
                    retryAfterSec: cd.retryAfterSec
                }, { 'Retry-After': String(cd.retryAfterSec) });
            }
        }
        if (!tefDriver) {
            return guard.sendJson(res, 503, { ok: false, error: 'FM tuner driver unavailable.' });
        }

        const result = tefDriver.triggerSpectrumScan();
        if (result.ok && spectrumStore) {
            spectrumStore.markScanTriggered(clientIp, auth.isAdmin);
        }
        return guard.sendJson(res, result.status || (result.ok ? 200 : 400), result);
    }

    async function handleRequest(req, res) {
        guard.applySecurityHeaders(res);

        const cfg = configStore.get();
        // Strictly from socket remoteAddress (never X-Forwarded-For)
        const clientIp = guard.getClientIp(req);

        if (cfg.server.lanOnly && !guard.isPrivateOrLanIp(clientIp)) {
            logger.security(`Blocked non-LAN request from ${clientIp} (lanOnly=true)`);
            return guard.sendJson(res, 403, { ok: false, error: 'Access restricted to local network (LAN-only mode).' });
        }

        if (isIpBanned(cfg, clientIp)) {
            return guard.sendJson(res, 403, { ok: false, error: 'Forbidden' });
        }

        let urlObj;
        try {
            urlObj = new URL(req.url, `http://${req.headers.host || `localhost:${currentPort}`}`);
        } catch (e) {
            return guard.sendJson(res, 400, { ok: false, error: 'Bad Request' });
        }
        const pathname = urlObj.pathname;

        if ((pathname === '/favicon.ico' || pathname === '/favicon.svg' || pathname === '/apple-touch-icon.png')
            && (req.method === 'GET' || req.method === 'HEAD')) {
            return serveStaticFile(req, res, pathname.slice(1));
        }

        if (pathname === '/ping' && (req.method === 'GET' || req.method === 'HEAD')) {
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(req.method === 'HEAD' ? undefined : 'pong');
            return;
        }

        if (pathname === '/api/health' && req.method === 'GET') {
            const tunerSt = tefDriver ? tefDriver.getState() : null;
            const audioSt = audioPipeline ? audioPipeline.getPublicStatus() : null;
            const dabSt = dabController ? dabController.getStatus() : null;
            return guard.sendJson(res, 200, {
                ok: true,
                version,
                setupCompleted: Boolean(cfg.setupCompleted),
                port: currentPort,
                lanOnly: Boolean(cfg.server.lanOnly),
                tunerStatus: tunerSt ? tunerSt.status : 'offline',
                audioStatus: audioSt ? audioSt.state : 'unconfigured',
                dabStatus: dabSt ? dabSt.engineState : 'stopped'
            });
        }

        // =====================================================================
        // FIRST-RUN SETUP WIZARD ENDPOINTS (permanently locked once completed)
        // =====================================================================
        if (pathname.startsWith('/api/setup/')) {
            if (cfg.setupCompleted) {
                return guard.sendJson(res, 403, { ok: false, error: 'Setup already completed.' });
            }

            if (pathname === '/api/setup/status' && req.method === 'GET') {
                return guard.sendJson(res, 200, {
                    ok: true,
                    setupCompleted: false,
                    pinRequired: true,
                    platform: platform.PLATFORM,
                    arch: platform.ARCH,
                    currentPort,
                    lanOnly: Boolean(cfg.server.lanOnly),
                    allowedOpusBitrates: configStore.ALLOWED_OPUS_BITRATES,
                    allowedBaudRates: configStore.ALLOWED_BAUD_RATES
                });
            }

            if (req.method !== 'POST') {
                return guard.sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
            }

            if (!guard.isSameOrigin(req, currentPort)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
            }

            const rl = rateLimiter.consume(`setup:${clientIp}`, 25, 60 * 1000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }

            let body;
            try {
                body = await guard.readJsonBody(req, 65536);
            } catch (err) {
                return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
            }

            const pinCheck = authManager.verifySetupPinForIp(body.setupPin, clientIp);
            if (!pinCheck.ok) {
                const headers = pinCheck.retryAfterSec ? { 'Retry-After': String(pinCheck.retryAfterSec) } : {};
                return guard.sendJson(res, pinCheck.status || 403, { ok: false, error: pinCheck.error }, headers);
            }

            if (pathname === '/api/setup/detect') {
                const hw = await collectHardwareInventory();
                return guard.sendJson(res, 200, { ok: true, hardware: hw });
            }

            if (pathname === '/api/setup/complete') {
                const adminPass = String(body.adminPassword || '');
                if (adminPass.length < 8 || adminPass.length > 128) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Admin password must be between 8 and 128 characters.' });
                }

                const tunePass = String(body.tunePassword || '');
                if (tunePass && (tunePass.length < 4 || tunePass.length > 128)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Tune password must be empty or between 4 and 128 characters.' });
                }

                const newPort = parseInt(body.port, 10);
                if (!Number.isFinite(newPort) || newPort < 1024 || newPort > 65535) {
                    return guard.sendJson(res, 400, { ok: false, error: 'HTTP port must be between 1024 and 65535.' });
                }

                if (newPort !== currentPort) {
                    const probe = await probePortAvailable(newPort, currentBindHost);
                    if (!probe.available) {
                        return guard.sendJson(res, 409, {
                            ok: false,
                            error: `Port ${newPort} is unavailable (${probe.reason || 'in use'}). Choose another port.`
                        });
                    }
                }

                const tunerMode = ['serial', 'xdrd', 'none'].includes(String(body.tunerMode || '').toLowerCase())
                    ? String(body.tunerMode).toLowerCase()
                    : 'serial';

                const serialPort = configStore.sanitizeText(body.serialPort, 64);
                if (tunerMode === 'serial' && serialPort && (!SERIAL_PATH_RE.test(serialPort) || serialPort.includes('..'))) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Invalid serial port format.' });
                }

                const baudRate = configStore.ALLOWED_BAUD_RATES.includes(parseInt(body.baudRate, 10))
                    ? parseInt(body.baudRate, 10)
                    : 115200;

                const xdrdHost = configStore.sanitizeText(body.xdrdHost || '127.0.0.1', 128);
                if (tunerMode === 'xdrd' && !HOST_RE.test(xdrdHost)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Invalid xdrd host.' });
                }
                const xdrdPort = parseInt(body.xdrdPort, 10);
                const validXdrdPort = (Number.isFinite(xdrdPort) && xdrdPort >= 1 && xdrdPort <= 65535) ? xdrdPort : 7373;
                const xdrdPassword = String(body.xdrdPassword || '').slice(0, 128);

                const opusBitrate = configStore.clampOpusBitrate(body.opusBitrate, 256);
                const audioDevice = sanitizeDeviceInput(body.audioDevice);

                const qthLat = configStore.parseOptionalCoord(body.qthLat, -90, 90);
                const qthLon = configStore.parseOptionalCoord(body.qthLon, -180, 180);

                const dabAgc = ['software', 'hardware', 'manual'].includes(String(body.dabAgcMode || '').toLowerCase())
                    ? String(body.dabAgcMode).toLowerCase()
                    : 'software';

                cfg.server.port = newPort;
                cfg.server.lanOnly = Boolean(body.lanOnly);

                cfg.station.name = configStore.sanitizeText(body.stationName || 'FM-DX NextGen', 64) || 'FM-DX NextGen';
                cfg.station.description = configStore.sanitizeText(body.stationDesc || '', 300);
                cfg.station.qthLat = qthLat;
                cfg.station.qthLon = qthLon;
                cfg.station.publicQth = configStore.normalizePublicQth(body.publicQth);
                cfg.station.timezone = configStore.sanitizeText(body.timezone || 'UTC', 64) || 'UTC';
                cfg.station.defaultLang = body.defaultLang === 'ro' ? 'ro' : 'en';

                cfg.tuner.mode = tunerMode;
                cfg.tuner.serialPort = serialPort;
                cfg.tuner.baudRate = baudRate;
                cfg.tuner.xdrdHost = xdrdHost;
                cfg.tuner.xdrdPort = validXdrdPort;
                cfg.tuner.xdrdPassword = xdrdPassword;

                const lowLim = Number(body.tuningLowerLimit);
                const highLim = Number(body.tuningUpperLimit);
                cfg.tuner.tuningLimit = body.tuningLimit !== false;
                if (Number.isFinite(lowLim) && lowLim >= 64.0 && lowLim <= 108.0) cfg.tuner.tuningLowerLimit = Number(lowLim.toFixed(1));
                if (Number.isFinite(highLim) && highLim >= cfg.tuner.tuningLowerLimit && highLim <= 108.5) cfg.tuner.tuningUpperLimit = Number(highLim.toFixed(1));

                const defFreq = Number(body.defaultFreq);
                if (Number.isFinite(defFreq) && defFreq >= 64.0 && defFreq <= 108.5) {
                    cfg.tuner.defaultFreq = Number(defFreq.toFixed(2));
                }

                if (body.antennas && typeof body.antennas === 'object') {
                    cfg.antennas = configStore.normalizeAntennas(body.antennas);
                }

                cfg.audio.device = audioDevice;
                cfg.audio.opusBitrate = opusBitrate;
                cfg.audio.mp3Fallback = body.mp3Fallback !== false;

                cfg.dab.enabled = Boolean(body.dabEnabled);
                cfg.dab.deviceSerial = configStore.sanitizeText(body.dabDeviceSerial || '', 128);
                cfg.dab.agcMode = dabAgc;

                cfg.maps.cartoApiKey = configStore.sanitizeText(body.cartoApiKey || '', 160);

                cfg.security.adminPassHash = authManager.hashPassword(adminPass);
                cfg.security.tunePassHash = tunePass ? authManager.hashPassword(tunePass) : '';
                cfg.security.tuneLockEnabled = Boolean(tunePass && body.tuneLockEnabled);
                cfg.security.publicTuner = body.publicTuner !== false;
                cfg.setupCompleted = true;

                try {
                    configStore.save();
                } catch (err) {
                    logger.error('Failed to persist config.json:', err.message);
                    return guard.sendJson(res, 500, { ok: false, error: 'Failed to save configuration file.' });
                }

                authManager.invalidateSetupPin();
                const isSecure = guard.isRequestSecure(req);
                const adminSess = authManager.createSession('admin', clientIp, isSecure);

                const portChanged = newPort !== currentPort;
                logger.security(`Initial setup completed by ${clientIp} (port=${newPort}, lanOnly=${cfg.server.lanOnly})`);

                guard.sendJson(res, 200, {
                    ok: true,
                    port: newPort,
                    portChanged,
                    lanOnly: cfg.server.lanOnly,
                    message: portChanged
                        ? `Setup completed. Rebinding HTTP server to port ${newPort}...`
                        : 'Setup completed successfully.'
                }, {
                    'Set-Cookie': adminSess.cookieHeader
                });

                if (typeof onSetupCompleted === 'function') {
                    setTimeout(() => {
                        try { onSetupCompleted(); } catch (e) {}
                    }, 150);
                }

                if (portChanged) {
                    setTimeout(() => {
                        rebindPort(newPort).catch((err) => {
                            logger.error(`Failed to rebind port ${newPort}:`, err.message);
                        });
                    }, 350);
                }
                return;
            }

            return guard.sendJson(res, 404, { ok: false, error: 'Unknown setup endpoint' });
        }

        if (!cfg.setupCompleted) {
            if (pathname === '/' || pathname === '/setup' || pathname === '/setup.html') {
                return serveStaticFile(req, res, 'setup.html');
            }
            if (pathname.startsWith('/api/')) {
                return guard.sendJson(res, 503, { ok: false, setupRequired: true, error: 'Initial setup required.' });
            }
            if (pathname === '/css/setup.css' || pathname === '/js/setup.js') {
                return serveStaticFile(req, res, pathname.slice(1));
            }
            res.writeHead(302, { Location: '/' });
            res.end();
            return;
        }

        // =====================================================================
        // AUTHENTICATION ENDPOINTS
        // =====================================================================
        if (pathname === '/api/auth/status' && req.method === 'GET') {
            const auth = authManager.getAuthFromRequest(req);
            const canTune = authManager.isTuneAuthorized(req);
            const tuneLockActive = Boolean(cfg.security.tuneLockEnabled && cfg.security.tunePassHash);
            return guard.sendJson(res, 200, {
                ok: true,
                setupCompleted: true,
                isAdmin: auth.isAdmin,
                isTune: auth.isTune,
                canTune,
                tuneLockEnabled: tuneLockActive,
                tuneLocked: !canTune,
                role: auth.role,
                publicTuner: Boolean(cfg.security.publicTuner),
                lockToAdmin: Boolean(cfg.security.lockToAdmin),
                lanOnly: Boolean(cfg.server.lanOnly)
            });
        }

        if (pathname === '/api/auth/login' && req.method === 'POST') {
            if (!guard.isSameOrigin(req, currentPort)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
            }
            const rl = rateLimiter.consume(`login:${clientIp}`, 40, 10 * 60 * 1000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, error: `Too many requests. Retry in ${rl.retryAfterSec}s.` }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }
            let body;
            try {
                body = await guard.readJsonBody(req, 4096);
            } catch (err) {
                return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
            }
            const result = authManager.authenticateLogin(body.password, clientIp, guard.isRequestSecure(req));
            if (!result.ok) {
                const headers = result.retryAfterSec ? { 'Retry-After': String(result.retryAfterSec) } : {};
                return guard.sendJson(res, result.status, { ok: false, error: result.error }, headers);
            }
            return guard.sendJson(res, 200, {
                ok: true,
                role: result.role,
                isAdmin: result.isAdmin,
                isTune: result.isTune
            }, {
                'Set-Cookie': result.cookieHeader
            });
        }

        if (pathname === '/api/auth/logout' && req.method === 'POST') {
            if (!guard.isSameOrigin(req, currentPort)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
            }
            const clearCookie = authManager.revokeSessionFromRequest(req, guard.isRequestSecure(req));
            return guard.sendJson(res, 200, { ok: true, isAdmin: false, isTune: false }, {
                'Set-Cookie': clearCookie
            });
        }

        // =====================================================================
        // AUDIO STATUS & HTTP MP3 FALLBACK STREAM
        // =====================================================================
        if (pathname === '/api/audio/status' && req.method === 'GET') {
            return guard.sendJson(res, 200, {
                ok: true,
                audio: audioPipeline ? audioPipeline.getPublicStatus() : null
            });
        }

        if ((pathname === '/api/audio/mp3' || pathname === '/stream') && req.method === 'GET') {
            if (!audioPipeline) {
                return guard.sendJson(res, 503, { ok: false, error: 'Audio pipeline unavailable.' });
            }
            req.setTimeout(0);
            res.setTimeout(0);
            const attached = audioPipeline.attachMp3HttpClient(req, res, clientIp);
            if (!attached.ok) {
                return guard.sendJson(res, attached.status || 503, { ok: false, error: attached.error });
            }
            return;
        }

        // =====================================================================
        // DAB+ PUBLIC READ, STREAM, SLIDESHOW & TUNE-AUTHORIZED CONTROL
        // =====================================================================
        if (pathname.startsWith('/api/dab/')) {
            if (!dabController) {
                return guard.sendJson(res, 503, { ok: false, error: 'DAB+ controller unavailable.' });
            }

            if (pathname === '/api/dab/channels' && req.method === 'GET') {
                return guard.sendJson(res, 200, { ok: true, channels: dabController.channels });
            }

            if (pathname === '/api/dab/status' && req.method === 'GET') {
                const rl = rateLimiter.consume(`dab_status:${clientIp}`, 60, 10 * 1000);
                if (!rl.allowed) {
                    return guard.sendJson(res, 429, { ok: false, error: 'Rate limit exceeded' }, {
                        'Retry-After': String(rl.retryAfterSec)
                    });
                }
                const payload = typeof dabController.refreshIfStale === 'function'
                    ? await dabController.refreshIfStale()
                    : dabController.getStatus();
                return guard.sendJson(res, 200, payload);
            }

            if (pathname === '/api/dab/stream' && req.method === 'GET') {
                const r = dabController.proxyAudioStream(req, res, clientIp);
                if (!r.ok) {
                    return guard.sendJson(res, r.status || 503, { ok: false, error: r.error });
                }
                return;
            }

            if (pathname === '/api/dab/slideshow' && req.method === 'GET') {
                dabController.proxySlideshow(req, res);
                return;
            }

            if (req.method !== 'POST') {
                return guard.sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
            }
            if (!guard.isSameOrigin(req, currentPort)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
            }
            const auth = authManager.getAuthFromRequest(req);
            if (!authManager.isTuneAuthorized(req)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Tuner control locked (sign in required).' });
            }
            const rl = rateLimiter.consume(`cmd:${clientIp}`, 25, 5000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }

            if (pathname === '/api/dab/scan-stop') {
                return guard.sendJson(res, 200, dabController.stopBandScan());
            }

            if (pathname === '/api/dab/stop') {
                dabController.closeAllAudioStreams();
                return guard.sendJson(res, 200, { ok: true });
            }

            // Tune / Service / Scan enforce Visitor Time Limit strictly per socket IP
            if (timeLimit) {
                const tl = timeLimit.checkAndConsume(clientIp, auth.isAdmin);
                if (!tl.allowed) {
                    return guard.sendJson(res, 429, {
                        ok: false,
                        error: tl.error,
                        retryAfterSec: tl.retryAfterSec,
                        timeLimit: tl.status
                    }, { 'Retry-After': String(tl.retryAfterSec) });
                }
            }

            if (pathname === '/api/dab/scan') {
                const r = await dabController.startBandScan(clientIp, auth.isAdmin);
                const hdrs = r.retryAfterSec ? { 'Retry-After': String(r.retryAfterSec) } : {};
                return guard.sendJson(res, r.status || (r.ok ? 200 : 400), r, hdrs);
            }

            let body;
            try {
                body = await guard.readJsonBody(req, 4096);
            } catch (err) {
                return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
            }

            if (pathname === '/api/dab/tune') {
                const r = await dabController.tune({ channel: body.channel, frequencyKHz: body.frequencyKHz });
                return guard.sendJson(res, r.status || (r.ok ? 200 : 400), r);
            }

            if (pathname === '/api/dab/service') {
                const r = await dabController.selectService({ sid: body.sid, scids: body.scids });
                return guard.sendJson(res, r.status || (r.ok ? 200 : 400), r);
            }

            return guard.sendJson(res, 404, { ok: false, error: 'Unknown DAB+ endpoint' });
        }

        // =====================================================================
        // PUBLIC CONFIG, FM STATE, COMMANDS, SPECTRUM, LOGOS, NOW-PLAYING & TIME LIMIT
        // =====================================================================
        if (pathname === '/api/config/public' && req.method === 'GET') {
            return guard.sendJson(res, 200, { ok: true, version, config: configStore.getPublicView() });
        }

        if (pathname === '/api/state' && req.method === 'GET') {
            const rl = rateLimiter.consume(`state:${clientIp}`, 60, 10 * 1000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, error: 'Rate limit exceeded' }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }
            const auth = authManager.getAuthFromRequest(req);
            return guard.sendJson(res, 200, {
                ok: true,
                users: typeof getWsClientCount === 'function' ? getWsClientCount() : 0,
                boundsKhz: tefDriver ? tefDriver.getTuningBoundsKhz() : { minKhz: 87500, maxKhz: 108000 },
                tuner: tefDriver ? tefDriver.getState() : null,
                audio: audioPipeline ? audioPipeline.getPublicStatus() : null,
                dab: dabController ? dabController.getStatus() : null,
                txDbCount: txLocal ? txLocal.getStatus().count : 0,
                timeLimit: timeLimit ? timeLimit.getStatusForIp(clientIp, auth.isAdmin) : null
            });
        }

        if (pathname === '/api/spectrum' && req.method === 'GET') {
            const rl = rateLimiter.consume(`spectrum:${clientIp}`, 60, 10 * 1000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, error: 'Rate limit exceeded' }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }
            const tunerSt = tefDriver ? tefDriver.getState() : null;
            const rawAnt = urlObj.searchParams.get('ant');
            let targetAnt = tunerSt ? tunerSt.ant : 0;
            if (rawAnt !== null && rawAnt !== '') {
                if (!/^[0-3]$/.test(rawAnt)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Invalid antenna index (expected 0-3).' });
                }
                targetAnt = parseInt(rawAnt, 10);
            }
            const data = spectrumStore
                ? spectrumStore.getForAntenna(targetAnt)
                : { ant: targetAnt, spectrum: [], timestamp: 0, count: 0 };
            return guard.sendJson(res, 200, {
                ok: true,
                scanning: tefDriver ? tefDriver.isScanning() : false,
                ...data,
                cachedAntennas: spectrumStore ? spectrumStore.getAllMeta() : {}
            });
        }

        if (pathname === '/api/spectrum/scan' && req.method === 'POST') {
            return executeSpectrumScanRequest(req, res, clientIp);
        }

        if (pathname === '/api/cmd' && req.method === 'POST') {
            if (!guard.isSameOrigin(req, currentPort)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
            }
            const auth = authManager.getAuthFromRequest(req);
            if (!authManager.isTuneAuthorized(req)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Tuner control locked (sign in required).' });
            }
            const rl = rateLimiter.consume(`cmd:${clientIp}`, 25, 5000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }

            let body;
            try {
                body = await guard.readJsonBody(req, 4096);
            } catch (err) {
                return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
            }

            if (String(body.cmd || '').trim() === 'SCAN_SPECTRUM') {
                return executeSpectrumScanRequest(req, res, clientIp);
            }

            if (timeLimit) {
                const tl = timeLimit.checkAndConsume(clientIp, auth.isAdmin);
                if (!tl.allowed) {
                    return guard.sendJson(res, 429, {
                        ok: false,
                        error: tl.error,
                        retryAfterSec: tl.retryAfterSec,
                        timeLimit: tl.status
                    }, { 'Retry-After': String(tl.retryAfterSec) });
                }
            }

            if (!tefDriver) {
                return guard.sendJson(res, 503, { ok: false, error: 'FM tuner driver unavailable.' });
            }

            let rawCmd = '';
            if (body.freqMhz !== undefined) {
                const mhz = Number(body.freqMhz);
                if (!Number.isFinite(mhz)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Invalid frequency.' });
                }
                rawCmd = `T${Math.round(mhz * 1000)}`;
            } else {
                rawCmd = String(body.cmd || '');
            }

            const result = tefDriver.sendCommand(rawCmd);
            return guard.sendJson(res, result.status || (result.ok ? 200 : 400), result);
        }

        // Local Logo Lookup & Validated File Serving (zero external requests, zero directory listing)
        if (pathname === '/api/logo' && req.method === 'GET') {
            const rl = rateLimiter.consume(`logo:${clientIp}`, 60, 10 * 1000);
            if (!rl.allowed) {
                return guard.sendJson(res, 429, { ok: false, found: false, error: 'Rate limit exceeded' }, {
                    'Retry-After': String(rl.retryAfterSec)
                });
            }
            const hit = logoLocal
                ? logoLocal.lookupLogo({
                    pi: urlObj.searchParams.get('pi') || '',
                    tx: urlObj.searchParams.get('tx') || '',
                    ps: urlObj.searchParams.get('ps') || '',
                    itu: urlObj.searchParams.get('itu') || ''
                })
                : { found: false };
            return guard.sendJson(res, 200, { ok: true, ...hit });
        }

        if (pathname === '/api/logo/file' && (req.method === 'GET' || req.method === 'HEAD')) {
            const name = urlObj.searchParams.get('name') || '';
            const resolved = logoLocal ? logoLocal.resolveLogoFile(name) : { ok: false, status: 404, error: 'Not found.' };
            return serveValidatedImage(req, res, resolved);
        }

        if (pathname === '/api/artist-photo' && (req.method === 'GET' || req.method === 'HEAD')) {
            const name = urlObj.searchParams.get('name') || '';
            const resolved = logoLocal ? logoLocal.resolveArtistPhotoFile(name) : { ok: false, status: 404, error: 'Not found.' };
            return serveValidatedImage(req, res, resolved);
        }

        if (pathname === '/api/now-playing' && req.method === 'GET') {
            return guard.sendJson(res, 200, {
                ok: true,
                nowPlaying: nowPlayingLocal ? nowPlayingLocal.getCurrent() : null
            });
        }

        if (pathname === '/api/timelimit' && req.method === 'GET') {
            const auth = authManager.getAuthFromRequest(req);
            return guard.sendJson(res, 200, {
                ok: true,
                timeLimit: timeLimit ? timeLimit.getStatusForIp(clientIp, auth.isAdmin) : null
            });
        }

        // =====================================================================
        // ADMIN-ONLY TX IMPORT
        // =====================================================================
        if ((pathname === '/api/tx/import' || pathname === '/api/admin/tx/import') && req.method === 'POST') {
            if (!guard.isSameOrigin(req, currentPort)) {
                return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
            }
            const auth = authManager.getAuthFromRequest(req);
            if (!auth.isAdmin) {
                return guard.sendJson(res, 403, { ok: false, error: 'Administrator authentication required.' });
            }
            if (!txLocal) {
                return guard.sendJson(res, 503, { ok: false, error: 'Local TX store unavailable.' });
            }

            let rawBody;
            try {
                rawBody = await readRawTextBody(req, MAX_TX_IMPORT_BYTES);
            } catch (err) {
                return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
            }

            const ctype = String(req.headers['content-type'] || '').toLowerCase();
            let importReq;

            if (ctype.includes('text/csv') || ctype.includes('text/plain')) {
                const mode = urlObj.searchParams.get('mode') || 'replace';
                importReq = { format: 'csv', data: rawBody, mode };
            } else {
                if (hasDangerousKeysRawJson(rawBody)) {
                    return guard.sendJson(res, 400, {
                        ok: false,
                        error: 'Rejected payload containing forbidden keys (__proto__, constructor, prototype).'
                    });
                }
                let parsed;
                try {
                    parsed = JSON.parse(rawBody || '{}');
                } catch (err) {
                    return guard.sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
                }

                if (Array.isArray(parsed)) {
                    importReq = { format: 'json', data: parsed, mode: urlObj.searchParams.get('mode') || 'replace' };
                } else if (parsed && typeof parsed === 'object') {
                    importReq = {
                        format: parsed.format || 'json',
                        data: parsed.data !== undefined ? parsed.data : parsed.records,
                        mode: parsed.mode || 'replace'
                    };
                } else {
                    return guard.sendJson(res, 400, { ok: false, error: 'Invalid import payload.' });
                }
            }

            const resObj = txLocal.importPayload(importReq);
            if (resObj.ok && tefDriver) {
                tefDriver.refreshMetadataNow();
            }
            return guard.sendJson(res, resObj.status || (resObj.ok ? 200 : 400), resObj);
        }

        // =====================================================================
        // ADMIN ENDPOINTS (strictly Admin session required)
        // =====================================================================
        if (pathname.startsWith('/api/admin/')) {
            const auth = authManager.getAuthFromRequest(req);
            if (!auth.isAdmin) {
                return guard.sendJson(res, 403, { ok: false, error: 'Administrator authentication required.' });
            }

            if (pathname === '/api/admin/config' && req.method === 'GET') {
                return guard.sendJson(res, 200, { ok: true, config: configStore.getAdminView() });
            }

            if (pathname === '/api/admin/config' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 32768);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }

                let tunerConnectionChanged = false;
                let metadataChanged = false;
                let portRestartRequired = false;

                if (body.station && typeof body.station === 'object') {
                    const s = body.station;
                    if (s.name !== undefined) {
                        const cleanName = configStore.sanitizeText(s.name, 80);
                        if (!cleanName) return guard.sendJson(res, 400, { ok: false, error: 'Station name cannot be empty.' });
                        cfg.station.name = cleanName;
                        metadataChanged = true;
                    }
                    if (s.description !== undefined) cfg.station.description = configStore.sanitizeText(s.description, 200);
                    if (s.timezone !== undefined) cfg.station.timezone = configStore.sanitizeText(s.timezone, 64) || 'UTC';
                    if (s.defaultLang !== undefined) cfg.station.defaultLang = s.defaultLang === 'ro' ? 'ro' : 'en';
                    if (s.qthLat !== undefined) {
                        cfg.station.qthLat = configStore.parseOptionalCoord(s.qthLat, -90, 90);
                        metadataChanged = true;
                    }
                    if (s.qthLon !== undefined) {
                        cfg.station.qthLon = configStore.parseOptionalCoord(s.qthLon, -180, 180);
                        metadataChanged = true;
                    }
                    if (s.publicQth !== undefined) cfg.station.publicQth = configStore.normalizePublicQth(s.publicQth);
                }

                if (body.features && typeof body.features === 'object') {
                    if (body.features.localNowPlaying !== undefined) {
                        cfg.features.localNowPlaying = Boolean(body.features.localNowPlaying);
                    }
                }

                if (body.tuner && typeof body.tuner === 'object') {
                    const t = body.tuner;
                    if (t.mode !== undefined) {
                        const mode = String(t.mode).trim().toLowerCase();
                        if (!['serial', 'xdrd', 'none'].includes(mode)) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Invalid tuner mode (serial | xdrd | none).' });
                        }
                        if (cfg.tuner.mode !== mode) { cfg.tuner.mode = mode; tunerConnectionChanged = true; }
                    }
                    if (t.serialPort !== undefined) {
                        const sp = String(t.serialPort || '').trim();
                        if (sp && !SERIAL_PATH_RE.test(sp)) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Invalid serial port path.' });
                        }
                        if (cfg.tuner.serialPort !== sp) { cfg.tuner.serialPort = sp; tunerConnectionChanged = true; }
                    }
                    if (t.baudRate !== undefined) {
                        const br = parseInt(t.baudRate, 10);
                        if (!configStore.ALLOWED_BAUD_RATES.includes(br)) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Unsupported serial baud rate.' });
                        }
                        if (cfg.tuner.baudRate !== br) { cfg.tuner.baudRate = br; tunerConnectionChanged = true; }
                    }
                    if (t.xdrdHost !== undefined) {
                        const h = String(t.xdrdHost || '').trim();
                        if (h && !HOST_RE.test(h)) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Invalid xdrd host.' });
                        }
                        if (cfg.tuner.xdrdHost !== (h || '127.0.0.1')) {
                            cfg.tuner.xdrdHost = h || '127.0.0.1';
                            tunerConnectionChanged = true;
                        }
                    }
                    if (t.xdrdPort !== undefined) {
                        const xp = parseInt(t.xdrdPort, 10);
                        if (!Number.isFinite(xp) || xp < 1 || xp > 65535) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Invalid xdrd port (1-65535).' });
                        }
                        if (cfg.tuner.xdrdPort !== xp) { cfg.tuner.xdrdPort = xp; tunerConnectionChanged = true; }
                    }
                    if (t.clearXdrdPassword === true) {
                        cfg.tuner.xdrdPassword = '';
                        tunerConnectionChanged = true;
                    } else if (typeof t.xdrdPassword === 'string' && t.xdrdPassword.length > 0) {
                        cfg.tuner.xdrdPassword = t.xdrdPassword.slice(0, 128);
                        tunerConnectionChanged = true;
                    }
                    if (t.defaultFreq !== undefined) {
                        const df = Number(t.defaultFreq);
                        if (!Number.isFinite(df) || df < 64.0 || df > 108.5) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Default frequency out of range (64.0-108.5 MHz).' });
                        }
                        cfg.tuner.defaultFreq = Number(df.toFixed(2));
                    }
                    if (t.tuningLimit !== undefined) cfg.tuner.tuningLimit = Boolean(t.tuningLimit);
                    if (t.tuningLowerLimit !== undefined) {
                        const lo = Number(t.tuningLowerLimit);
                        if (!Number.isFinite(lo) || lo < 64.0 || lo > 108.0) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Lower band limit out of range (64.0-108.0 MHz).' });
                        }
                        cfg.tuner.tuningLowerLimit = Number(lo.toFixed(2));
                    }
                    if (t.tuningUpperLimit !== undefined) {
                        const hi = Number(t.tuningUpperLimit);
                        if (!Number.isFinite(hi) || hi < 64.5 || hi > 108.5) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Upper band limit out of range (64.5-108.5 MHz).' });
                        }
                        cfg.tuner.tuningUpperLimit = Number(hi.toFixed(2));
                    }
                    if (cfg.tuner.tuningLowerLimit >= cfg.tuner.tuningUpperLimit) {
                        return guard.sendJson(res, 400, { ok: false, error: 'Lower band limit must be less than upper band limit.' });
                    }
                    if (t.deemphasis !== undefined && ['500', '750', '0'].includes(String(t.deemphasis))) {
                        cfg.tuner.deemphasis = String(t.deemphasis);
                    }
                    if (t.levelOffset !== undefined && ['-7.5', '0', '+5', '+10', '+15'].includes(String(t.levelOffset))) {
                        cfg.tuner.levelOffset = String(t.levelOffset);
                    }
                }

                if (body.antennas && typeof body.antennas === 'object') {
                    cfg.antennas = configStore.normalizeAntennas(body.antennas);
                    metadataChanged = true;
                }

                if (body.server && typeof body.server === 'object') {
                    if (body.server.lanOnly !== undefined) {
                        cfg.server.lanOnly = Boolean(body.server.lanOnly);
                    }
                    if (body.server.port !== undefined) {
                        const np = parseInt(body.server.port, 10);
                        if (!Number.isFinite(np) || np < 1024 || np > 65535) {
                            return guard.sendJson(res, 400, { ok: false, error: 'HTTP port must be between 1024 and 65535.' });
                        }
                        if (cfg.server.port !== np) {
                            cfg.server.port = np;
                            portRestartRequired = true;
                        }
                    }
                }

                if (body.security && typeof body.security === 'object') {
                    if (body.security.publicTuner !== undefined) cfg.security.publicTuner = Boolean(body.security.publicTuner);
                    if (body.security.lockToAdmin !== undefined) cfg.security.lockToAdmin = Boolean(body.security.lockToAdmin);
                }

                try {
                    configStore.save();
                } catch (err) {
                    logger.error('Failed to save Admin config:', err.message);
                    return guard.sendJson(res, 500, { ok: false, error: 'Failed to save configuration file.' });
                }

                if (tunerConnectionChanged && tefDriver) tefDriver.reconfigure();
                else if (metadataChanged && tefDriver) tefDriver.refreshMetadataNow();
                if (typeof onConfigChanged === 'function') onConfigChanged();

                logger.info(`[Admin] Configuration updated by ${clientIp}${portRestartRequired ? ' (port change takes effect after restart)' : ''}`);
                return guard.sendJson(res, 200, {
                    ok: true,
                    portRestartRequired,
                    config: configStore.getAdminView()
                });
            }

            if (pathname === '/api/admin/tunelock' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }

                const clearPassword = Boolean(body.clearPassword);
                const newPwd = typeof body.password === 'string' ? body.password : '';
                let tuneSessionsRevoked = false;

                if (clearPassword) {
                    cfg.security.tunePassHash = '';
                    cfg.security.tuneLockEnabled = false;
                    authManager.revokeAllSessions('tune');
                    tuneSessionsRevoked = true;
                    logger.security(`[Admin] Tune Password cleared and Tune Lock disabled by ${clientIp} (tune sessions revoked).`);
                } else {
                    if (newPwd.length > 0) {
                        if (newPwd.length < 4 || newPwd.length > 128) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Tune Password must be between 4 and 128 characters.' });
                        }
                        if (cfg.security.adminPassHash && authManager.verifyPassword(newPwd, cfg.security.adminPassHash)) {
                            return guard.sendJson(res, 400, { ok: false, error: 'Tune Password must be different from the Admin Password.' });
                        }
                        cfg.security.tunePassHash = authManager.hashPassword(newPwd);
                        authManager.revokeAllSessions('tune');
                        tuneSessionsRevoked = true;
                        logger.security(`[Admin] Tune Password updated by ${clientIp} (previous tune sessions revoked).`);
                    }

                    const wantEnabled = body.enabled !== undefined
                        ? Boolean(body.enabled)
                        : Boolean(cfg.security.tuneLockEnabled);

                    if (wantEnabled && !cfg.security.tunePassHash) {
                        return guard.sendJson(res, 400, { ok: false, error: 'Set a Tune Password (min 4 characters) before enabling Tune Lock.' });
                    }

                    const prevEnabled = Boolean(cfg.security.tuneLockEnabled);
                    cfg.security.tuneLockEnabled = Boolean(wantEnabled && cfg.security.tunePassHash);
                    if (prevEnabled !== cfg.security.tuneLockEnabled) {
                        logger.security(`[Admin] Tune Password Lock ${cfg.security.tuneLockEnabled ? 'ENABLED' : 'DISABLED'} by ${clientIp}.`);
                    }
                }

                try {
                    configStore.save();
                } catch (err) {
                    logger.error('Failed to save Tune Lock settings:', err.message);
                    return guard.sendJson(res, 500, { ok: false, error: 'Failed to save configuration file.' });
                }

                if (typeof onConfigChanged === 'function') onConfigChanged();

                return guard.sendJson(res, 200, {
                    ok: true,
                    tuneLockEnabled: Boolean(cfg.security.tuneLockEnabled && cfg.security.tunePassHash),
                    hasTunePass: Boolean(cfg.security.tunePassHash),
                    sessionsRevoked: tuneSessionsRevoked
                });
            }

            if (pathname === '/api/admin/passwords' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }

                const curPwd = String(body.currentPassword || '');
                if (!curPwd || !authManager.verifyPassword(curPwd, cfg.security.adminPassHash)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Current Admin password is incorrect.' });
                }

                const newAdmin = String(body.newAdminPassword || '');
                const newTune = String(body.newTunePassword || '');
                const clearTune = Boolean(body.clearTunePassword);

                if (!newAdmin && !newTune && !clearTune) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Provide a new Admin password (min 8 characters).' });
                }
                if (newAdmin && (newAdmin.length < 8 || newAdmin.length > 128)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'New Admin password must be between 8 and 128 characters.' });
                }
                if (newTune && (newTune.length < 4 || newTune.length > 128)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'New Tune password must be between 4 and 128 characters.' });
                }

                let extraHeaders = {};
                let tuneChanged = false;
                if (newAdmin) {
                    cfg.security.adminPassHash = authManager.hashPassword(newAdmin);
                    authManager.revokeAllSessions('admin');
                    const freshSess = authManager.createSession('admin', clientIp, guard.isRequestSecure(req));
                    extraHeaders = { 'Set-Cookie': freshSess.cookieHeader };
                    logger.security(`Admin password changed by ${clientIp} (previous admin sessions revoked).`);
                }
                if (clearTune) {
                    cfg.security.tunePassHash = '';
                    cfg.security.tuneLockEnabled = false;
                    authManager.revokeAllSessions('tune');
                    tuneChanged = true;
                    logger.security(`Optional Tune password cleared by ${clientIp}.`);
                } else if (newTune) {
                    cfg.security.tunePassHash = authManager.hashPassword(newTune);
                    authManager.revokeAllSessions('tune');
                    tuneChanged = true;
                    logger.security(`Tune password updated by ${clientIp}.`);
                }

                configStore.save();
                if (tuneChanged && typeof onConfigChanged === 'function') onConfigChanged();
                return guard.sendJson(res, 200, {
                    ok: true,
                    hasAdminPass: Boolean(cfg.security.adminPassHash),
                    hasTunePass: Boolean(cfg.security.tunePassHash),
                    tuneLockEnabled: Boolean(cfg.security.tuneLockEnabled && cfg.security.tunePassHash)
                }, extraHeaders);
            }

            if (pathname === '/api/admin/clients' && req.method === 'GET') {
                const clientsList = typeof getConnectedClients === 'function' ? getConnectedClients() : [];
                const banlist = Array.isArray(cfg.security.banlist) ? cfg.security.banlist : [];
                return guard.sendJson(res, 200, {
                    ok: true,
                    selfIp: clientIp,
                    clients: clientsList,
                    banlist
                });
            }

            if (pathname === '/api/admin/ban' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }

                const normTarget = guard.normalizeIp(body.ip);
                if (!normTarget || net.isIP(normTarget) === 0) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Invalid IPv4 or IPv6 address.' });
                }
                if (guard.isLoopbackIp(normTarget)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Loopback address (127.0.0.1 / ::1) cannot be banned.' });
                }
                if (normTarget === guard.normalizeIp(clientIp)) {
                    return guard.sendJson(res, 400, { ok: false, error: 'You cannot ban your own current Admin IP.' });
                }

                if (!Array.isArray(cfg.security.banlist)) cfg.security.banlist = [];
                const already = cfg.security.banlist.some((row) => {
                    const eIp = Array.isArray(row) ? row[0] : (row && typeof row === 'object' ? row.ip : row);
                    return guard.normalizeIp(eIp) === normTarget;
                });
                const reason = configStore.sanitizeText(body.reason || 'Banned by Admin', 80) || 'Banned by Admin';
                if (!already) {
                    cfg.security.banlist.push({
                        ip: normTarget,
                        reason,
                        bannedAt: new Date().toISOString()
                    });
                    configStore.save();
                }

                const kicked = typeof disconnectClientsByIp === 'function' ? disconnectClientsByIp(normTarget) : 0;
                logger.security(`[Admin] Banned IP ${normTarget} (${reason}) — disconnected ${kicked} WS client(s).`);
                return guard.sendJson(res, 200, {
                    ok: true,
                    ip: normTarget,
                    kicked,
                    banlist: cfg.security.banlist
                });
            }

            if (pathname === '/api/admin/unban' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }
                const normTarget = guard.normalizeIp(body.ip);
                if (!normTarget) {
                    return guard.sendJson(res, 400, { ok: false, error: 'Missing IP address.' });
                }
                if (!Array.isArray(cfg.security.banlist)) cfg.security.banlist = [];
                const before = cfg.security.banlist.length;
                cfg.security.banlist = cfg.security.banlist.filter((row) => {
                    const eIp = Array.isArray(row) ? row[0] : (row && typeof row === 'object' ? row.ip : row);
                    return guard.normalizeIp(eIp) !== normTarget;
                });
                if (cfg.security.banlist.length !== before) {
                    configStore.save();
                    logger.security(`[Admin] Unbanned IP ${normTarget} by ${clientIp}.`);
                }
                return guard.sendJson(res, 200, {
                    ok: true,
                    ip: normTarget,
                    removed: before - cfg.security.banlist.length,
                    banlist: cfg.security.banlist
                });
            }

            if (pathname === '/api/admin/devices' && req.method === 'GET') {
                const hw = await collectHardwareInventory();
                return guard.sendJson(res, 200, { ok: true, hardware: hw });
            }

            if (pathname === '/api/admin/audio/devices' && req.method === 'GET') {
                const audioDevices = await platform.listAudioDevices(baseDir).catch(() => []);
                const ff = platform.resolveFfmpegBinary(baseDir);
                const arec = platform.resolveArecordBinary();
                return guard.sendJson(res, 200, {
                    ok: true,
                    platform: platform.PLATFORM,
                    ffmpeg: { found: Boolean(ff.path), source: ff.source },
                    arecord: { found: Boolean(arec.path), source: arec.source },
                    devices: audioDevices,
                    current: {
                        device: cfg.audio.device || '',
                        opusBitrate: cfg.audio.opusBitrate,
                        mp3Fallback: cfg.audio.mp3Fallback !== false
                    },
                    allowedOpusBitrates: configStore.ALLOWED_OPUS_BITRATES
                });
            }

            if (pathname === '/api/admin/audio/config' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }

                if (body.device !== undefined) {
                    cfg.audio.device = sanitizeDeviceInput(body.device);
                }
                if (body.opusBitrate !== undefined) {
                    const br = parseInt(body.opusBitrate, 10);
                    if (!configStore.ALLOWED_OPUS_BITRATES.includes(br)) {
                        return guard.sendJson(res, 400, {
                            ok: false,
                            error: `Invalid opusBitrate. Allowed: ${configStore.ALLOWED_OPUS_BITRATES.join(', ')} kbps.`
                        });
                    }
                    cfg.audio.opusBitrate = br;
                }
                if (body.mp3Fallback !== undefined) {
                    cfg.audio.mp3Fallback = Boolean(body.mp3Fallback);
                }

                try {
                    configStore.save();
                } catch (err) {
                    logger.error('Failed to save audio settings:', err.message);
                    return guard.sendJson(res, 500, { ok: false, error: 'Failed to save configuration file.' });
                }

                if (audioPipeline) audioPipeline.reconfigure();
                logger.info(`[Audio] Config updated & saved: device="${cfg.audio.device}", opus=${cfg.audio.opusBitrate}k, mp3Fallback=${cfg.audio.mp3Fallback}`);

                return guard.sendJson(res, 200, {
                    ok: true,
                    config: {
                        device: cfg.audio.device,
                        opusBitrate: cfg.audio.opusBitrate,
                        mp3Fallback: cfg.audio.mp3Fallback
                    },
                    audio: audioPipeline ? audioPipeline.getPublicStatus() : null
                });
            }

            if (pathname === '/api/admin/audio/mixer' && req.method === 'GET') {
                const alsa = await alsaMixer.inspectCard(cfg.audio.device || '');
                const tefVol = configStore.clampTefVolume ? configStore.clampTefVolume(cfg.tuner.tefVolume, 100) : 100;
                const inputGainDb = configStore.clampInputGainDb ? configStore.clampInputGainDb(cfg.audio.inputGainDb, 0) : 0;
                const audStatus = audioPipeline ? audioPipeline.getPublicStatus() : null;
                return guard.sendJson(res, 200, {
                    ok: true,
                    device: cfg.audio.device || '',
                    tefVolume: tefVol,
                    tefVolumeDb: Number(((tefVol - 100) * 0.6).toFixed(1)),
                    inputGainDb,
                    savedAlsa: {
                        alsaControl: cfg.audio.alsaControl || '',
                        alsaPercent: cfg.audio.alsaPercent !== undefined ? cfg.audio.alsaPercent : null,
                        alsaCaptureOn: cfg.audio.alsaCaptureOn !== false,
                        alsaSourceControl: cfg.audio.alsaSourceControl || '',
                        alsaSourceItem: cfg.audio.alsaSourceItem || ''
                    },
                    alsa,
                    vu: audStatus ? audStatus.vu : null
                });
            }

            if (pathname === '/api/admin/audio/mixer' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }

                let alsaState = null;
                const persist = body.save !== false;

                if (body.tefVolume !== undefined) {
                    const vol = configStore.clampTefVolume ? configStore.clampTefVolume(body.tefVolume, 100) : Math.max(0, Math.min(100, Math.round(Number(body.tefVolume) || 0)));
                    cfg.tuner.tefVolume = vol;
                    if (tefDriver && typeof tefDriver.setTefVolume === 'function') {
                        tefDriver.setTefVolume(vol);
                    }
                }

                if (body.inputGainDb !== undefined) {
                    const gainDb = configStore.clampInputGainDb ? configStore.clampInputGainDb(body.inputGainDb, 0) : Math.max(-12, Math.min(18, Number(body.inputGainDb) || 0));
                    cfg.audio.inputGainDb = gainDb;
                    if (audioPipeline && typeof audioPipeline.setInputGainDb === 'function') {
                        audioPipeline.setInputGainDb(gainDb);
                    }
                }

                if (body.alsaSourceControl && body.alsaSourceItem) {
                    const rSrc = await alsaMixer.setCaptureSource(cfg.audio.device || '', {
                        control: String(body.alsaSourceControl),
                        item: String(body.alsaSourceItem)
                    });
                    if (!rSrc.ok) {
                        return guard.sendJson(res, 400, { ok: false, error: rSrc.error || 'Failed to set ALSA capture source.' });
                    }
                    cfg.audio.alsaSourceControl = String(body.alsaSourceControl);
                    cfg.audio.alsaSourceItem = String(body.alsaSourceItem);
                    alsaState = rSrc.alsa;
                }

                if (body.alsaControl && (body.alsaPercent !== undefined || body.alsaCaptureOn !== undefined)) {
                    const pct = body.alsaPercent !== undefined && body.alsaPercent !== null
                        ? Math.max(0, Math.min(100, Math.round(Number(body.alsaPercent) || 0)))
                        : undefined;
                    const capOn = body.alsaCaptureOn !== undefined ? Boolean(body.alsaCaptureOn) : undefined;
                    const rVol = await alsaMixer.setCaptureControl(cfg.audio.device || '', {
                        control: String(body.alsaControl),
                        percent: pct,
                        captureOn: capOn
                    });
                    if (!rVol.ok) {
                        return guard.sendJson(res, 400, { ok: false, error: rVol.error || 'Failed to set ALSA capture gain.' });
                    }
                    cfg.audio.alsaControl = String(body.alsaControl);
                    if (pct !== undefined) cfg.audio.alsaPercent = pct;
                    if (capOn !== undefined) cfg.audio.alsaCaptureOn = capOn;
                    alsaState = rVol.alsa;
                }

                if (persist) {
                    try {
                        configStore.save();
                    } catch (err) {
                        logger.error('Failed to save audio mixer settings:', err.message);
                        return guard.sendJson(res, 500, { ok: false, error: 'Failed to save configuration file.' });
                    }
                    logger.info(`[Audio/Mixer] Saved: TEF=Y${cfg.tuner.tefVolume}, DigitalTrim=${cfg.audio.inputGainDb}dB${cfg.audio.alsaControl ? `, ALSA=${cfg.audio.alsaControl}:${cfg.audio.alsaPercent}%` : ''}`);
                }

                if (!alsaState) alsaState = await alsaMixer.inspectCard(cfg.audio.device || '');
                const tefVol = configStore.clampTefVolume ? configStore.clampTefVolume(cfg.tuner.tefVolume, 100) : 100;
                const audStatus = audioPipeline ? audioPipeline.getPublicStatus() : null;
                return guard.sendJson(res, 200, {
                    ok: true,
                    saved: persist,
                    tefVolume: tefVol,
                    tefVolumeDb: Number(((tefVol - 100) * 0.6).toFixed(1)),
                    inputGainDb: cfg.audio.inputGainDb,
                    alsa: alsaState,
                    vu: audStatus ? audStatus.vu : null
                });
            }

            // Admin-only DAB+ Hardware / Binary / Engine / Cache control
            if (pathname === '/api/admin/dab/devices' && req.method === 'GET') {
                if (!dabController) return guard.sendJson(res, 503, { ok: false, error: 'DAB+ controller unavailable.' });
                const info = await dabController.getAdminDevicesInfo();
                return guard.sendJson(res, 200, { ok: true, ...info });
            }

            if (pathname === '/api/admin/dab/config' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                if (!dabController) return guard.sendJson(res, 503, { ok: false, error: 'DAB+ controller unavailable.' });
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }
                const r = await dabController.updateAdminConfig(body);
                return guard.sendJson(res, r.status || (r.ok ? 200 : 400), {
                    ok: r.ok,
                    restarted: r.restarted,
                    status: r.statusPayload,
                    error: r.error
                });
            }

            if (pathname === '/api/admin/dab/engine' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                if (!dabController) return guard.sendJson(res, 503, { ok: false, error: 'DAB+ controller unavailable.' });
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }
                const r = await dabController.handleEngineAction(body.action);
                return guard.sendJson(res, r.status || (r.ok ? 200 : 400), {
                    ok: r.ok,
                    status: r.statusPayload,
                    error: r.error
                });
            }

            if ((pathname === '/api/admin/dab/clear-cache' || pathname === '/api/admin/dab/cache/clear') && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                if (!dabController) return guard.sendJson(res, 503, { ok: false, error: 'DAB+ controller unavailable.' });
                return guard.sendJson(res, 200, dabController.clearCache());
            }

            if (pathname === '/api/admin/console' && req.method === 'GET') {
                return guard.sendJson(res, 200, { ok: true, lines: logger.getLines(300) });
            }

            if (pathname === '/api/admin/console/clear' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                logger.clear();
                logger.info(`Live console buffer cleared by Admin (${clientIp}).`);
                return guard.sendJson(res, 200, { ok: true, lines: logger.getLines(300) });
            }

            if (pathname === '/api/admin/tx/status' && req.method === 'GET') {
                return guard.sendJson(res, 200, { ok: true, tx: txLocal ? txLocal.getStatus() : { count: 0 } });
            }

            if (pathname === '/api/admin/tx/clear' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                const r = txLocal ? txLocal.clear() : { ok: true, totalStored: 0 };
                if (tefDriver) tefDriver.refreshMetadataNow();
                return guard.sendJson(res, 200, r);
            }

            if (pathname === '/api/admin/timelimit' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                if (!timeLimit) {
                    return guard.sendJson(res, 503, { ok: false, error: 'Time limit manager unavailable.' });
                }
                let body;
                try {
                    body = await guard.readJsonBody(req, 4096);
                } catch (err) {
                    return guard.sendJson(res, err.status || 400, { ok: false, error: err.message });
                }
                const updated = timeLimit.updateSettings({
                    enabled: body.enabled,
                    activeMinutes: body.activeMinutes,
                    cooldownMinutes: body.cooldownMinutes
                });
                if (updated.ok && typeof onTimeLimitChanged === 'function') {
                    onTimeLimitChanged();
                }
                return guard.sendJson(res, updated.status || 200, updated);
            }

            if (pathname === '/api/admin/tuner/reconnect' && req.method === 'POST') {
                if (!guard.isSameOrigin(req, currentPort)) {
                    return guard.sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
                }
                configStore.load();
                if (tefDriver) {
                    tefDriver.reconfigure();
                    tefDriver.refreshMetadataNow();
                }
                if (audioPipeline) audioPipeline.reconfigure();
                return guard.sendJson(res, 200, { ok: true, tuner: tefDriver ? tefDriver.getState() : null });
            }

            return guard.sendJson(res, 404, { ok: false, error: 'Unknown admin endpoint' });
        }

        // =====================================================================
        // STATIC FILE SERVING (block direct static access to logos/ — served via validated API)
        // =====================================================================
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            return guard.sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        }

        let decodedPath;
        try {
            decodedPath = decodeURIComponent(pathname);
        } catch (e) {
            return guard.sendJson(res, 400, { ok: false, error: 'Bad Request' });
        }

        if (decodedPath === '/' || decodedPath === '/index.html') {
            return serveStaticFile(req, res, 'index.html');
        }
        if (decodedPath === '/setup' || decodedPath === '/setup.html') {
            res.writeHead(302, { Location: '/' });
            res.end();
            return;
        }
        if (decodedPath.toLowerCase().startsWith('/logos/')) {
            return guard.sendJson(res, 403, { ok: false, error: 'Use /api/logo/file or /api/artist-photo.' });
        }

        return serveStaticFile(req, res, decodedPath.replace(/^\/+/, ''));
    }

    const server = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
            logger.error('Unhandled HTTP error:', err && err.message ? err.message : String(err));
            if (!res.headersSent) {
                guard.sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
            }
        });
    });

    server.headersTimeout = 15000;
    server.requestTimeout = 30000;
    server.keepAliveTimeout = 10000;

    server.on('clientError', (err, socket) => {
        if (!socket) return;
        if ((err && err.code === 'ECONNRESET') || socket.destroyed || socket.errored || !socket.writable) {
            try { socket.destroy(); } catch (e) {}
            return;
        }
        try {
            socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        } catch (e) {
            try { socket.destroy(); } catch (e2) {}
        }
    });

    function listen(port = currentPort, host = currentBindHost) {
        return new Promise((resolve, reject) => {
            const onErr = (err) => {
                server.removeListener('listening', onListening);
                reject(err);
            };
            const onListening = () => {
                server.removeListener('error', onErr);
                const addr = server.address();
                currentPort = (addr && typeof addr === 'object' && addr.port) ? addr.port : port;
                currentBindHost = host;
                resolve({ port: currentPort, host: currentBindHost });
            };
            server.once('error', onErr);
            server.once('listening', onListening);
            server.listen(port, host);
        });
    }

    async function rebindPort(newPort) {
        await new Promise((resolve) => {
            server.close(() => resolve());
            if (typeof server.closeAllConnections === 'function') {
                server.closeAllConnections();
            }
        });
        await listen(newPort, currentBindHost);
        logger.info(`HTTP server rebound and listening on http://${currentBindHost}:${currentPort}`);
    }

    function close() {
        return new Promise((resolve) => {
            server.close(() => resolve());
            if (typeof server.closeAllConnections === 'function') {
                server.closeAllConnections();
            }
        });
    }

    return {
        server,
        listen,
        rebindPort,
        close,
        getPort: () => currentPort
    };
}

module.exports = { createHttpServer };
