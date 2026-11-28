'use strict';

/**
 * Atomic JSON configuration store located outside public/ (data/config.json).
 * Zero hardcoded personal data; never exposes passwords, hashes, API keys, or tokens publicly.
 */

const fs = require('fs');
const path = require('path');

const ALLOWED_OPUS_BITRATES = [128, 192, 256, 320, 384, 510];
const ALLOWED_BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400];
const ALLOWED_PUBLIC_QTH = ['hidden', 'rounded', 'exact'];

function createDefaultConfig() {
    return {
        schemaVersion: 1,
        setupCompleted: false,
        server: {
            port: 8090,
            bindHost: '0.0.0.0',
            lanOnly: false
        },
        station: {
            name: 'FM-DX NextGen',
            description: '',
            qthLat: null,
            qthLon: null,
            publicQth: 'rounded', // 'hidden' | 'rounded' (2 decimals ~1 km) | 'exact' (4 decimals)
            timezone: 'UTC',
            defaultLang: 'en'
        },
        tuner: {
            mode: 'serial', // 'serial' | 'xdrd' | 'none'
            serialPort: '',
            baudRate: 115200,
            xdrdHost: '127.0.0.1',
            xdrdPort: 7373,
            xdrdPassword: '',
            defaultFreq: 87.5,
            tuningLimit: true,
            tuningLowerLimit: 87.5,
            tuningUpperLimit: 108.0,
            defaultBw: '0',
            deemphasis: '500',
            levelOffset: '-7.5',
            tefVolume: 100,
            startupVolume: 0.85
        },
        antennas: {
            enabled: false,
            list: [
                { id: 0, enabled: true, name: 'ANT 1', azimuth: null, polarization: 'H' },
                { id: 1, enabled: false, name: 'ANT 2', azimuth: null, polarization: 'V' },
                { id: 2, enabled: false, name: 'ANT 3', azimuth: null, polarization: 'H' },
                { id: 3, enabled: false, name: 'ANT 4', azimuth: null, polarization: 'V' }
            ]
        },
        audio: {
            device: '',
            channels: 2,
            opusBitrate: 256,
            mp3Fallback: true,
            inputGainDb: 0,
            alsaControl: '',
            alsaPercent: null,
            alsaCaptureOn: true,
            alsaSourceControl: '',
            alsaSourceItem: ''
        },
        dab: {
            enabled: false,
            source: 'local',
            remoteHost: '127.0.0.1',
            remotePort: 18088,
            remoteLabel: 'Auto RTL-SDR (Generic RTL2832U)',
            binaryPath: '',
            deviceSerial: '',
            agcMode: 'software',
            gainIndex: 8,
            biasT: false,
            lastChannel: '11B',
            lastSid: '',
            lastScids: 0
        },
        security: {
            adminPassHash: '',
            tunePassHash: '',
            tuneLockEnabled: false,
            publicTuner: true,
            lockToAdmin: false,
            timeLimitEnabled: false,
            timeLimitMinutes: 15,
            timeLimitCooldownMinutes: 45,
            banlist: []
        },
        maps: {
            cartoApiKey: '',
            tileUrl: '',
            tileAttribution: '',
            txMapEnabled: true,
            serverMapEnabled: true,
            publishEnabled: false,
            hubUrl: '',
            publicUrl: '',
            nodeToken: ''
        },
        externalSources: {
            txApiEnabled: false,
            txApiUrl: '',
            logoApiEnabled: false,
            logoApiUrl: '',
            weatherEnabled: false,
            shazamEnabled: false
        },
        features: {
            dxLogbook: true,
            signalGuard: true,
            localNowPlaying: true
        }
    };
}

function clampPort(raw, fallback = 8090) {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 1024 || n > 65535) return fallback;
    return n;
}

function clampMinutes(raw, fallback = 15) {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 1 || n > 1440) return fallback;
    return n;
}

function clampInputGainDb(raw, fallback = 0) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.max(-12, Math.min(18, n));
    return Math.round(clamped * 2) / 2;
}

function clampTefVolume(raw, fallback = 100) {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, n));
}

function clampOpusBitrate(raw, fallback = 256) {
    let n = parseInt(raw, 10);
    if (!Number.isFinite(n)) return fallback;
    if (n >= 510) n = 510;
    if (ALLOWED_OPUS_BITRATES.includes(n)) return n;
    let best = fallback;
    let bestDist = Infinity;
    for (const allowed of ALLOWED_OPUS_BITRATES) {
        const d = Math.abs(allowed - n);
        if (d < bestDist) {
            bestDist = d;
            best = allowed;
        }
    }
    return best;
}

function normalizePublicQth(val) {
    const s = String(val || '').trim().toLowerCase();
    return ALLOWED_PUBLIC_QTH.includes(s) ? s : 'rounded';
}

function sanitizeText(val, maxLen = 120) {
    return String(val === undefined || val === null ? '' : val)
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .trim()
        .slice(0, maxLen);
}

function parseOptionalCoord(val, min, max) {
    if (val === '' || val === null || val === undefined) return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return Number(n.toFixed(6));
}

