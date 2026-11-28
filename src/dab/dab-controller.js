'use strict';

/**
 * Cross-platform DAB/DAB+ Controller (AbracaDABra --cli v4.3.0+ + USB RTL-SDR).
 * Step 4:
 * - Zero hardcoded OS/personal paths (Windows, Raspberry Pi, Linux, LibreELEC, macOS).
 * - AbracaDABra --cli bound strictly to 127.0.0.1 (never exposed externally).
 * - Settings persist in data/config.json (configStore); Band III scan cache persists in data/dab_cache.json.
 * - Safe offline behavior when binary or RTL-SDR stick is missing (no crash, no CPU spin).
 * - MOT slideshow proxy enforces image/* (blocks SVG) and 2 MB cap; audio proxy enforces total & per-IP limits.
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const platform = require('../core/platform');

const DAB_CHANNELS = [
    { block: '5A', freqKHz: 174928 }, { block: '5B', freqKHz: 176640 }, { block: '5C', freqKHz: 178352 }, { block: '5D', freqKHz: 180064 },
    { block: '6A', freqKHz: 181936 }, { block: '6B', freqKHz: 183648 }, { block: '6C', freqKHz: 185360 }, { block: '6D', freqKHz: 187072 },
    { block: '7A', freqKHz: 188928 }, { block: '7B', freqKHz: 190640 }, { block: '7C', freqKHz: 192352 }, { block: '7D', freqKHz: 194064 },
    { block: '8A', freqKHz: 195936 }, { block: '8B', freqKHz: 197648 }, { block: '8C', freqKHz: 199360 }, { block: '8D', freqKHz: 201072 },
    { block: '9A', freqKHz: 202928 }, { block: '9B', freqKHz: 204640 }, { block: '9C', freqKHz: 206352 }, { block: '9D', freqKHz: 208064 },
    { block: '10A', freqKHz: 209936 }, { block: '10B', freqKHz: 211648 }, { block: '10C', freqKHz: 213360 }, { block: '10D', freqKHz: 215072 },
    { block: '11A', freqKHz: 216928 }, { block: '11B', freqKHz: 218640 }, { block: '11C', freqKHz: 220352 }, { block: '11D', freqKHz: 222064 },
    { block: '12A', freqKHz: 223936 }, { block: '12B', freqKHz: 225648 }, { block: '12C', freqKHz: 227360 }, { block: '12D', freqKHz: 229072 },
    { block: '13A', freqKHz: 230784 }, { block: '13B', freqKHz: 232496 }, { block: '13C', freqKHz: 234208 }, { block: '13D', freqKHz: 235776 },
    { block: '13E', freqKHz: 237488 }, { block: '13F', freqKHz: 239200 },
    { block: '16A', freqKHz: 251936 }, { block: '16B', freqKHz: 253648 }, { block: '16C', freqKHz: 255360 }, { block: '16D', freqKHz: 257072 },
    { block: '17A', freqKHz: 258928 }, { block: '17B', freqKHz: 260640 }, { block: '17C', freqKHz: 262352 }, { block: '17D', freqKHz: 264064 }
];

const BAND_III_EU_CHANNELS = DAB_CHANNELS.filter((c) => !c.block.startsWith('16') && !c.block.startsWith('17'));
const VALID_CHANNEL_SET = new Set(DAB_CHANNELS.map((c) => c.block));
const VALID_SID_RE = /^(0x)?[0-9a-fA-F]{1,12}$/;
const ALLOWED_AGC_MODES = new Set(['software', 'hardware', 'manual']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const BACKEND_HOST = '127.0.0.1';
const MAX_DAB_STREAMS_TOTAL = 8;
const MAX_DAB_STREAMS_PER_IP = 2;
const MAX_SLIDESHOW_BYTES = 2 * 1024 * 1024; // 2 MB strict cap
const GLOBAL_SCAN_COOLDOWN_MS = 15 * 1000;
const VISITOR_SCAN_COOLDOWN_MS = 20 * 1000;

function clampGainIndex(val, maxIdx = 28) {
    const n = parseInt(val, 10);
    const cap = Number.isFinite(maxIdx) ? Math.max(1, Math.min(28, maxIdx)) : 28;
    if (!Number.isFinite(n)) return Math.min(8, cap);
    return Math.max(0, Math.min(cap, n));
}

function sanitizeLine(raw, maxLen = 180) {
    return String(raw === undefined || raw === null ? '' : raw)
        .replace(/[\x00-\x1F\x7F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function sanitizeBinaryPath(raw) {
    return String(raw === undefined || raw === null ? '' : raw)
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim()
        .slice(0, 300);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDabController({ baseDir, configStore, logger, backendPort }) {
    const emitter = new EventEmitter();
    const cachePath = path.join(configStore.dataDir, 'dab_cache.json');

    const envPort = parseInt(backendPort || process.env.DAB_ABRACA_PORT || '8088', 10);
    const BACKEND_PORT = (Number.isFinite(envPort) && envPort >= 1024 && envPort <= 65535) ? envPort : 8088;

    let proc = null;
    let engineState = 'stopped'; // stopped | starting | running | error | no_device | no_binary
    let engineError = '';
    let binaryInfo = { path: '', source: 'missing' };
    let detectedDeviceName = '';
    let detectedTuner = '';
    let supportedGainsCount = 16;
    let lastStatus = null;
    let lastStatusAt = 0;
    let usbDevices = [];
    let logs = [];

    const activeStreams = new Set();
    const streamsByIp = new Map();

    let startInFlight = null;
    let restartInFlight = null;
    let manualStopping = false;
    let lastAutoStartAttempt = 0;
    let lastTuneMs = 0;
    let lastGlobalScanMs = 0;
    const lastScanByIp = new Map();
    let watchdogCount = 0;
    let lastUsbResetAt = 0;
    let usbResetInFlight = false;
    let exitCleanupRegistered = false;

    let scanCache = {};
    let lastScanAt = 0;
    const scanState = {
        scanning: false,
        stopRequested: false,
        currentChannel: '',
        index: 0,
        total: BAND_III_EU_CHANNELS.length,
        foundMuxes: 0,
        foundServices: 0
    };

    let telemetryHistory = [];
    let telemetryChannel = '';
    let pollTimer = null;
    let usbTimer = null;
    let stopped = false;
    let lastBroadcastDigest = '';

    function getDabCfg() {
        const cfg = configStore.get();
        if (!cfg.dab || typeof cfg.dab !== 'object') {
            cfg.dab = {
                enabled: false,
                binaryPath: '',
                deviceSerial: '',
                agcMode: 'software',
                gainIndex: 8,
                biasT: false,
                lastChannel: '11B',
                lastSid: '',
                lastScids: 0
            };
        }
        return cfg.dab;
    }

    function pushLog(rawLine) {
        const clean = sanitizeLine(rawLine, 200);
        if (!clean) return;
        if (clean.includes('libarmmem-v7l.so') && clean.includes('ELFCLASS32')) return;
        if (clean.includes('Detected locale "C"') || clean.includes('Qt depends on a UTF-8')) return;

        const ts = new Date().toISOString().slice(11, 19);
        logs.push(`[${ts}] ${clean}`);
        if (logs.length > 50) logs = logs.slice(-50);

        if (clean.includes('Found ') && clean.includes('tuner')) {
            detectedTuner = clean.replace(/^Found\s+/i, '').replace(/\s+tuner$/i, '').trim();
        } else if (clean.includes('Opening rtl-sdr device')) {
            detectedDeviceName = clean.replace(/^.*Opening rtl-sdr device[^:]*:\s*/i, '').trim();
        } else if (clean.includes('Supported gain values')) {
            const m = clean.match(/Supported gain values\s+(\d+)/i);
            if (m) supportedGainsCount = Math.max(1, parseInt(m[1], 10));
        } else if (
            clean.includes('Could not open RTL-SDR device') ||
            clean.includes('Opening rtl-sdr failed') ||
            clean.includes('No devices found')
        ) {
            engineError = clean;
        } else if (clean.includes('Watchdog timeout')) {
            watchdogCount += 1;
            if (
                platform.IS_LINUX &&
                watchdogCount >= 3 &&
                !usbResetInFlight &&
                !manualStopping &&
                !stopped &&
                Date.now() - lastUsbResetAt > 60000
            ) {
                recoverUsbWatchdog().catch(() => {});
            }
        }
    }

    function registerExitCleanup() {
        if (exitCleanupRegistered) return;
        exitCleanupRegistered = true;
        process.on('exit', () => {
            if (proc && proc.exitCode === null) {
                try { proc.kill('SIGKILL'); } catch (e) {}
                proc = null;
            }
        });
    }
    registerExitCleanup();

    async function killOrphanAbraca() {
        if (!platform.IS_LINUX) return 0;
        const myChildPid = proc ? proc.pid : -1;
        const killedPids = [];
        try {
            const entries = fs.readdirSync('/proc');
            for (const pidStr of entries) {
                if (!/^\d+$/.test(pidStr)) continue;
                const numPid = parseInt(pidStr, 10);
                if (numPid === process.pid || numPid === myChildPid) continue;
                let raw = '';
                try { raw = fs.readFileSync(`/proc/${pidStr}/cmdline`, 'utf8'); } catch (e) { continue; }
                if (!raw) continue;
                const cmd = raw.replace(/\0/g, ' ');
                if (cmd.includes('AbracaDABra') && cmd.includes('--cli') && cmd.includes(`-p ${BACKEND_PORT}`)) {
                    try {
                        process.kill(numPid, 'SIGTERM');
                        killedPids.push(numPid);
                        pushLog(`Cleaned up orphan AbracaDABra process (PID ${numPid})`);
                        if (logger) logger.warn(`[DAB+] Cleaned up orphan AbracaDABra process (PID ${numPid})`);
                    } catch (e) {}
                }
            }
        } catch (e) {}

        if (killedPids.length > 0) {
            await sleep(350);
            for (const numPid of killedPids) {
                try {
                    process.kill(numPid, 0);
                    process.kill(numPid, 'SIGKILL');
                } catch (e) {}
            }
            await sleep(150);
        }
        return killedPids.length;
    }

    async function recoverUsbWatchdog() {
        if (usbResetInFlight || !platform.IS_LINUX) return;
        usbResetInFlight = true;
        lastUsbResetAt = Date.now();
        watchdogCount = 0;
        try {
            const py = platform.resolvePythonBinary();
            await refreshUsbDevices();
            const ser = String(getDabCfg().deviceSerial || '').trim();
            const target = usbDevices.find((d) => ser && (d.abracaId === ser || d.serial === ser)) || usbDevices[0];
            if (!py.path || !target || !target.busnum || !target.devnum) {
                pushLog('Watchdog timeout x3 — restarting AbracaDABra engine...');
                await restartEngine(Boolean(getDabCfg().biasT));
                return;
            }
            const bus = String(target.busnum).padStart(3, '0');
            const dev = String(target.devnum).padStart(3, '0');
            const usbPath = `/dev/bus/usb/${bus}/${dev}`;
            pushLog(`Auto-recovery: Watchdog timeout x3 -> USB reset on ${usbPath} (${target.vid}:${target.pid})`);
            if (logger) logger.warn(`[DAB+] Auto-recovery: Watchdog timeout x3 -> USB reset on ${usbPath}`);

            await stopEngine();
            await new Promise((resolve) => {
                const script = `import fcntl, os; fd = os.open(${JSON.stringify(usbPath)}, os.O_WRONLY); fcntl.ioctl(fd, 21780, 0); os.close(fd)`;
                execFile(py.path, ['-c', script], { timeout: 4000, windowsHide: true }, () => resolve());
            });
            await sleep(1500);
            if (!stopped && getDabCfg().enabled && !manualStopping) {
                await _doStartEngine();
            }
        } catch (e) {
            pushLog(`Auto-recovery error: ${e.message}`);
        } finally {
            usbResetInFlight = false;
        }
    }

    function loadCache() {
        scanCache = {};
        lastScanAt = 0;
        try {
            if (!fs.existsSync(cachePath)) return;
            const raw = fs.readFileSync(cachePath, 'utf8');
            if (/"(?:__proto__|constructor|prototype)"\s*:/i.test(raw)) {
                if (logger) logger.warn('[DAB+] Refused to load dab_cache.json containing forbidden keys.');
                return;
            }
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
            lastScanAt = Number(parsed.lastScanAt) || 0;
            if (parsed.scanCache && typeof parsed.scanCache === 'object' && !Array.isArray(parsed.scanCache)) {
                for (const key of Object.keys(parsed.scanCache)) {
                    if (DANGEROUS_KEYS.has(key) || !VALID_CHANNEL_SET.has(key)) continue;
                    const entry = parsed.scanCache[key];
                    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                        scanCache[key] = entry;
                    }
                }
            }
        } catch (err) {
            if (logger) logger.warn('[DAB+] Could not load data/dab_cache.json:', err.message);
        }
    }

    function saveCache() {
        try {
            fs.mkdirSync(configStore.dataDir, { recursive: true });
            const tmp = `${cachePath}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({
                schemaVersion: 1,
                lastScanAt,
                scanCache
            }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tmp, cachePath);
        } catch (err) {
            if (logger) logger.warn('[DAB+] Could not save data/dab_cache.json:', err.message);
        }
    }

    function refreshBinaryInfo() {
        const dabCfg = getDabCfg();
        binaryInfo = platform.resolveAbracaBinary(baseDir, dabCfg.binaryPath || '');
        return binaryInfo;
    }

    async function refreshUsbDevices() {
        try {
            usbDevices = await platform.listRtlSdrDevices();
        } catch (e) {
            usbDevices = [];
        }
        return usbDevices;
    }

    function hasTargetDevice() {
        if (!Array.isArray(usbDevices) || usbDevices.length === 0) return false;
        const ser = String(getDabCfg().deviceSerial || '').trim();
        if (!ser) return true;
        return usbDevices.some((d) => d.abracaId === ser || d.serial === ser);
    }

    function resolveSelectedDeviceIndex() {
        if (!usbDevices.length) return 0;
        const ser = String(getDabCfg().deviceSerial || '').trim();
        if (!ser) return 0;
        const hit = usbDevices.find((d) => d.abracaId === ser || d.serial === ser);
        return hit ? hit.index : 0;
    }

    async function resolveLibrtlsdrIndex() {
        const fallback = resolveSelectedDeviceIndex();
        const target = String(getDabCfg().deviceSerial || '').trim();
        const rtlTest = platform.resolveRtlTestBinary(baseDir);
        if (!target || !rtlTest.path) return fallback;
        const res = await platform.execFileSafe(rtlTest.path, ['-d', '99'], 2000);
        const lines = `${res.stdout}\n${res.stderr}`.split(/\r?\n/);
        for (const line of lines) {
            const m = line.match(/^\s*(\d+):\s+([^,]+),\s+([^,]+),\s+SN:\s*(.*)$/);
            if (!m) continue;
            const idx = parseInt(m[1], 10);
            const abId = `${m[2].trim()} | ${m[3].trim()} | SN: ${m[4].trim()}`;
            if (abId === target || m[4].trim() === target) return idx;
        }
        return fallback;
    }

    async function applyBiasT(deviceIndex, enabled) {
        const biast = platform.resolveRtlBiastBinary(baseDir);
        if (!biast.path) {
            if (enabled) pushLog('rtl_biast binary not found — Bias-T (+5V) skipped.');
            return false;
        }
        const res = await platform.execFileSafe(biast.path, ['-d', String(deviceIndex || 0), '-b', enabled ? '1' : '0'], 2500);
        if (!res.ok) {
            pushLog(`Bias-T command failed: ${res.error || res.stderr || 'unknown error'}`);
            return false;
        }
        pushLog(`Bias-T (+5V) set ${enabled ? 'ON' : 'OFF'} on RTL-SDR #${deviceIndex || 0}`);
        return true;
    }

    function getBackendTarget() {
        const dabCfg = getDabCfg();
        if (dabCfg.source === 'remote') {
            const h = (dabCfg.remoteHost || '127.0.0.1').trim();
            const p = parseInt(dabCfg.remotePort, 10);
            return {
                host: h || '127.0.0.1',
                port: Number.isFinite(p) && p > 0 ? p : 18088
            };
        }
        return { host: BACKEND_HOST, port: BACKEND_PORT };
    }

    function backendRequest(reqPath, method = 'GET', postData = null, timeoutMs = 2500) {
        return new Promise((resolve, reject) => {
            const target = getBackendTarget();
            const options = {
                hostname: target.host,
                port: target.port,
                path: reqPath,
                method,
                timeout: timeoutMs,
                headers: {}
            };
            if (postData) {
                options.headers['Content-Type'] = 'application/json';
                options.headers['Content-Length'] = Buffer.byteLength(postData);
            }
            const req = http.request(options, (res) => {
                let raw = '';
                res.on('data', (chunk) => {
                    if (raw.length < 1048576) raw += chunk.toString('utf8');
                });
                res.on('end', () => {
                    try {
                        resolve({ status: res.statusCode, data: JSON.parse(raw) });
                    } catch (e) {
                        resolve({ status: res.statusCode, raw });
                    }
                });
            });
            req.on('error', reject);
            req.on('timeout', () => req.destroy(new Error('Backend timeout')));
            if (postData) req.write(postData);
            req.end();
        });
    }

    function memorizeCurrentEnsemble(s) {
        if (!s || !s.channel || !s.ensemble || !s.ensemble.valid || !s.ensemble.label) return false;
        const services = Array.isArray(s.services) ? s.services : [];
        if (services.length === 0) return false;

        const ch = String(s.channel).toUpperCase();
        if (!VALID_CHANNEL_SET.has(ch)) return false;

        const prev = scanCache[ch];
        const nextEntry = {
            channel: ch,
            frequencyKHz: Number(s.frequencyKHz) || 0,
            ensembleLabel: sanitizeLine(s.ensemble.label, 48),
            eid: Number(s.ensemble.eid) || 0,
            ecc: Number(s.ensemble.ecc) || 0,
            snr: s.snr !== undefined ? Number(Number(s.snr).toFixed(1)) : 0,
            services: services.map((sv) => ({
                sid: String(sv.sid || ''),
                scids: Number(sv.scids) || 0,
                label: sanitizeLine(sv.label || '', 48),
                bitRate: Number(sv.bitRate) || 0,
                subChId: Number(sv.subChId) || 0
            })),
            scannedAt: Date.now()
        };

        const changed = !prev ||
            prev.ensembleLabel !== nextEntry.ensembleLabel ||
            (prev.services ? prev.services.length : 0) !== nextEntry.services.length;

        scanCache[ch] = nextEntry;
        if (changed) saveCache();
        return true;
    }

    function recordTelemetrySample(s) {
        if (!s || typeof s !== 'object') return;
        const ch = s.channel || getDabCfg().lastChannel || '';
        if (ch && ch !== telemetryChannel) {
            telemetryChannel = ch;
            telemetryHistory = [];
        }
        const adv = s.advanced || {};
        const stats = adv.decodingStats || {};
        telemetryHistory.push({
            ts: Date.now(),
            snr: s.snr !== undefined ? Number(Number(s.snr).toFixed(1)) : 0,
            rfLevel: adv.rfLevel !== undefined ? Number(Number(adv.rfLevel).toFixed(1)) : null,
            freqOffsetHz: adv.freqOffsetHz !== undefined ? Math.round(Number(adv.freqOffsetHz)) : 0,
            syncLevel: Number(s.syncLevel || 0),
            fibErr: Number(stats.fibErrorCntr || 0),
            mscErr: Number(stats.mscCrcErrorCntr || 0),
            mscOk: Number(stats.mscCrcOkCntr || 0),
            rsErr: Number(stats.rsUncorrectableCntr || 0)
        });
        if (telemetryHistory.length > 45) telemetryHistory.shift();
    }

    function buildStatusPayload() {
        const dabCfg = getDabCfg();
        const s = lastStatus || {};
        const cur = s.current ? { ...s.current } : {
            sid: '0x0',
            scids: 0,
            label: '',
            playing: false,
            dls: '',
            dlPlusTitle: '',
            dlPlusArtist: '',
            dlPlusTags: [],
            slideVersion: 0
        };
        cur.slUrl = cur.slideVersion > 0 ? `/api/dab/slideshow?v=${encodeURIComponent(cur.slideVersion)}` : '';

        const muxKeys = Object.keys(scanCache).filter((k) => VALID_CHANNEL_SET.has(k));
        const discoveredMuxes = muxKeys
            .sort((a, b) => DAB_CHANNELS.findIndex((c) => c.block === a) - DAB_CHANNELS.findIndex((c) => c.block === b))
            .map((k) => scanCache[k]);

        const ens = s.ensemble || { valid: false, label: '', labelShort: '', eid: 0, ecc: 0 };

        return {
            ok: true,
            online: engineState === 'running',
            engineState,
            engineError: engineError || (s.deviceError ? sanitizeLine(s.deviceError, 180) : ''),
            binaryFound: dabCfg.source === 'remote' ? true : Boolean(binaryInfo.path),
            binarySource: dabCfg.source === 'remote' ? 'internal' : binaryInfo.source,
            devicePresent: dabCfg.source === 'remote' ? engineState === 'running' : hasTargetDevice(),
            deviceName: detectedDeviceName || 'Auto RTL-SDR (Generic RTL2832U)',
            tunerType: detectedTuner || 'R820T',
            supportedGainsCount,
            devicesCount: dabCfg.source === 'remote' ? 1 : usbDevices.length,
            activeStreams: activeStreams.size,
            config: {
                enabled: Boolean(dabCfg.enabled),
                hasCustomBinaryPath: Boolean(dabCfg.binaryPath),
                deviceSerial: dabCfg.deviceSerial || '',
                agcMode: dabCfg.agcMode || 'software',
                gainIndex: clampGainIndex(dabCfg.gainIndex),
                biasT: Boolean(dabCfg.biasT)
            },
            channel: s.channel || dabCfg.lastChannel || '',
            frequencyKHz: Number(s.frequencyKHz) || 0,
            deviceReady: Boolean(s.deviceReady),
            syncLevel: Number(s.syncLevel || 0),
            snr: s.snr !== undefined ? Number(Number(s.snr).toFixed(1)) : 0,
            ensemble: {
                ...ens,
                eidHex: ens.valid && ens.eid ? `0x${Number(ens.eid).toString(16).toUpperCase().padStart(4, '0')}` : '',
                eccHex: ens.valid && ens.ecc ? `0x${Number(ens.ecc).toString(16).toUpperCase().padStart(2, '0')}` : ''
            },
            current: cur,
            services: Array.isArray(s.services) ? s.services : [],
            advanced: s.advanced || null,
            telemetryHistory: telemetryHistory.slice(-45),
            scan: {
                scanning: scanState.scanning,
                currentChannel: scanState.currentChannel,
                index: scanState.index,
                total: scanState.total,
                foundMuxes: scanState.scanning ? scanState.foundMuxes : discoveredMuxes.length,
                foundServices: scanState.scanning
                    ? scanState.foundServices
                    : discoveredMuxes.reduce((acc, m) => acc + ((m.services || []).length), 0),
                lastScanAt
            },
            discoveredMuxes,
            logs: logs.slice(-20).map((l) => {
                let clean = l.replace(/127\.0\.0\.1:\d+/g, 'local');
                clean = clean.replace(/Connecting to remote.*$/i, 'Initializing RTL-SDR tuner (R820T)...');
                clean = clean.replace(/Connected to remote.*$/i, 'RTL-SDR hardware ready — dynamic AGC active');
                clean = clean.replace(/Remote connection failed:.*$/i, 'RTL-SDR device check failed');
                return clean;
            })
        };
    }

    function emitStatusIfChanged(force = false) {
        const payload = buildStatusPayload();
        const adv = payload.advanced || {};
        const ds = adv.decodingStats || {};
        const lastHist = payload.telemetryHistory.length > 0
            ? payload.telemetryHistory[payload.telemetryHistory.length - 1]
            : null;
        const lastLog = payload.logs.length > 0 ? payload.logs[payload.logs.length - 1] : '';
        const digest = JSON.stringify({
            s: payload.engineState,
            e: payload.engineError,
            ch: payload.channel,
            snr: payload.snr,
            sync: payload.syncLevel,
            rdy: payload.deviceReady,
            devCnt: payload.devicesCount,
            devPres: payload.devicePresent,
            devName: payload.deviceName,
            tuner: payload.tunerType,
            ensV: payload.ensemble.valid,
            ens: payload.ensemble.label,
            svcLen: payload.services.length,
            curSid: payload.current.sid,
            curLbl: payload.current.label,
            curPlay: payload.current.playing,
            curAud: payload.current.audio ? `${payload.current.audio.coding || ''}|${payload.current.audio.sampleRate || 0}|${payload.current.audio.stereo ? 1 : 0}|${payload.current.audio.sbr ? 1 : 0}|${payload.current.audio.parametricStereo ? 1 : 0}` : '',
            dls: payload.current.dls,
            dlT: payload.current.dlPlusTitle,
            dlA: payload.current.dlPlusArtist,
            sl: payload.current.slideVersion,
            rf: adv.rfLevel !== undefined && adv.rfLevel !== null ? Math.round(Number(adv.rfLevel) * 10) : null,
            off: adv.freqOffsetHz !== undefined && adv.freqOffsetHz !== null ? Math.round(Number(adv.freqOffsetHz)) : null,
            gain: adv.gain !== undefined && adv.gain !== null ? Math.round(Number(adv.gain) * 10) : null,
            fib: `${ds.fibCntr || 0}/${ds.fibErrorCntr || 0}`,
            msc: `${ds.mscCrcOkCntr || 0}/${ds.mscCrcErrorCntr || 0}/${ds.rsUncorrectableCntr || 0}`,
            hLen: payload.telemetryHistory.length,
            hTs: lastHist ? lastHist.ts : 0,
            lLen: payload.logs.length,
            lLast: lastLog,
            cfg: payload.config,
            scan: payload.scan.scanning,
            scanIdx: payload.scan.index,
            scanCh: payload.scan.currentChannel,
            muxLen: payload.discoveredMuxes.length
        });
        if (force || digest !== lastBroadcastDigest) {
            lastBroadcastDigest = digest;
            emitter.emit('status', payload);
        }
    }

    function closeAllAudioStreams() {
        for (const res of Array.from(activeStreams)) {
            try { if (!res.writableEnded) res.end(); } catch (e) {}
        }
        activeStreams.clear();
        streamsByIp.clear();
    }

    async function pollBackendStatus() {
        try {
            const resp = await backendRequest('/api/status', 'GET', null, 1500);
            if (resp && resp.status === 200 && resp.data) {
                lastStatus = resp.data;
                lastStatusAt = Date.now();
                engineState = 'running';
                if (resp.data.deviceError) {
                    engineError = sanitizeLine(resp.data.deviceError, 180);
                } else if (resp.data.deviceReady) {
                    engineError = '';
                }
                if (Number(resp.data.syncLevel || 0) >= 1 || (resp.data.advanced && resp.data.advanced.rfLevel != null)) {
                    watchdogCount = 0;
                }
                const dabCfg = getDabCfg();
                if (resp.data.channel && VALID_CHANNEL_SET.has(resp.data.channel)) {
                    dabCfg.lastChannel = resp.data.channel;
                }
                if (resp.data.current && resp.data.current.sid && resp.data.current.sid !== '0x0') {
                    dabCfg.lastSid = String(resp.data.current.sid);
                    dabCfg.lastScids = Number(resp.data.current.scids) || 0;
                }
                if (!scanState.scanning) {
                    memorizeCurrentEnsemble(resp.data);
                    recordTelemetrySample(resp.data);
                }
                emitStatusIfChanged(false);
                return resp.data;
            }
        } catch (e) {
            const dabCfg = getDabCfg();
            if (dabCfg.source === 'remote') {
                if (Date.now() - lastStatusAt > 4000 && engineState === 'running') {
                    engineState = 'stopped';
                    engineError = `Remote AbracaDABra disconnected: ${e.message}`;
                    emitStatusIfChanged(true);
                }
            } else if (proc && Date.now() - lastStatusAt > 5000 && engineState === 'running') {
                engineState = 'starting';
                emitStatusIfChanged(false);
            }
        }
        return null;
    }

    async function stopEngine() {
        manualStopping = true;
        scanState.stopRequested = true;
        scanState.scanning = false;
        closeAllAudioStreams();

        const activeProc = proc;
        if (!activeProc) {
            engineState = 'stopped';
            lastStatus = null;
            manualStopping = false;
            emitStatusIfChanged(true);
            return;
        }

        await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                proc = null;
                lastStatus = null;
                engineState = 'stopped';
                manualStopping = false;
                emitStatusIfChanged(true);
                resolve();
            };

            const killTimer = setTimeout(() => {
                try { activeProc.kill('SIGKILL'); } catch (e) {}
                setTimeout(finish, 200);
            }, 2200);

            activeProc.once('exit', () => {
                clearTimeout(killTimer);
                setTimeout(finish, 120);
            });

            try {
                activeProc.kill('SIGTERM');
            } catch (e) {
                clearTimeout(killTimer);
                finish();
            }
        });
    }

    async function _doStartEngine() {
        const dabCfg = getDabCfg();

        if (dabCfg.source === 'remote') {
            if (proc) await stopEngine();
            manualStopping = false;
            engineError = '';
            detectedDeviceName = '';
            detectedTuner = '';
            engineState = 'starting';
            emitStatusIfChanged(true);

            const target = getBackendTarget();
            pushLog('Initializing RTL-SDR tuner (R820T)...');
            try {
                const testRes = await backendRequest('/api/status', 'GET', null, 3500);
                if (testRes && (testRes.status === 200 || testRes.data)) {
                    engineState = 'running';
                    engineError = '';
                    detectedDeviceName = dabCfg.remoteLabel || 'Auto RTL-SDR (Generic RTL2832U)';
                    detectedTuner = 'R820T';
                    lastStatusAt = Date.now();
                    if (testRes.data) {
                        lastStatus = testRes.data;
                        memorizeCurrentEnsemble(testRes.data);
                        recordTelemetrySample(testRes.data);
                    }
                    pushLog('RTL-SDR hardware ready — dynamic AGC active');
                    emitStatusIfChanged(true);
                    return true;
                } else {
                    throw new Error(`HTTP ${testRes ? testRes.status : 'timeout'}`);
                }
            } catch (err) {
                engineState = 'stopped';
                engineError = `RTL-SDR device initialization failed: ${err.message}`;
                pushLog(`RTL-SDR device check failed: ${err.message}`);
                emitStatusIfChanged(true);
                return false;
            }
        }

        refreshBinaryInfo();
        if (!binaryInfo.path) {
            engineState = 'no_binary';
            engineError = 'AbracaDABra --cli binary not found (place portable binary in ./bin/abracadabra/ or set binaryPath in DAB+ Admin config).';
            emitStatusIfChanged(true);
            return false;
        }

        await refreshUsbDevices();
        if (!hasTargetDevice()) {
            engineState = 'no_device';
            engineError = getDabCfg().deviceSerial && usbDevices.length > 0
                ? 'Selected RTL-SDR USB stick is not connected.'
                : 'No compatible RTL-SDR USB stick detected.';
            emitStatusIfChanged(true);
            return false;
        }

        if (proc) await stopEngine();
        await killOrphanAbraca();

        manualStopping = false;
        engineError = '';
        detectedDeviceName = '';
        detectedTuner = '';
        engineState = 'starting';
        emitStatusIfChanged(true);

        if (dabCfg.biasT) {
            const devIdx = await resolveLibrtlsdrIndex();
            await applyBiasT(devIdx, true);
        }

        const args = [
            '--cli',
            '--bind', BACKEND_HOST,
            '-p', String(BACKEND_PORT),
            '--commandline-only',
            '-d', 'rtlsdr'
        ];

        if (dabCfg.deviceSerial) {
            const match = usbDevices.find((d) => d.abracaId === dabCfg.deviceSerial || d.serial === dabCfg.deviceSerial);
            args.push('--serial', (match && match.abracaId) ? match.abracaId : dabCfg.deviceSerial);
        }

        if (dabCfg.agcMode === 'hardware') {
            args.push('--hardware-agc');
        } else if (dabCfg.agcMode === 'manual') {
            args.push('--gain', String(clampGainIndex(dabCfg.gainIndex)));
        }

        if (dabCfg.lastChannel && VALID_CHANNEL_SET.has(dabCfg.lastChannel)) {
            args.push('-c', dabCfg.lastChannel);
        }
        if (dabCfg.lastSid && VALID_SID_RE.test(dabCfg.lastSid)) {
            args.push('--sid', dabCfg.lastSid);
            if (dabCfg.lastScids) args.push('--scids', String(dabCfg.lastScids));
        }

        pushLog(`Starting AbracaDABra --cli on ${BACKEND_HOST}:${BACKEND_PORT} (${dabCfg.agcMode} AGC)`);
        if (logger) logger.info(`[DAB+] Starting AbracaDABra --cli (${BACKEND_HOST}:${BACKEND_PORT}, agc=${dabCfg.agcMode})`);

        const childEnv = { ...process.env };
        if (!platform.IS_WIN) {
            childEnv.QT_QPA_PLATFORM = 'offscreen';
            childEnv.LANG = 'C.UTF-8';
            childEnv.LC_ALL = 'C.UTF-8';
        }

        try {
            const child = spawn(binaryInfo.path, args, {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                env: childEnv
            });
            proc = child;
            lastAutoStartAttempt = Date.now();

            const onChunk = (buf) => {
                for (const l of buf.toString('utf8').split(/\r?\n/)) {
                    if (l.trim()) pushLog(l);
                }
            };
            if (child.stdout) child.stdout.on('data', onChunk);
            if (child.stderr) child.stderr.on('data', onChunk);

            child.on('error', (err) => {
                pushLog(`AbracaDABra process error: ${err.message}`);
                engineError = err.message;
                engineState = 'error';
                if (proc === child) proc = null;
                emitStatusIfChanged(true);
            });

            child.on('exit', (code, sig) => {
                if (proc !== child) return;
                proc = null;
                lastStatus = null;
                if (!manualStopping) {
                    engineState = hasTargetDevice() ? 'error' : 'no_device';
                    if (!engineError) engineError = `AbracaDABra exited (code=${code}, sig=${sig || 'none'})`;
                    pushLog(`AbracaDABra exited unexpectedly (code=${code}, sig=${sig || '-'})`);
                } else {
                    engineState = 'stopped';
                }
                emitStatusIfChanged(true);
            });

            // Wait up to 4.5s for AbracaDABra internal HTTP API to respond
            for (let i = 0; i < 18; i++) {
                await sleep(250);
                if (!proc || proc !== child) return false;
                try {
                    const st = await backendRequest('/api/status', 'GET', null, 1000);
                    if (st && st.status === 200 && st.data) {
                        lastStatus = st.data;
                        lastStatusAt = Date.now();
                        engineState = 'running';
                        emitStatusIfChanged(true);
                        return true;
                    }
                } catch (e) {}
            }
            return Boolean(proc);
        } catch (err) {
            engineState = 'error';
            engineError = err.message;
            pushLog(`Failed to spawn AbracaDABra: ${err.message}`);
            emitStatusIfChanged(true);
            return false;
        }
    }

    async function startEngine() {
        if (restartInFlight) return restartInFlight;
        if (startInFlight) return startInFlight;
        startInFlight = _doStartEngine().finally(() => { startInFlight = null; });
        return startInFlight;
    }

    async function restartEngine(applyBiasChange = false) {
        if (restartInFlight) return restartInFlight;
        restartInFlight = (async () => {
            try {
                await stopEngine();
                if (applyBiasChange) {
                    const devIdx = await resolveLibrtlsdrIndex();
                    await applyBiasT(devIdx, Boolean(getDabCfg().biasT));
                }
                if (getDabCfg().enabled) {
                    return await _doStartEngine();
                }
                return true;
            } finally {
                restartInFlight = null;
            }
        })();
        return restartInFlight;
    }

    function checkScanCooldown(socketIp, isAdmin = false) {
        const now = Date.now();
        const globalWait = (lastGlobalScanMs + GLOBAL_SCAN_COOLDOWN_MS) - now;
        if (globalWait > 0) {
            return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(globalWait / 1000)) };
        }
        if (!isAdmin && socketIp) {
            const ipWait = (lastScanByIp.get(socketIp) || 0) - now;
            if (ipWait > 0) {
                return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(ipWait / 1000)) };
            }
        }
        return { allowed: true, retryAfterSec: 0 };
    }

    function markScanTriggered(socketIp, isAdmin = false) {
        const now = Date.now();
        lastGlobalScanMs = now;
        if (!isAdmin && socketIp) {
            lastScanByIp.set(socketIp, now + VISITOR_SCAN_COOLDOWN_MS);
        }
    }

    async function tune({ channel, frequencyKHz }) {
        const ch = String(channel || '').trim().toUpperCase();
        const fKhz = parseInt(frequencyKHz, 10);
        if (ch && !VALID_CHANNEL_SET.has(ch)) {
            return { ok: false, status: 400, error: 'Invalid DAB+ block (expected 5A-13F or 16A-17D).' };
        }
        if (!ch && (!Number.isFinite(fKhz) || fKhz < 170000 || fKhz > 270000)) {
            return { ok: false, status: 400, error: 'Invalid channel or frequencyKHz (170000-270000).' };
        }

        const now = Date.now();
        if (now - lastTuneMs < 350) {
            return { ok: false, status: 429, error: 'Tuning too fast.' };
        }
        lastTuneMs = now;

        if (scanState.scanning) scanState.stopRequested = true;
        closeAllAudioStreams();

        const dabCfg = getDabCfg();
        if (ch) dabCfg.lastChannel = ch;
        dabCfg.lastSid = '';
        configStore.save();

        if (!proc && engineState !== 'running') {
            return {
                ok: false,
                status: 503,
                error: engineError || 'DAB+ engine is not running (enable and start it in DAB+ Admin config).'
            };
        }

        try {
            const payload = ch ? { channel: ch } : { frequencyKHz: fKhz };
            await backendRequest('/api/tune', 'POST', JSON.stringify(payload), 2500);
            setTimeout(() => { pollBackendStatus().catch(() => {}); }, 300).unref?.();
            return { ok: true, status: 200, channel: ch, frequencyKHz: fKhz || 0 };
        } catch (err) {
            return { ok: false, status: 502, error: 'AbracaDABra engine did not respond to tune request.' };
        }
    }

    async function selectService({ sid, scids }) {
        const sidStr = String(sid !== undefined ? sid : '').trim();
        const scidsNum = parseInt(scids !== undefined ? scids : '0', 10);
        if (!VALID_SID_RE.test(sidStr) || !Number.isFinite(scidsNum) || scidsNum < 0 || scidsNum > 15) {
            return { ok: false, status: 400, error: 'Invalid DAB+ service parameters (sid / scids).' };
        }
        if (engineState !== 'running') {
            return { ok: false, status: 503, error: engineError || 'DAB+ engine is not running.' };
        }

        const dabCfg = getDabCfg();
        dabCfg.lastSid = sidStr;
        dabCfg.lastScids = scidsNum;
        configStore.save();

        try {
            await backendRequest('/api/service', 'POST', JSON.stringify({ sid: sidStr, scids: scidsNum }), 2500);
            setTimeout(() => { pollBackendStatus().catch(() => {}); }, 250).unref?.();
            return { ok: true, status: 200, sid: sidStr, scids: scidsNum };
        } catch (err) {
            return { ok: false, status: 502, error: 'Failed to select DAB+ service on AbracaDABra engine.' };
        }
    }

    async function startBandScan(socketIp, isAdmin = false) {
        if (scanState.scanning) {
            return { ok: false, status: 409, error: 'DAB+ Band III scan is already in progress.' };
        }
        const cd = checkScanCooldown(socketIp, isAdmin);
        if (!cd.allowed) {
            return { ok: false, status: 429, retryAfterSec: cd.retryAfterSec, error: `DAB+ scan cooldown active. Retry in ${cd.retryAfterSec}s.` };
        }
        if (engineState !== 'running') {
            return { ok: false, status: 503, error: engineError || 'DAB+ engine is not running.' };
        }

        markScanTriggered(socketIp, isAdmin);
        const restoreChannel = getDabCfg().lastChannel || '11B';
        const blocks = BAND_III_EU_CHANNELS;
        scanState.scanning = true;
        scanState.stopRequested = false;
        scanState.currentChannel = blocks[0].block;
        scanState.index = 0;
        scanState.total = blocks.length;
        scanState.foundMuxes = 0;
        scanState.foundServices = 0;
        emitStatusIfChanged(true);

        (async () => {
            let bestChannel = '';
            let bestSnr = -999;

            for (let i = 0; i < blocks.length; i++) {
                if (scanState.stopRequested || engineState !== 'running') break;
                const blk = blocks[i];
                scanState.index = i + 1;
                scanState.currentChannel = blk.block;
                emitStatusIfChanged(false);

                try {
                    await backendRequest('/api/tune', 'POST', JSON.stringify({ channel: blk.block }), 2000);
                } catch (e) {
                    continue;
                }

                let detectedSync = false;
                let captured = false;
                for (let step = 0; step < 14; step++) {
                    if (scanState.stopRequested || engineState !== 'running') break;
                    await sleep(250);
                    try {
                        const st = await backendRequest('/api/status', 'GET', null, 1000);
                        if (!st || !st.data) continue;
                        lastStatus = st.data;
                        lastStatusAt = Date.now();
                        const s = st.data;
                        if (s.channel !== blk.block) continue;

                        if (s.syncLevel >= 1) detectedSync = true;
                        if (!detectedSync && step >= 6) break;

                        if (s.ensemble && s.ensemble.valid && Array.isArray(s.services) && s.services.length > 0) {
                            if (step < 8) {
                                await sleep(350);
                                const st2 = await backendRequest('/api/status', 'GET', null, 1000);
                                if (st2 && st2.data) {
                                    lastStatus = st2.data;
                                    memorizeCurrentEnsemble(st2.data);
                                    if (Number(st2.data.snr) > bestSnr) {
                                        bestSnr = Number(st2.data.snr);
                                        bestChannel = blk.block;
                                    }
                                }
                            } else {
                                memorizeCurrentEnsemble(s);
                                if (Number(s.snr) > bestSnr) {
                                    bestSnr = Number(s.snr);
                                    bestChannel = blk.block;
                                }
                            }
                            captured = true;
                            break;
                        }
                    } catch (e) {}
                }

                if (!captured && !detectedSync && scanCache[blk.block]) {
                    delete scanCache[blk.block];
                }

                const muxKeys = Object.keys(scanCache);
                scanState.foundMuxes = muxKeys.length;
                scanState.foundServices = muxKeys.reduce((acc, k) => acc + ((scanCache[k].services || []).length), 0);
            }

            lastScanAt = Date.now();
            scanState.scanning = false;
            scanState.stopRequested = false;
            scanState.currentChannel = '';

            const targetBack = bestChannel || restoreChannel;
            if (targetBack && engineState === 'running') {
                getDabCfg().lastChannel = targetBack;
                try {
                    await backendRequest('/api/tune', 'POST', JSON.stringify({ channel: targetBack }), 2000);
                } catch (e) {}
            }
            configStore.save();
            saveCache();
            emitStatusIfChanged(true);
        })().catch(() => {
            scanState.scanning = false;
            scanState.stopRequested = false;
            emitStatusIfChanged(true);
        });

        return { ok: true, status: 200, scan: { ...scanState } };
    }

    function stopBandScan() {
        scanState.stopRequested = true;
        return { ok: true, status: 200 };
    }

    function clearCache() {
        scanCache = {};
        lastScanAt = 0;
        saveCache();
        emitStatusIfChanged(true);
        return { ok: true, status: 200 };
    }

    async function updateAdminConfig(body) {
        const dabCfg = getDabCfg();
        let needRestart = false;
        let biasChanged = false;

        if (body.source !== undefined) {
            const s = String(body.source).trim().toLowerCase();
            const cleanSource = s === 'remote' ? 'remote' : 'local';
            if (dabCfg.source !== cleanSource) {
                dabCfg.source = cleanSource;
                needRestart = true;
            }
        }
        if (body.remoteHost !== undefined) {
            const h = String(body.remoteHost).trim();
            if (h && dabCfg.remoteHost !== h) {
                dabCfg.remoteHost = h;
                if (dabCfg.source === 'remote') needRestart = true;
            }
        }
        if (body.remotePort !== undefined) {
            const p = parseInt(body.remotePort, 10);
            if (Number.isFinite(p) && p > 0 && p < 65536 && dabCfg.remotePort !== p) {
                dabCfg.remotePort = p;
                if (dabCfg.source === 'remote') needRestart = true;
            }
        }
        if (body.remoteLabel !== undefined) {
            dabCfg.remoteLabel = sanitizeLine(body.remoteLabel, 64) || 'Remote AbracaDABra';
        }

        if (body.binaryPath !== undefined) {
            const cleanPath = sanitizeBinaryPath(body.binaryPath);
            if (cleanPath && !platform.isExecutableFile(cleanPath)) {
                return { ok: false, status: 400, error: 'Specified AbracaDABra binary path does not exist or is not executable.' };
            }
            if (dabCfg.binaryPath !== cleanPath) {
                dabCfg.binaryPath = cleanPath;
                refreshBinaryInfo();
                needRestart = true;
            }
        }

        if (body.agcMode !== undefined) {
            const mode = String(body.agcMode).trim().toLowerCase();
            if (!ALLOWED_AGC_MODES.has(mode)) {
                return { ok: false, status: 400, error: 'Invalid agcMode (expected software | hardware | manual).' };
            }
            if (dabCfg.agcMode !== mode) {
                dabCfg.agcMode = mode;
                needRestart = true;
            }
        }

        if (body.gainIndex !== undefined) {
            const g = clampGainIndex(body.gainIndex);
            if (dabCfg.gainIndex !== g) {
                dabCfg.gainIndex = g;
                if (dabCfg.agcMode === 'manual') needRestart = true;
            }
        }

        if (body.deviceSerial !== undefined) {
            const ser = sanitizeLine(body.deviceSerial, 128);
            if (dabCfg.deviceSerial !== ser) {
                dabCfg.deviceSerial = ser;
                needRestart = true;
            }
        }

        if (body.biasT !== undefined) {
            const bt = Boolean(body.biasT);
            if (dabCfg.biasT !== bt) {
                dabCfg.biasT = bt;
                biasChanged = true;
                needRestart = true;
            }
        }

        if (body.enabled !== undefined) {
            const en = Boolean(body.enabled);
            if (dabCfg.enabled !== en) {
                dabCfg.enabled = en;
                needRestart = true;
            }
        }

        configStore.save();
        refreshBinaryInfo();
        ensureUsbTimerMatchesEnabled();

        if (needRestart) {
            if (!dabCfg.enabled) {
                await stopEngine();
                engineError = '';
            } else {
                await restartEngine(biasChanged);
            }
        }

        emitStatusIfChanged(true);
        return {
            ok: true,
            status: 200,
            restarted: needRestart,
            statusPayload: buildStatusPayload()
        };
    }

    async function handleEngineAction(actionRaw) {
        const action = String(actionRaw || '').trim().toLowerCase();
        const dabCfg = getDabCfg();
        if (action === 'stop') {
            dabCfg.enabled = false;
            configStore.save();
            ensureUsbTimerMatchesEnabled();
            await stopEngine();
            engineError = '';
        } else if (action === 'start') {
            dabCfg.enabled = true;
            configStore.save();
            ensureUsbTimerMatchesEnabled();
            await startEngine();
        } else if (action === 'restart') {
            dabCfg.enabled = true;
            configStore.save();
            ensureUsbTimerMatchesEnabled();
            await restartEngine(Boolean(dabCfg.biasT));
        } else {
            return { ok: false, status: 400, error: 'Invalid action (expected start | stop | restart).' };
        }
        emitStatusIfChanged(true);
        return { ok: true, status: 200, statusPayload: buildStatusPayload() };
    }

    function proxyAudioStream(req, res, clientIp) {
        if (engineState !== 'running') {
            return { ok: false, status: 503, error: engineError || 'DAB+ engine is offline.' };
        }
        const ipCount = streamsByIp.get(clientIp) || 0;
        if (activeStreams.size >= MAX_DAB_STREAMS_TOTAL || ipCount >= MAX_DAB_STREAMS_PER_IP) {
            return { ok: false, status: 429, error: 'Too many active DAB+ audio streams.' };
        }

        req.setTimeout(0);
        res.setTimeout(0);
        activeStreams.add(res);
        streamsByIp.set(clientIp, ipCount + 1);

        let cleaned = false;
        const target = getBackendTarget();
        const streamUrl = `http://${target.host}:${target.port}/stream/audio?_=${Date.now()}`;
        const backendReq = http.get(streamUrl, (backendRes) => {
            if (res.writableEnded || res.destroyed) {
                backendRes.destroy();
                return;
            }
            const ctype = String(backendRes.headers['content-type'] || 'audio/mpeg').split(';')[0].trim();
            const safeAudioType = ctype.startsWith('audio/') ? ctype : 'audio/mpeg';
            res.writeHead(backendRes.statusCode || 200, {
                'Content-Type': safeAudioType,
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
                'X-Content-Type-Options': 'nosniff'
            });
            if (typeof res.flushHeaders === 'function') res.flushHeaders();
            backendRes.pipe(res);
        });

        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            activeStreams.delete(res);
            const c = streamsByIp.get(clientIp) || 1;
            if (c <= 1) streamsByIp.delete(clientIp);
            else streamsByIp.set(clientIp, c - 1);
            try { backendReq.destroy(); } catch (e) {}
        };

        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);
        backendReq.on('error', () => {
            cleanup();
            try {
                if (!res.headersSent && !res.writableEnded) {
                    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ ok: false, error: 'DAB+ audio backend unavailable.' }));
                }
            } catch (e) {}
        });

        return { ok: true };
    }

    function proxySlideshow(req, res) {
        if (engineState !== 'running') {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('DAB+ Offline');
            return;
        }
        const target = getBackendTarget();
        const slideUrl = `http://${target.host}:${target.port}/api/slideshow`;
        const backendReq = http.get(slideUrl, { timeout: 3000 }, (backendRes) => {
            if (backendRes.statusCode !== 200) {
                backendRes.resume();
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('No slideshow image');
                return;
            }
            const ctype = String(backendRes.headers['content-type'] || 'image/jpeg').split(';')[0].trim().toLowerCase();
            if (!ctype.startsWith('image/') || ctype === 'image/svg+xml') {
                backendRes.destroy();
                res.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Unsupported slideshow content type');
                return;
            }

            const chunks = [];
            let total = 0;
            let aborted = false;
            backendRes.on('data', (chunk) => {
                if (aborted) return;
                total += chunk.length;
                if (total > MAX_SLIDESHOW_BYTES) {
                    aborted = true;
                    backendRes.destroy();
                    if (!res.headersSent) {
                        res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
                        res.end('Slideshow image exceeds 2 MB limit');
                    }
                    return;
                }
                chunks.push(chunk);
            });
            backendRes.on('end', () => {
                if (aborted || res.headersSent) return;
                const buf = Buffer.concat(chunks, total);
                res.writeHead(200, {
                    'Content-Type': ctype,
                    'Content-Length': String(buf.length),
                    'Cache-Control': 'no-cache, max-age=10',
                    'X-Content-Type-Options': 'nosniff'
                });
                res.end(buf);
            });
        });

        backendReq.on('timeout', () => backendReq.destroy(new Error('Slideshow timeout')));
        backendReq.on('error', () => {
            try {
                if (!res.headersSent && !res.writableEnded) {
                    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('No slideshow image');
                }
            } catch (e) {}
        });
    }

    function ensureUsbTimerMatchesEnabled() {
        const dabCfg = getDabCfg();
        if (dabCfg.source === 'remote') {
            if (usbTimer) { clearInterval(usbTimer); usbTimer = null; }
            return;
        }
        const enabled = Boolean(dabCfg.enabled);
        if (!enabled) {
            if (usbTimer) { clearInterval(usbTimer); usbTimer = null; }
            return;
        }
        if (usbTimer || stopped) return;

        const intervalMs = platform.IS_WIN ? 6000 : 3500;
        usbTimer = setInterval(async () => {
            if (stopped || !getDabCfg().enabled) return;
            const hadDevice = usbDevices.length > 0;
            await refreshUsbDevices();
            const hasDev = hasTargetDevice();

            if (!hasDev) {
                if (proc) {
                    pushLog('RTL-SDR USB stick disconnected.');
                    await stopEngine();
                }
                engineState = binaryInfo.path ? 'no_device' : 'no_binary';
                engineError = binaryInfo.path
                    ? (getDabCfg().deviceSerial && usbDevices.length > 0
                        ? 'Selected RTL-SDR USB stick is not connected.'
                        : 'No compatible RTL-SDR USB stick detected.')
                    : 'AbracaDABra --cli binary not found.';
                emitStatusIfChanged(false);
                return;
            }

            if (!proc && !restartInFlight && !manualStopping) {
                const now = Date.now();
                const cooldown = hadDevice ? 12000 : 1500;
                if (now - lastAutoStartAttempt >= cooldown) {
                    lastAutoStartAttempt = now;
                    pushLog('RTL-SDR stick detected on USB — starting AbracaDABra --cli...');
                    startEngine().catch(() => {});
                }
            }
        }, intervalMs);
        if (usbTimer.unref) usbTimer.unref();
    }

    async function start() {
        stopped = false;
        loadCache();
        refreshBinaryInfo();
        await refreshUsbDevices();

        if (!pollTimer) {
            pollTimer = setInterval(() => {
                const cfg = getDabCfg();
                if (cfg.source === 'remote') {
                    if (engineState === 'running' || engineState === 'starting') {
                        pollBackendStatus().catch(() => {});
                    } else if (cfg.enabled && !manualStopping && !startInFlight) {
                        const now = Date.now();
                        if (now - lastAutoStartAttempt >= 6000) {
                            lastAutoStartAttempt = now;
                            startEngine().catch(() => {});
                        }
                    }
                } else if (proc && (engineState === 'running' || engineState === 'starting')) {
                    pollBackendStatus().catch(() => {});
                }
            }, 1000);
            if (pollTimer.unref) pollTimer.unref();
        }

        const dabCfg = getDabCfg();
        if (!dabCfg.enabled) {
            engineState = 'stopped';
            engineError = '';
            emitStatusIfChanged(true);
            return;
        }

        ensureUsbTimerMatchesEnabled();
        await startEngine();
    }

    async function stop() {
        stopped = true;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (usbTimer) { clearInterval(usbTimer); usbTimer = null; }
        await stopEngine();
    }

    async function getAdminDevicesInfo() {
        refreshBinaryInfo();
        const devices = await refreshUsbDevices();
        const biast = platform.resolveRtlBiastBinary(baseDir);
        const dabCfg = getDabCfg();
        return {
            platform: platform.PLATFORM,
            binary: { found: Boolean(binaryInfo.path), source: binaryInfo.source },
            rtlBiast: { found: Boolean(biast.path), source: biast.source },
            devices,
            current: {
                enabled: Boolean(dabCfg.enabled),
                source: dabCfg.source || 'local',
                remoteHost: dabCfg.remoteHost || '127.0.0.1',
                remotePort: parseInt(dabCfg.remotePort || '18088', 10),
                remoteLabel: dabCfg.remoteLabel || 'Remote AbracaDABra (DX Location)',
                binaryPath: dabCfg.binaryPath || '',
                deviceSerial: dabCfg.deviceSerial || '',
                agcMode: dabCfg.agcMode || 'software',
                gainIndex: clampGainIndex(dabCfg.gainIndex),
                biasT: Boolean(dabCfg.biasT)
            }
        };
    }

    async function refreshIfStale() {
        const dabCfg = getDabCfg();
        const isRunning = dabCfg.source === 'remote' ? engineState === 'running' : (proc && engineState === 'running');
        if (isRunning && Date.now() - lastStatusAt > 900) {
            await pollBackendStatus().catch(() => {});
        }
        return buildStatusPayload();
    }

    // Helper for test/simulation verification without exposing shell or external paths
    function _setBackendOnlineForTest(isOnline) {
        engineState = isOnline ? 'running' : 'stopped';
        if (isOnline) engineError = '';
    }

    loadCache();
    refreshBinaryInfo();

    return {
        on: (...args) => emitter.on(...args),
        off: (...args) => emitter.off(...args),
        start,
        stop,
        startEngine,
        stopEngine,
        restartEngine,
        pollBackendStatus,
        refreshIfStale,
        getStatus: buildStatusPayload,
        getAdminDevicesInfo,
        updateAdminConfig,
        handleEngineAction,
        tune,
        selectService,
        startBandScan,
        stopBandScan,
        clearCache,
        closeAllAudioStreams,
        proxyAudioStream,
        proxySlideshow,
        channels: DAB_CHANNELS,
        _setBackendOnlineForTest
    };
}

module.exports = {
    createDabController,
    DAB_CHANNELS,
    BAND_III_EU_CHANNELS,
    VALID_CHANNEL_SET,
    VALID_SID_RE
};