function mergeDeepSafe(target, source) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return target;
    for (const [k, v] of Object.entries(source)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
            mergeDeepSafe(target[k], v);
        } else if (k in target) {
            target[k] = v;
        }
    }
    return target;
}

function normalizeAntennas(rawAntennas) {
    const def = createDefaultConfig().antennas;
    if (!rawAntennas || typeof rawAntennas !== 'object') return def;
    const enabled = Boolean(rawAntennas.enabled);
    const srcList = Array.isArray(rawAntennas.list) ? rawAntennas.list : def.list;
    const list = [];
    for (let i = 0; i < 4; i++) {
        const item = srcList[i] || def.list[i];
        const rawAz = item && item.azimuth !== '' && item.azimuth !== null && item.azimuth !== undefined
            ? Number(item.azimuth)
            : null;
        const az = (rawAz !== null && Number.isFinite(rawAz) && rawAz >= 0 && rawAz <= 360) ? Math.round(rawAz) : null;
        const pol = (item && String(item.polarization || '').toUpperCase() === 'V') ? 'V' : 'H';
        list.push({
            id: i,
            enabled: i === 0 ? true : Boolean(item && item.enabled),
            name: sanitizeText((item && item.name) || `ANT ${i + 1}`, 32) || `ANT ${i + 1}`,
            azimuth: az,
            polarization: pol
        });
    }
    return { enabled, list };
}

function createConfigStore(baseDir, logger) {
    const dataDir = path.join(baseDir, 'data');
    const configPath = path.join(dataDir, 'config.json');

    fs.mkdirSync(dataDir, { recursive: true });

    let config = createDefaultConfig();

    function load() {
        const fresh = createDefaultConfig();
        try {
            if (fs.existsSync(configPath)) {
                const raw = fs.readFileSync(configPath, 'utf8');
                const parsed = JSON.parse(raw);
                mergeDeepSafe(fresh, parsed);
                fresh.server.port = clampPort(fresh.server.port, 8090);
                fresh.audio.opusBitrate = clampOpusBitrate(fresh.audio.opusBitrate, 256);
                fresh.audio.inputGainDb = clampInputGainDb(fresh.audio.inputGainDb, 0);
                fresh.audio.alsaPercent = (fresh.audio.alsaPercent === null || fresh.audio.alsaPercent === undefined || fresh.audio.alsaPercent === '')
                    ? null
                    : Math.max(0, Math.min(100, Math.round(Number(fresh.audio.alsaPercent) || 0)));
                fresh.audio.alsaCaptureOn = fresh.audio.alsaCaptureOn !== false;
                fresh.tuner.tefVolume = clampTefVolume(fresh.tuner.tefVolume, 100);
                fresh.antennas = normalizeAntennas(fresh.antennas);
                fresh.station.qthLat = parseOptionalCoord(fresh.station.qthLat, -90, 90);
                fresh.station.qthLon = parseOptionalCoord(fresh.station.qthLon, -180, 180);
                fresh.station.publicQth = normalizePublicQth(fresh.station.publicQth);
                fresh.station.defaultLang = fresh.station.defaultLang === 'ro' ? 'ro' : 'en';
                fresh.security.tuneLockEnabled = Boolean(fresh.security.tuneLockEnabled && fresh.security.tunePassHash);
                fresh.security.timeLimitEnabled = Boolean(fresh.security.timeLimitEnabled);
                fresh.security.timeLimitMinutes = clampMinutes(fresh.security.timeLimitMinutes, 15);
                fresh.security.timeLimitCooldownMinutes = clampMinutes(fresh.security.timeLimitCooldownMinutes, 45);
                if (!Array.isArray(fresh.security.banlist)) fresh.security.banlist = [];
                config = fresh;
                return config;
            }
        } catch (err) {
            if (logger) logger.error('Failed to read data/config.json, using defaults:', err.message);
        }
        config = fresh;
        return config;
    }

    function save() {
        fs.mkdirSync(dataDir, { recursive: true });
        const tmpPath = `${configPath}.${process.pid}.tmp`;
        const payload = JSON.stringify(config, null, 2) + '\n';
        fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmpPath, configPath);
        if (process.platform !== 'win32') {
            try { fs.chmodSync(configPath, 0o600); } catch (e) {}
        }
    }

    function getPublicQthCoords() {
        const mode = normalizePublicQth(config.station.publicQth);
        if (mode === 'hidden' || config.station.qthLat === null || config.station.qthLon === null) {
            return { qthLat: null, qthLon: null, publicQth: mode };
        }
        const decimals = mode === 'exact' ? 4 : 2;
        return {
            qthLat: Number(config.station.qthLat.toFixed(decimals)),
            qthLon: Number(config.station.qthLon.toFixed(decimals)),
            publicQth: mode
        };
    }

    function getPublicView() {
        const qth = getPublicQthCoords();
        return {
            setupCompleted: Boolean(config.setupCompleted),
            lanOnly: Boolean(config.server.lanOnly),
            station: {
                name: config.station.name,
                description: config.station.description,
                qthLat: qth.qthLat,
                qthLon: qth.qthLon,
                publicQth: qth.publicQth,
                timezone: config.station.timezone,
                defaultLang: config.station.defaultLang
            },
            tuner: {
                mode: config.tuner.mode,
                hasXdrdPassword: Boolean(config.tuner.xdrdPassword),
                tuningLimit: Boolean(config.tuner.tuningLimit),
                tuningLowerLimit: config.tuner.tuningLowerLimit,
                tuningUpperLimit: config.tuner.tuningUpperLimit,
                startupVolume: config.tuner.startupVolume
            },
            antennas: config.antennas,
            audio: {
                opusBitrate: config.audio.opusBitrate,
                mp3Fallback: Boolean(config.audio.mp3Fallback)
            },
            dab: {
                enabled: Boolean(config.dab.enabled)
            },
            maps: {
                hasCartoKey: Boolean(config.maps.cartoApiKey),
                hasNodeToken: Boolean(config.maps.nodeToken),
                txMapEnabled: Boolean(config.maps.txMapEnabled),
                serverMapEnabled: Boolean(config.maps.serverMapEnabled)
            },
            features: { ...config.features },
            security: {
                publicTuner: Boolean(config.security.publicTuner),
                lockToAdmin: Boolean(config.security.lockToAdmin),
                tuneLockEnabled: Boolean(config.security.tuneLockEnabled && config.security.tunePassHash),
                timeLimitEnabled: Boolean(config.security.timeLimitEnabled),
                timeLimitMinutes: config.security.timeLimitMinutes,
                timeLimitCooldownMinutes: config.security.timeLimitCooldownMinutes
            }
        };
    }

    function getAdminView() {
        return {
            schemaVersion: config.schemaVersion,
            setupCompleted: Boolean(config.setupCompleted),
            server: { ...config.server },
            station: { ...config.station },
            tuner: {
                mode: config.tuner.mode,
                serialPort: config.tuner.serialPort,
                baudRate: config.tuner.baudRate,
                xdrdHost: config.tuner.xdrdHost,
                xdrdPort: config.tuner.xdrdPort,
                hasXdrdPassword: Boolean(config.tuner.xdrdPassword),
                defaultFreq: config.tuner.defaultFreq,
                tuningLimit: Boolean(config.tuner.tuningLimit),
                tuningLowerLimit: config.tuner.tuningLowerLimit,
                tuningUpperLimit: config.tuner.tuningUpperLimit,
                defaultBw: config.tuner.defaultBw,
                deemphasis: config.tuner.deemphasis,
                levelOffset: config.tuner.levelOffset,
                tefVolume: clampTefVolume(config.tuner.tefVolume, 100),
                startupVolume: config.tuner.startupVolume
            },
            antennas: config.antennas,
            audio: { ...config.audio },
            dab: { ...config.dab },
            security: {
                hasAdminPass: Boolean(config.security.adminPassHash),
                hasTunePass: Boolean(config.security.tunePassHash),
                tuneLockEnabled: Boolean(config.security.tuneLockEnabled && config.security.tunePassHash),
                publicTuner: Boolean(config.security.publicTuner),
                lockToAdmin: Boolean(config.security.lockToAdmin),
                timeLimitEnabled: Boolean(config.security.timeLimitEnabled),
                timeLimitMinutes: config.security.timeLimitMinutes,
                timeLimitCooldownMinutes: config.security.timeLimitCooldownMinutes,
                banlist: Array.isArray(config.security.banlist) ? config.security.banlist : []
            },
            maps: {
                hasCartoKey: Boolean(config.maps.cartoApiKey),
                hasNodeToken: Boolean(config.maps.nodeToken),
                tileUrl: config.maps.tileUrl,
                tileAttribution: config.maps.tileAttribution,
                txMapEnabled: Boolean(config.maps.txMapEnabled),
                serverMapEnabled: Boolean(config.maps.serverMapEnabled),
                publishEnabled: Boolean(config.maps.publishEnabled),
                hubUrl: config.maps.hubUrl,
                publicUrl: config.maps.publicUrl
            },
            externalSources: { ...config.externalSources },
            features: { ...config.features }
        };
    }

    load();

    return {
        dataDir,
        configPath,
        get: () => config,
        load,
        save,
        getPublicView,
        getAdminView,
        normalizeAntennas,
        normalizePublicQth,
        clampPort,
        clampMinutes,
        clampOpusBitrate,
        clampInputGainDb,
        clampTefVolume,
        sanitizeText,
        parseOptionalCoord,
        ALLOWED_OPUS_BITRATES,
        ALLOWED_BAUD_RATES,
        ALLOWED_PUBLIC_QTH
    };
}

module.exports = {
    createConfigStore,
    createDefaultConfig,
    ALLOWED_OPUS_BITRATES,
    ALLOWED_BAUD_RATES,
    ALLOWED_PUBLIC_QTH,
    clampPort,
    clampMinutes,
    clampOpusBitrate,
    normalizePublicQth,
    sanitizeText,
    parseOptionalCoord
};
