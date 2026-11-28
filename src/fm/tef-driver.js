'use strict';

/**
 * Cross-platform FM Tuner Driver for TEF6686 (Direct USB Serial & Network TCP xdrd) + Offline Mode.
 * Step 2b-2: integrates local TX lookup, local logos, local RDS Now-Playing,
 * and hardware FM band spectrum scan (Sa/Sb/Sc50/Sf0/Sw56000/S -> U<khz>=<sig>,...) with per-antenna cache.
 */

const crypto = require('crypto');
const net = require('net');
const { EventEmitter } = require('events');
const { createRdsDecoder } = require('./rds-decoder');

let SerialPortClass = null;
try {
    ({ SerialPort: SerialPortClass } = require('serialport'));
} catch (e) {
    SerialPortClass = null;
}

const TEF_BW_STEPS_KHZ = [56, 64, 72, 84, 97, 114, 133, 151, 168, 184, 200, 217, 236];
const SPECTRUM_SCAN_TIMEOUT_MS = 12000;
const TUNE_CONFIRM_TIMEOUT_MS = 750;

const DSP_LAB_PROFILES = {
    0: {
        profile: 0,
        rfAgcIdx: 0,
        nbMode: 2,
        pacsAdjSens: 1000,
        pacsLowSens: 1000,
        pacsNominalBw: 236,
        pacsAttack: 300,
        pacsModBoost: 950,
        softMuteMode: 1,
        highCutMode: 0,
        highCutOptions: 1,
        lowCutFix: 0,
        stHiBlend: true,
        rdsFirstPi: false
    },
    1: {
        profile: 1,
        rfAgcIdx: 3,
        nbMode: 0,
        pacsAdjSens: 1350,
        pacsLowSens: 1350,
        pacsNominalBw: 151,
        pacsAttack: 150,
        pacsModBoost: 1280,
        softMuteMode: 0,
        highCutMode: 0,
        highCutOptions: 1,
        lowCutFix: 0,
        stHiBlend: true,
        rdsFirstPi: true
    },
    2: {
        profile: 2,
        rfAgcIdx: 3,
        nbMode: 0,
        pacsAdjSens: 1500,
        pacsLowSens: 1500,
        pacsNominalBw: 114,
        pacsAttack: 100,
        pacsModBoost: 1330,
        softMuteMode: 0,
        highCutMode: 3,
        highCutOptions: 3,
        lowCutFix: 0,
        stHiBlend: false,
        rdsFirstPi: true
    }
};

function mapRfAgcValueToIdx(val) {
    if (val >= 0 && val <= 3) return val;
    const dbuv = val > 100 ? Math.round(val / 10) : val;
    if (dbuv >= 91) return 0; // 92 dBuV
    if (dbuv >= 88) return 1; // 89 dBuV
    if (dbuv >= 86) return 2; // 87 dBuV
    return 3;                 // 84 dBuV
}

function computeBandwidthKhz(bwSetting, sig, usn, wam, hwBwReport) {
    if (hwBwReport && hwBwReport > 0) {
        return hwBwReport > 1000 ? Math.round(hwBwReport / 1000) : Math.round(hwBwReport);
    }
    const manualBw = parseInt(bwSetting, 10);
    if (!isNaN(manualBw) && manualBw > 0) {
        return manualBw > 1000 ? Math.round(manualBw / 1000) : manualBw;
    }
    const s = Number.isFinite(sig) ? sig : 50;
    const u = Number.isFinite(usn) ? usn : 0;
    const w = Number.isFinite(wam) ? wam : 0;
    const score = (s - 14) * 0.24 - u * 0.38 - w * 0.22;
    const idx = Math.max(0, Math.min(TEF_BW_STEPS_KHZ.length - 1, Math.round(score)));
    return TEF_BW_STEPS_KHZ[idx];
}

function parseOffsetPayload(cmdStr) {
    const oStr = String(cmdStr || '').replace(/^O/i, '').trim();
    if (!oStr) return '-7.5';
    if (!oStr.includes('.')) {
        const tenths = parseInt(oStr, 10);
        if (!isNaN(tenths)) {
            const clamped = Math.max(-480, Math.min(150, tenths));
            const dbVal = Number((clamped / 10).toFixed(1));
            return dbVal > 0 ? `+${dbVal}` : `${dbVal}`;
        }
    }
    const dbFloat = parseFloat(oStr);
    if (isNaN(dbFloat)) return '-7.5';
    const clampedDb = Number(Math.max(-48.0, Math.min(15.0, dbFloat)).toFixed(1));
    return clampedDb > 0 ? `+${clampedDb}` : `${clampedDb}`;
}

function offsetToSerialTenths(offsetStr) {
    const val = parseFloat(offsetStr);
    if (!Number.isFinite(val)) return -75;
    return Math.max(-480, Math.min(150, Math.round(val * 10)));
}

function deemphasisToSerialCode(val) {
    const s = String(val || '500').trim();
    if (s === '0' || s === '2') return '2';
    if (s === '750' || s === '1') return '1';
    return '0';
}

function formatFriendlySerialError(portPath, err) {
    const msg = String((err && err.message) || err || 'Unknown serial error');
    const lower = msg.toLowerCase();
    if (lower.includes('access is denied') || lower.includes('access denied') || lower.includes('ebusy') || lower.includes('eacces') || lower.includes('resource busy')) {
        return `Port ${portPath} is busy or access denied (close any other software using ${portPath}, e.g. XDR-GTK / FM-DX / Arduino IDE).`;
    }
    if (lower.includes('file not found') || lower.includes('cannot find') || lower.includes('enoent') || lower.includes('no such file')) {
        return `Port ${portPath} was not found (check USB connection or update COM port in data/config.json).`;
    }
    return `Cannot open serial port ${portPath}: ${msg}`;
}

function formatFriendlyTcpError(host, port, err) {
    const code = (err && err.code) || '';
    if (code === 'ECONNREFUSED') return `xdrd connection refused at ${host}:${port} (is xdrd running?).`;
    if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH') return `xdrd host ${host}:${port} unreachable (${code}).`;
    return `xdrd TCP error (${host}:${port}): ${(err && err.message) || String(err)}`;
}

function createTefDriver({ configStore, txLocal, logoLocal, nowPlayingLocal, spectrumStore, logger }) {
    const emitter = new EventEmitter();
    const rdsDecoder = createRdsDecoder();

    const cfgInit = configStore.get();
    const initFreq = Number.isFinite(Number(cfgInit.tuner.defaultFreq))
        ? Number(cfgInit.tuner.defaultFreq).toFixed(3)
        : '87.500';
    const initSpec = spectrumStore ? spectrumStore.getForAntenna(0) : { count: 0, timestamp: 0 };

    const state = {
        mode: cfgInit.tuner.mode || 'none',
        connected: false,
        status: 'offline',
        connectionTarget: '',
        connectionError: '',
        freq: initFreq,
        sig: 0,
        snr: 0,
        usn: 0,
        wam: 0,
        aci: null,
        hwTelemetry: false,
        hwTelemetryAt: 0,
        ifOffset: null,
        mod: null,
        fmDevKhz: null,
        fmDevPeakKhz: 0,
        st: false,
        stForced: false,
        bw: String(cfgInit.tuner.defaultBw || '0'),
        bwKhz: 0,
        bwReal: false,
        dspSoftmute: null,
        dspHighcut: null,
        dspStereoAtt: null,
        dspStereoBlend: null,
        dspStHiBlend: null,
        ant: 0,
        eq: 1,
        ims: 1,
        att: '0',
        deemphasis: String(cfgInit.tuner.deemphasis || '500'),
        offset: String(cfgInit.tuner.levelOffset || '-7.5'),
        rfAgc: '0.0',
        rfAgcIn: '0.0',
        rfAgcFeedback: '0.0',
        rfOverload: false,
        rds: false,
        rdsQuality: 0,
        rdsBlocks: { a: null, b: null, c: null, d: null },
        rdsErrSeq: 0,
        rdsLastErrCount: 0,
        pi: '',
        ps: '',
        lps: '',
        rt0: '',
        rt1: '',
        rtFlag: 0,
        psErrors: '',
        rt0Errors: '',
        rt1Errors: '',
        pty: 0,
        ptyName: 'None',
        tp: 0,
        ta: 0,
        ms: 0,
        ecc: null,
        af: [],
        afMethod: '',
        afFlags: {},
        ptyn: '',
        lic: null,
        pin: '',
        diDynamicPty: null,
        diArtifHead: null,
        diCompressed: null,
        diStereo: null,
        countryName: '',
        countryIso: '',
        eon: [],
        txInfo: null,
        logoUrl: '',
        nowPlaying: null,
        spectrumScanning: false,
        spectrumTimestamp: initSpec.timestamp || 0,
        spectrumCount: initSpec.count || 0,
        hwInfo: {
            detected: false,
            name: '',
            version: 0,
            fmsi: false,
            patch: '',
            minKhz: 65000,
            maxKhz: 108000,
            caps: 0,
            hasV205: false,
            hasFmsi: false,
            hasRawRds: false
        },
        dspLab: {
            synced: false,
            ...DSP_LAB_PROFILES[0]
        },
        updatedAt: Date.now()
    };

    let serialPort = null;
    let tcpSocket = null;
    let tcpAuthPending = false;
    let lineBuffer = '';
    let stopped = false;
    let reconnectTimer = null;
    let agcPollTimer = null;
    let watchdogTimer = null;
    let tuneRevertTimer = null;
    let startupTimers = [];
    let lastDataMs = 0;
    let wakeAttempts = 0;
    let lastLoggedError = '';
    let lastEmitMs = 0;
    let lastConfirmedFreq = '';
    let awaitingTuneFreq = null;
    let awaitingTuneSinceMs = 0;
    let lastTxLookupKey = '';
    let lastLogoLookupKey = '';
    let fmDevPeakHoldUntil = 0;

    // Hardware FM band spectrum scan state
    let isSpectrumScanning = false;
    let spectrumScanTimeout = null;
    let preScanFreqKhz = 87500;
    let preScanBw = '0';

    function getTuningBoundsKhz() {
        const t = configStore.get().tuner;
        let minKhz = 64000;
        let maxKhz = 108500;
        if (t && t.tuningLimit) {
            const minMhz = Number(t.tuningLowerLimit);
            const maxMhz = Number(t.tuningUpperLimit);
            minKhz = Number.isFinite(minMhz) ? Math.max(64000, Math.round(minMhz * 1000)) : 87500;
            maxKhz = Number.isFinite(maxMhz) ? Math.min(108500, Math.round(maxMhz * 1000)) : 108000;
        }
        if (state.hwInfo && state.hwInfo.detected) {
            const hwMin = Number(state.hwInfo.minKhz);
            const hwMax = Number(state.hwInfo.maxKhz);
            if (Number.isFinite(hwMin) && hwMin >= 64000 && hwMin <= 108000) {
                minKhz = Math.max(minKhz, hwMin);
            }
            if (Number.isFinite(hwMax) && hwMax >= 65000 && hwMax <= 108500) {
                maxKhz = Math.min(maxKhz, hwMax);
            }
        }
        if (minKhz <= maxKhz) return { minKhz, maxKhz };
        return { minKhz: 65000, maxKhz: 108000 };
    }

    function validateCommand(rawCmd) {
        if (typeof rawCmd !== 'string') return { ok: false, reason: 'Invalid command type.' };
        const trimmed = rawCmd.trim();
        if (!trimmed || trimmed.length > 32 || !/^[\x21-\x7e]{1,32}$/.test(trimmed)) {
            return { ok: false, reason: 'Malformed command characters.' };
        }

        if (trimmed === 'SCAN_SPECTRUM') {
            return { ok: true, kind: 'scan', cmd: 'SCAN_SPECTRUM' };
        }

        let m;
        if ((m = trimmed.match(/^T(\d{5,6})$/))) {
            const khz = parseInt(m[1], 10);
            const { minKhz, maxKhz } = getTuningBoundsKhz();
            if (khz < minKhz || khz > maxKhz) {
                return {
                    ok: false,
                    reason: `Frequency out of allowed range (${(minKhz / 1000).toFixed(1)}-${(maxKhz / 1000).toFixed(1)} MHz).`
                };
            }
            return { ok: true, kind: 'cmd', cmd: `T${khz}` };
        }

        if ((m = trimmed.match(/^W(\d{1,6})$/))) {
            const bw = parseInt(m[1], 10);
            if (bw === 0) {
                return { ok: true, kind: 'cmd', cmd: 'W0' };
            }
            if (bw >= 56 && bw <= 311) {
                return { ok: true, kind: 'cmd', cmd: `W${bw * 1000}` };
            }
            if (bw >= 56000 && bw <= 311000) {
                return { ok: true, kind: 'cmd', cmd: `W${bw}` };
            }
            return { ok: false, reason: 'Invalid bandwidth value.' };
        }

        if ((m = trimmed.match(/^O(-?\d{1,3})$/))) {
            const off = parseInt(m[1], 10);
            if (off >= -480 && off <= 150) return { ok: true, kind: 'cmd', cmd: `O${off}` };
            return { ok: false, reason: 'Level offset out of range (-480..+150).' };
        }

        if ((m = trimmed.match(/^V(\d{1,2})$/))) {
            const att = parseInt(m[1], 10);
            if (att < 0 || att > 48) {
                return { ok: false, reason: 'RF attenuator out of range (0..48).' };
            }
            if (att > 0 && state.hwInfo && state.hwInfo.detected && !state.hwInfo.hasV205) {
                return { ok: false, reason: 'FM Antenna ATT requires TEF6686A /V205 silicon (use RF AGC on V102).' };
            }
            return { ok: true, kind: 'cmd', cmd: `V${att}` };
        }

        if ((m = trimmed.match(/^Z([0-3])$/))) {
            const antIdx = parseInt(m[1], 10);
            const antCfg = configStore.get().antennas;
            if (antCfg && antCfg.enabled && Array.isArray(antCfg.list)) {
                const slot = antCfg.list[antIdx];
                if (!slot || slot.enabled === false) {
                    return { ok: false, reason: `Antenna ${antIdx + 1} is disabled in configuration.` };
                }
            }
            return { ok: true, kind: 'cmd', cmd: `Z${antIdx}` };
        }

        // Hardware Identity & DX Profile / RF AGC / Noise Blanker / DSP LAB commands
        if (trimmed === 'H' || trimmed === 'J' || trimmed === 'Jq') {
            return { ok: true, kind: 'cmd', cmd: trimmed };
        }
        if ((m = trimmed.match(/^A(\d{1,3})$/))) {
            const v = parseInt(m[1], 10);
            if ((v >= 0 && v <= 3) || (v >= 83 && v <= 92) || (v >= 830 && v <= 920)) {
                return { ok: true, kind: 'cmd', cmd: `A${v}` };
            }
            return { ok: false, reason: 'RF AGC value out of range (0..3 or 83..92 dBµV).' };
        }
        if (/^N[0-3]$/.test(trimmed)) {
            return { ok: true, kind: 'cmd', cmd: trimmed };
        }
        if (/^L[0-2]$/.test(trimmed)) {
            return { ok: true, kind: 'cmd', cmd: trimmed };
        }
        if ((m = trimmed.match(/^Jp(\d{3,4}),(\d{3,4}),(\d{2,3}),(\d{3})$/))) {
            const adj = parseInt(m[1], 10);
            const low = parseInt(m[2], 10);
            const nom = parseInt(m[3], 10);
            const atk = parseInt(m[4], 10);
            if (adj < 500 || adj > 1500 || low < 500 || low > 1500 || nom < 56 || nom > 311 || atk < 100 || atk > 400) {
                return { ok: false, reason: 'PACS Auto-BW parameter out of range.' };
            }
            return { ok: true, kind: 'cmd', cmd: `Jp${adj},${low},${nom},${atk}` };
        }
        if ((m = trimmed.match(/^Jm(\d{3,4})$/))) {
            const mod = parseInt(m[1], 10);
            if (mod >= 400 && mod <= 1330) return { ok: true, kind: 'cmd', cmd: `Jm${mod}` };
            return { ok: false, reason: 'PACS Mod Boost out of range (400..1330).' };
        }
        if (/^Js[0-2]$/.test(trimmed) || /^Jh[0-4]$/.test(trimmed) || /^Jb[01]$/.test(trimmed) || /^Jr[01]$/.test(trimmed)) {
            return { ok: true, kind: 'cmd', cmd: trimmed };
        }
        if (/^Jf[1-3]$/.test(trimmed)) {
            if (state.hwInfo && state.hwInfo.detected && !state.hwInfo.hasV205) {
                return { ok: false, reason: 'HighCut filter type (IIR/FIR) requires TEF6686A /V205 silicon.' };
            }
            return { ok: true, kind: 'cmd', cmd: trimmed };
        }
        if ((m = trimmed.match(/^Jl(\d{1,3})$/))) {
            const hz = parseInt(m[1], 10);
            if (hz !== 0 && (hz < 20 || hz > 300)) {
                return { ok: false, reason: 'LowCut Fix out of range (0 or 20..300 Hz).' };
            }
            if (hz > 0 && state.hwInfo && state.hwInfo.detected && !state.hwInfo.hasV205) {
                return { ok: false, reason: 'LowCut Fix requires TEF6686A /V205 silicon.' };
            }
            return { ok: true, kind: 'cmd', cmd: `Jl${hz}` };
        }

        if (/^(?:D[0-2]|G[01]{2}|[EIB][01]|F(?:-1|0))$/.test(trimmed)) {
            return { ok: true, kind: 'cmd', cmd: trimmed };
        }

        return { ok: false, reason: 'Unsupported tuner command.' };
    }

    function syncSpectrumMetaForAnt(antIdx) {
        if (!spectrumStore) {
            state.spectrumTimestamp = 0;
            state.spectrumCount = 0;
            return { ant: antIdx, spectrum: [], timestamp: 0, count: 0 };
        }
        const rec = spectrumStore.getForAntenna(antIdx);
        state.spectrumTimestamp = rec.timestamp || 0;
        state.spectrumCount = rec.count || 0;
        return rec;
    }

    function clearScanState(emitStatus = false, extra = {}) {
        if (spectrumScanTimeout) {
            clearTimeout(spectrumScanTimeout);
            spectrumScanTimeout = null;
        }
        const wasScanning = isSpectrumScanning;
        isSpectrumScanning = false;
        state.spectrumScanning = false;
        if (emitStatus && wasScanning) {
            emitter.emit('spectrum_status', {
                scanning: false,
                ant: state.ant,
                ...extra
            });
        }
    }

    function refreshLocalEnrichments(force = false) {
        if (txLocal) {
            const txKey = `${state.freq}|${state.pi}|${state.ps}`;
            if (force || txKey !== lastTxLookupKey) {
                lastTxLookupKey = txKey;
                state.txInfo = txLocal.lookup(state.freq, state.pi, state.ps);
            }
        }
        if (logoLocal) {
            const txStation = state.txInfo ? state.txInfo.station : '';
            const ituCode = (state.txInfo && state.txInfo.itu) || state.countryIso || '';
            const logoKey = `${state.pi}|${txStation}|${state.ps}|${ituCode}`;
            if (force || logoKey !== lastLogoLookupKey) {
                lastLogoLookupKey = logoKey;
                const hit = logoLocal.lookupLogo({ pi: state.pi, tx: txStation, ps: state.ps, itu: ituCode });
                state.logoUrl = hit && hit.found ? hit.url : '';
            }
        }
    }

    function resetStationMetadata() {
        rdsDecoder.reset(state);
        state.txInfo = null;
        state.logoUrl = '';
        state.nowPlaying = null;
        state.fmDevPeakKhz = 0;
        fmDevPeakHoldUntil = 0;
        lastTxLookupKey = '';
        lastLogoLookupKey = '';
        if (nowPlayingLocal) nowPlayingLocal.reset();
    }

    function getSnapshot() {
        return {
            ...state,
            rdsBlocks: state.rdsBlocks ? { ...state.rdsBlocks } : { a: null, b: null, c: null, d: null },
            af: Array.isArray(state.af) ? [...state.af] : [],
            afFlags: { ...state.afFlags },
            eon: Array.isArray(state.eon) ? state.eon.map((e) => ({ ...e })) : [],
            txInfo: state.txInfo ? { ...state.txInfo } : null,
            nowPlaying: state.nowPlaying ? { ...state.nowPlaying } : null,
            hwInfo: state.hwInfo ? { ...state.hwInfo } : null,
            dspLab: state.dspLab ? { ...state.dspLab } : null
        };
    }

    function emitState(force = false) {
        const now = Date.now();
        state.updatedAt = now;
        if (!force && now - lastEmitMs < 75) return;
        lastEmitMs = now;
        emitter.emit('state', getSnapshot());
    }

    function setNowPlaying(npVal) {
        state.nowPlaying = npVal || null;
        emitter.emit('now_playing', state.nowPlaying);
        emitState(true);
    }

    function setConnectionStatus(status, errorMsg = '') {
        state.status = status;
        state.connected = status === 'connected';
        state.connectionError = errorMsg;
        if (errorMsg && errorMsg !== lastLoggedError) {
            lastLoggedError = errorMsg;
            if (logger) logger.warn(`[FM Tuner] ${errorMsg}`);
        } else if (!errorMsg) {
            lastLoggedError = '';
        }
        emitter.emit('status', {
            mode: state.mode,
            status: state.status,
            connected: state.connected,
            connectionTarget: state.connectionTarget,
            connectionError: state.connectionError
        });
        emitState(true);
    }

    function writeRaw(line, bypassScanLock = false) {
        if (isSpectrumScanning && !bypassScanLock) return false;
        const formatted = line.endsWith('\n') ? line : `${line}\n`;
        if (serialPort && serialPort.isOpen) {
            try {
                serialPort.write(formatted);
                return true;
            } catch (e) {
                return false;
            }
        }
        if (tcpSocket && !tcpSocket.destroyed && state.connected) {
            try {
                tcpSocket.write(formatted);
                return true;
            } catch (e) {
                return false;
            }
        }
        return false;
    }

    function clearStartupTimers() {
        for (const t of startupTimers) clearTimeout(t);
        startupTimers = [];
    }

    function sendStartupSequence() {
        clearStartupTimers();
        const cfg = configStore.get();
        const activeMhz = parseFloat(state.freq);
        const defMhz = Number(cfg.tuner.defaultFreq) || 87.5;
        const targetMhz = (Number.isFinite(activeMhz) && activeMhz >= 64.0 && activeMhz <= 108.5) ? activeMhz : defMhz;
        const targetKhz = Math.round(targetMhz * 1000);

        writeRaw('x', true);
        const t1 = setTimeout(() => {
            if (!state.connected) return;
            writeRaw('Q0', true);
            writeRaw('M0', true);
            writeRaw('B0', true);
            writeRaw(`W${cfg.tuner.defaultBw || '0'}`, true);
            writeRaw(`D${deemphasisToSerialCode(cfg.tuner.deemphasis)}`, true);
            writeRaw('G11', true);
            writeRaw(`O${offsetToSerialTenths(cfg.tuner.levelOffset)}`, true);
            const tefVol = Math.max(0, Math.min(100, parseInt(cfg.tuner.tefVolume !== undefined ? cfg.tuner.tefVolume : 100, 10)));
            writeRaw(`Y${Number.isFinite(tefVol) ? tefVol : 100}`, true);
            writeRaw(`T${targetKhz}`, true);
            writeRaw('H', true);
            writeRaw('J', true);
            writeRaw('U', true);
            writeRaw('K', true);
        }, 1000);
        startupTimers.push(t1);
    }

    function triggerSpectrumScan() {
        if (isSpectrumScanning) {
            return { ok: false, status: 409, error: 'Spectrum scan already in progress.' };
        }
        if (!state.connected) {
            return {
                ok: false,
                status: 503,
                error: state.connectionError || 'Tuner is offline (not connected).'
            };
        }

        const { minKhz, maxKhz } = getTuningBoundsKhz();
        const curMhz = parseFloat(state.freq);
        preScanFreqKhz = Math.round((Number.isFinite(curMhz) && curMhz >= 64.0 && curMhz <= 108.5 ? curMhz : (minKhz / 1000)) * 1000);
        preScanBw = String(state.bw !== undefined ? state.bw : '0');

        isSpectrumScanning = true;
        state.spectrumScanning = true;

        if (logger) {
            logger.info(`[FM Tuner] Starting TEF6686 FM band scan (${(minKhz / 1000).toFixed(1)}-${(maxKhz / 1000).toFixed(1)} MHz, step 50 kHz, BW 56 kHz, ANT ${state.ant + 1})...`);
        }

        emitter.emit('spectrum_status', {
            scanning: true,
            ant: state.ant,
            startKhz: minKhz,
            endKhz: maxKhz,
            stepKhz: 50,
            bwHz: 56000
        });
        emitState(true);

        const okAll =
            writeRaw(`Sa${minKhz}`, true) &&
            writeRaw(`Sb${maxKhz}`, true) &&
            writeRaw('Sc50', true) &&
            writeRaw('Sf0', true) &&
            writeRaw('Sw56000', true) &&
            writeRaw('S', true);

        if (!okAll) {
            clearScanState(true, { error: 'Failed to write scan sequence to tuner transport.' });
            emitState(true);
            return { ok: false, status: 503, error: 'Failed to write scan sequence to tuner transport.' };
        }

        spectrumScanTimeout = setTimeout(() => {
            if (!isSpectrumScanning) return;
            if (logger) logger.warn('[FM Tuner] Spectrum scan safety timeout reached; restoring frequency.');
            clearScanState(true, {
                timedOut: true,
                error: 'Spectrum scan timed out (no U...=... response from tuner); restored previous frequency.'
            });
            writeRaw(`T${preScanFreqKhz}`, true);
            writeRaw(`W${preScanBw}`, true);
            emitState(true);
        }, SPECTRUM_SCAN_TIMEOUT_MS);
        if (spectrumScanTimeout.unref) spectrumScanTimeout.unref();

        return {
            ok: true,
            status: 200,
            scanning: true,
            ant: state.ant,
            startKhz: minKhz,
            endKhz: maxKhz,
            stepKhz: 50,
            bwHz: 56000
        };
    }

    function parseLine(rawLine) {
        const line = String(rawLine || '').trim();
        if (!line) return;

        if (tcpAuthPending) {
            const pwd = configStore.get().tuner.xdrdPassword || '';
            if (/^[0-9a-fA-F]{8,64}$/.test(line) && pwd) {
                const hash = crypto.createHash('sha1').update(line + pwd, 'utf8').digest('hex');
                tcpAuthPending = false;
                if (tcpSocket && !tcpSocket.destroyed) tcpSocket.write(`${hash}\n`);
                return;
            }
            if (line === 'a1') {
                tcpAuthPending = false;
                setConnectionStatus('connected', '');
                sendStartupSequence();
                return;
            }
            if (line === 'a0') {
                tcpAuthPending = false;
                setConnectionStatus('error', 'xdrd rejected authentication password.');
                if (tcpSocket) tcpSocket.destroy();
                return;
            }
            tcpAuthPending = false;
            if (!state.connected) {
                setConnectionStatus('connected', '');
                sendStartupSequence();
            }
        }

        if (line.startsWith('T')) {
            const khzStr = line.substring(1).split(',')[0];
            const parsedKhz = parseFloat(khzStr);
            if (!isNaN(parsedKhz) && parsedKhz >= 64000 && parsedKhz <= 108500) {
                const newFreq = (parsedKhz / 1000).toFixed(3);
                if (tuneRevertTimer) {
                    clearTimeout(tuneRevertTimer);
                    tuneRevertTimer = null;
                }
                if (awaitingTuneFreq && newFreq === awaitingTuneFreq) awaitingTuneFreq = null;
                if (newFreq !== lastConfirmedFreq || newFreq !== state.freq) {
                    resetStationMetadata();
                    state.freq = newFreq;
                    lastConfirmedFreq = newFreq;
                    refreshLocalEnrichments(true);
                    emitState(true);
                    return;
                }
            }
        } else if (line.startsWith('H')) {
            // Hardware Identity: H<name>,<version>,<fmsi>,<patch>,<minKhz>,<maxKhz>,<caps>
            const hParts = line.substring(1).trim().split(',');
            if (hParts.length >= 6) {
                const hwName = String(hParts[0] || '').trim().slice(0, 32);
                const hwVer = parseInt(hParts[1], 10) || 0;
                const hwFmsi = parseInt(hParts[2], 10) === 1;
                const hwPatch = String(hParts[3] || '').trim().slice(0, 16);
                const hwMin = parseInt(hParts[4], 10) || 65000;
                const hwMax = parseInt(hParts[5], 10) || 108000;
                const hwCaps = parseInt(hParts[6], 10) || 0;
                const hasV205 = (hwCaps & 1) !== 0 || hwVer >= 200;
                const hasFmsi = (hwCaps & 2) !== 0 || hwFmsi;
                const hasRawRds = (hwCaps & 4) !== 0;
                const firstDetect = !state.hwInfo.detected;
                state.hwInfo = {
                    detected: Boolean(hwName),
                    name: hwName,
                    version: hwVer,
                    fmsi: hasFmsi,
                    patch: hwPatch,
                    minKhz: hwMin >= 64000 && hwMin <= 108000 ? hwMin : 65000,
                    maxKhz: hwMax >= 65000 && hwMax <= 108500 ? hwMax : 108000,
                    caps: hwCaps,
                    hasV205,
                    hasFmsi,
                    hasRawRds
                };
                if (firstDetect && logger && hwName) {
                    logger.info(`[FM Tuner] Hardware detected: ${hwName} (v${hwVer}${hwPatch ? ' ' + hwPatch : ''}, ${(state.hwInfo.minKhz / 1000).toFixed(1)}-${(state.hwInfo.maxKhz / 1000).toFixed(1)} MHz${hasV205 ? ', V205' : ', V102'}${hasRawRds ? ', 18-char RDS' : ''})`);
                }
                emitState(true);
                return;
            }
        } else if (line.startsWith('J')) {
            // DSP LAB full state (14 CSV ints):
            // J<profile>,<rfAgcIdx>,<nbMode>,<adjSens>,<lowSens>,<nomBwKhz>,<attack>,<modBoost>,<softMuteMode>,<highCutMode>,<highCutOptions>,<lowCutFix>,<stHiBlend>,<rdsFirstPi>
            const jParts = line.substring(1).trim().split(',');
            if (jParts.length >= 14) {
                const nums = jParts.map((s) => parseInt(s, 10));
                if (nums.slice(0, 14).every((n) => Number.isFinite(n))) {
                    state.dspLab = {
                        synced: true,
                        profile: Math.max(0, Math.min(3, nums[0])),
                        rfAgcIdx: Math.max(0, Math.min(3, nums[1])),
                        nbMode: Math.max(0, Math.min(3, nums[2])),
                        pacsAdjSens: Math.max(500, Math.min(1500, nums[3])),
                        pacsLowSens: Math.max(500, Math.min(1500, nums[4])),
                        pacsNominalBw: Math.max(56, Math.min(311, nums[5])),
                        pacsAttack: Math.max(100, Math.min(400, nums[6])),
                        pacsModBoost: Math.max(400, Math.min(1330, nums[7])),
                        softMuteMode: Math.max(0, Math.min(2, nums[8])),
                        highCutMode: Math.max(0, Math.min(4, nums[9])),
                        highCutOptions: Math.max(1, Math.min(3, nums[10])),
                        lowCutFix: nums[11] === 0 ? 0 : Math.max(20, Math.min(300, nums[11])),
                        stHiBlend: nums[12] !== 0,
                        rdsFirstPi: nums[13] !== 0
                    };
                    emitState(true);
                    return;
                }
            }
        } else if (line.startsWith('L')) {
            const prof = parseInt(line.substring(1).trim(), 10);
            if (prof >= 0 && prof <= 2 && DSP_LAB_PROFILES[prof]) {
                state.dspLab = { ...state.dspLab, ...DSP_LAB_PROFILES[prof], synced: true };
                emitState(true);
                return;
            }
        } else if (line.startsWith('A')) {
            const aVal = parseInt(line.substring(1).trim(), 10);
            if (Number.isFinite(aVal)) {
                state.dspLab.rfAgcIdx = mapRfAgcValueToIdx(aVal);
                state.dspLab.synced = true;
                emitState(true);
                return;
            }
        } else if (line.startsWith('N')) {
            const nVal = parseInt(line.substring(1).trim(), 10);
            if (nVal >= 0 && nVal <= 3) {
                state.dspLab.nbMode = nVal;
                state.dspLab.synced = true;
                emitState(true);
                return;
            }
        } else if (line.startsWith('Ss') || line.startsWith('Sm') || line.startsWith('SS') || line.startsWith('SM')) {
            const prefix = line.slice(0, 2);
            state.stForced = (prefix === 'SS' || prefix === 'SM');
            state.st = (prefix === 'Ss');
            const parts = line.substring(2).split(',');
            const sigVal = parseFloat(parts[0]);
            const p1 = parseFloat(parts[1]);
            const p2 = parseFloat(parts[2]);
            const p3 = parseFloat(parts[3]);
            const p4 = parseFloat(parts[4]);
            const p5 = parseFloat(parts[5]);

            const nowMs = Date.now();
            const hasFreshK = Boolean(state.hwTelemetry && (nowMs - state.hwTelemetryAt) < 2500);
            if (state.hwTelemetry && !hasFreshK) {
                state.hwTelemetry = false;
            }

            if (Number.isFinite(p2) && p2 >= 0 && p2 <= 100) {
                state.aci = p2;
            } else if (Number.isFinite(p2) && p2 < 0) {
                state.aci = null;
            }

            const s4IsRealBw = (parts.length === 4 && Number.isFinite(p3) && p3 >= 56 && p3 <= 311);
            if (s4IsRealBw) {
                state.bwKhz = Math.round(p3);
                state.bwReal = true;
            }

            if (!hasFreshK) {
                if (parts.length >= 5) {
                    state.usn = Math.max(0, Math.min(100, Number.isFinite(p1) ? p1 : 0));
                    state.wam = Math.max(0, Math.min(100, Number.isFinite(p2) ? p2 : 0));
                    if (Number.isFinite(p3) && p3 >= -120 && p3 <= 120) state.ifOffset = Number(p3.toFixed(1));
                    if (Number.isFinite(p4) && p4 >= 56 && p4 <= 311) {
                        state.bwKhz = Math.round(p4);
                        state.bwReal = true;
                    } else {
                        state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, p4 || 0);
                        state.bwReal = false;
                    }
                    if (Number.isFinite(p5) && p5 > 0) {
                        state.mod = Number(Math.min(200, p5).toFixed(1));
                        state.fmDevKhz = Number((state.mod * 0.75).toFixed(1));
                    }
                } else {
                    state.usn = Math.max(0, Math.min(100, Number.isFinite(p1) ? p1 : 0));
                    state.wam = Math.max(0, Math.min(100, (Number.isFinite(p2) && p2 >= 0) ? p2 : 0));
                    if (!s4IsRealBw) {
                        state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, 0);
                        state.bwReal = false;
                    }
                }
            }

            if (!isNaN(sigVal)) {
                state.sig = Number(sigVal.toFixed(2));
                const snrEst = Math.max(3.0, Math.min(48.0, (sigVal - 10) * 0.62 - (state.usn * 0.15)));
                state.snr = Number(snrEst.toFixed(1));
            }
            if (state.dspStereoAtt !== null && (state.stForced || !state.st)) {
                state.dspStereoBlend = 0;
            }
            rdsDecoder.decayQuality(state, sigVal);
        } else if (line.startsWith('K')) {
            // Extended TEF6686 Hardware Telemetry:
            // K<usn_01>,<wam_01>,<offset_01khz>,<bw_khz>,<mod_01>,<softmute_01>,<highcut_01>,<stereo_01>,<sthiblend_01>
            const kParts = line.substring(1).trim().split(',');
            if (kParts.length >= 5) {
                const usnRaw = parseInt(kParts[0], 10);
                const wamRaw = parseInt(kParts[1], 10);
                const offRaw = parseInt(kParts[2], 10);
                const bwRaw = parseInt(kParts[3], 10);
                const modRaw = parseInt(kParts[4], 10);
                const nowMs = Date.now();

                if (Number.isFinite(usnRaw)) {
                    state.usn = Number((Math.max(0, Math.min(1000, usnRaw)) / 10).toFixed(1));
                }
                if (Number.isFinite(wamRaw)) {
                    state.wam = Number((Math.max(0, Math.min(1000, wamRaw)) / 10).toFixed(1));
                }
                if (Number.isFinite(offRaw)) {
                    state.ifOffset = Number((Math.max(-1200, Math.min(1200, offRaw)) / 10).toFixed(1));
                }
                if (Number.isFinite(bwRaw) && bwRaw >= 56 && bwRaw <= 311) {
                    state.bwKhz = bwRaw;
                    state.bwReal = true;
                }
                if (Number.isFinite(modRaw)) {
                    const modPct = Math.max(0, Math.min(2000, modRaw)) / 10;
                    const devKhz = Number((modPct * 0.75).toFixed(1));
                    state.mod = Number(modPct.toFixed(1));
                    state.fmDevKhz = devKhz;
                    if (devKhz >= state.fmDevPeakKhz) {
                        state.fmDevPeakKhz = devKhz;
                        fmDevPeakHoldUntil = nowMs + 1500;
                    } else if (nowMs > fmDevPeakHoldUntil) {
                        state.fmDevPeakKhz = Number(Math.max(devKhz, state.fmDevPeakKhz - 1.8).toFixed(1));
                    }
                }
                if (kParts.length >= 9) {
                    const smRaw = parseInt(kParts[5], 10);
                    const hcRaw = parseInt(kParts[6], 10);
                    const stRaw = parseInt(kParts[7], 10);
                    const shbRaw = parseInt(kParts[8], 10);
                    if (Number.isFinite(smRaw)) state.dspSoftmute = Number((Math.max(0, Math.min(1000, smRaw)) / 10).toFixed(1));
                    if (Number.isFinite(hcRaw)) state.dspHighcut = Number((Math.max(0, Math.min(1000, hcRaw)) / 10).toFixed(1));
                    if (Number.isFinite(stRaw)) {
                        const stAtt = Number((Math.max(0, Math.min(1000, stRaw)) / 10).toFixed(1));
                        state.dspStereoAtt = stAtt;
                        state.dspStereoBlend = (state.stForced || !state.st)
                            ? 0
                            : Number(Math.max(0, Math.min(100, 100 - stAtt)).toFixed(1));
                    }
                    if (Number.isFinite(shbRaw)) state.dspStHiBlend = Number((Math.max(0, Math.min(1000, shbRaw)) / 10).toFixed(1));
                }

                state.hwTelemetry = true;
                state.hwTelemetryAt = nowMs;
                if (Number.isFinite(state.sig)) {
                    const snrEst = Math.max(3.0, Math.min(48.0, (state.sig - 10) * 0.62 - (state.usn * 0.15)));
                    state.snr = Number(snrEst.toFixed(1));
                }
            }
        } else if (line.startsWith('P')) {
            if (isSpectrumScanning) return;
            if (awaitingTuneFreq && (Date.now() - awaitingTuneSinceMs) < 350) return;
            rdsDecoder.ingestPiLine(line.slice(1), state);
            refreshLocalEnrichments(false);
        } else if (line.startsWith('R')) {
            if (isSpectrumScanning) return;
            if (awaitingTuneFreq && (Date.now() - awaitingTuneSinceMs) < 350) return;
            const rPayload = line.slice(1);
            if (rPayload.length >= 18 && !state.hwInfo.hasRawRds) {
                state.hwInfo.hasRawRds = true;
            }
            rdsDecoder.ingestRdsFrame(rPayload, state);
            refreshLocalEnrichments(false);
            if (nowPlayingLocal) nowPlayingLocal.onRdsUpdate(state);
        } else if (line.startsWith('W')) {
            const wNum = parseInt(line.substring(1).trim(), 10);
            if (!isNaN(wNum)) {
                if (wNum === 0) state.bw = '0';
                else if (wNum >= 56 && wNum <= 311) state.bw = String(wNum * 1000);
                else if (wNum >= 56000 && wNum <= 311000) state.bw = String(wNum);
                state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, 0);
            }
        } else if (line.startsWith('F')) {
            const fArg = line.substring(1).trim();
            if (fArg === '-1') {
                state.bw = '0';
                state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, 0);
            } else {
                const fNum = parseInt(fArg, 10);
                if (!isNaN(fNum) && fNum >= 56) {
                    state.bw = fNum <= 311 ? String(fNum * 1000) : String(fNum);
                    state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, 0);
                }
            }
        } else if (line.startsWith('B')) {
            const bArg = line.substring(1).trim();
            if (bArg === '0' || bArg === '1') {
                state.stForced = bArg === '1';
                if (state.stForced) state.st = false;
            }
        } else if (line.startsWith('D')) {
            const dEcho = line.substring(1).trim();
            if (dEcho === '0' || dEcho === '500') state.deemphasis = '500';
            else if (dEcho === '1' || dEcho === '750') state.deemphasis = '750';
            else if (dEcho === '2') state.deemphasis = '0';
        } else if (line.startsWith('Z')) {
            const newAnt = parseInt(line.substring(1).trim(), 10) || 0;
            if (newAnt !== state.ant) {
                state.ant = newAnt;
                resetStationMetadata();
                const cached = syncSpectrumMetaForAnt(newAnt);
                emitter.emit('spectrum', {
                    ...cached,
                    sd: cached.spectrum,
                    scanning: isSpectrumScanning
                });
                emitState(true);
                return;
            }
        } else if (line.startsWith('V')) {
            const vRaw = parseInt(line.substring(1).trim(), 10) || 0;
            const vVal = vRaw > 36 ? Math.round(vRaw / 10) : vRaw;
            state.att = vVal === 0 ? '0' : `-${vVal}`;
        } else if (line.startsWith('O')) {
            state.offset = parseOffsetPayload(line);
        } else if (line.startsWith('G')) {
            const gEcho = line.substring(1).trim();
            if (gEcho.length >= 2) {
                state.eq = gEcho[0] === '1' ? 1 : 0;
                state.ims = gEcho[1] === '1' ? 1 : 0;
            }
        } else if (line.startsWith('U')) {
            const uPayload = line.substring(1).trim();
            if (uPayload.includes('=')) {
                // TEF6686 Hardware Band Spectrum Scan Response: U87500=12.4,87550=14.1,...
                if (spectrumScanTimeout) {
                    clearTimeout(spectrumScanTimeout);
                    spectrumScanTimeout = null;
                }
                isSpectrumScanning = false;
                state.spectrumScanning = false;

                const points = spectrumStore ? spectrumStore.parseSpectrumRawString(uPayload) : [];
                if (points.length >= 10 && spectrumStore) {
                    const now = Date.now();
                    const saved = spectrumStore.saveForAntenna(state.ant, points, {
                        timestamp: now,
                        stepKhz: 50,
                        bwHz: 56000
                    });
                    if (saved) {
                        state.spectrumTimestamp = saved.timestamp;
                        state.spectrumCount = saved.count;
                        if (logger) {
                            logger.info(`[FM Tuner] Hardware spectrum scan complete & saved (${saved.count} channels, ANT ${state.ant + 1}, peak ${saved.peakFreq} MHz @ ${saved.maxSig} dBf).`);
                        }
                        emitter.emit('spectrum', {
                            ...saved,
                            sd: saved.spectrum,
                            scanning: false
                        });
                        emitter.emit('spectrum_status', {
                            scanning: false,
                            ant: state.ant,
                            count: saved.count,
                            timestamp: saved.timestamp
                        });
                    }
                } else {
                    if (logger) logger.warn(`[FM Tuner] Incomplete spectrum scan response (${points.length} points).`);
                    emitter.emit('spectrum_status', {
                        scanning: false,
                        ant: state.ant,
                        error: 'Incomplete spectrum scan response from tuner.'
                    });
                }

                // Restore previously tuned frequency and bandwidth
                const restoreTimer = setTimeout(() => {
                    if (state.connected && !isSpectrumScanning) {
                        writeRaw(`T${preScanFreqKhz}`, true);
                        writeRaw(`W${preScanBw}`, true);
                    }
                }, 80);
                if (restoreTimer.unref) restoreTimer.unref();

                emitState(true);
                return;
            } else {
                const uParts = uPayload.split(',');
                const inAtt = parseInt(uParts[0], 10) || 0;
                const fbAtt = parseInt(uParts[1], 10) || 0;
                const totalTenths = inAtt + fbAtt;
                state.rfAgc = (totalTenths / 10).toFixed(1);
                state.rfAgcIn = (inAtt / 10).toFixed(1);
                state.rfAgcFeedback = (fbAtt / 10).toFixed(1);
                state.rfOverload = totalTenths >= 60;
            }
        }

        emitState(false);
    }

    function handleIncomingChunk(chunk) {
        lastDataMs = Date.now();
        wakeAttempts = 0;
        lineBuffer += chunk.toString('utf8');
        if (lineBuffer.length > 131072) lineBuffer = lineBuffer.slice(-16384);
        let nlIdx;
        while ((nlIdx = lineBuffer.indexOf('\n')) !== -1) {
            const line = lineBuffer.slice(0, nlIdx);
            lineBuffer = lineBuffer.slice(nlIdx + 1);
            parseLine(line);
        }
    }

    function scheduleReconnect(delayMs = 5000) {
        if (stopped) return;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!stopped) connectCurrentMode();
        }, delayMs);
    }

    function closeActiveTransport() {
        clearStartupTimers();
        if (tuneRevertTimer) {
            clearTimeout(tuneRevertTimer);
            tuneRevertTimer = null;
        }
        awaitingTuneFreq = null;
        clearScanState(true, { error: 'Tuner transport closed during spectrum scan.' });
        lineBuffer = '';
        tcpAuthPending = false;
        if (serialPort) {
            const sp = serialPort;
            serialPort = null;
            try {
                sp.removeAllListeners();
                if (sp.isOpen) sp.close(() => {});
            } catch (e) {}
        }
        if (tcpSocket) {
            const sock = tcpSocket;
            tcpSocket = null;
            try {
                sock.removeAllListeners();
                sock.destroy();
            } catch (e) {}
        }
    }

    function connectSerial(portPath, baudRate) {
        state.connectionTarget = `${portPath} @ ${baudRate}`;
        if (!SerialPortClass) {
            setConnectionStatus('error', 'Package "serialport" is not installed. Run "npm install" to enable USB serial.');
            return;
        }

        setConnectionStatus('connecting', '');
        const sp = new SerialPortClass({
            path: portPath,
            baudRate,
            autoOpen: false,
            dtr: false,
            rts: false
        });
        serialPort = sp;

        sp.open((err) => {
            if (serialPort !== sp || stopped) return;
            if (err) {
                serialPort = null;
                setConnectionStatus('error', formatFriendlySerialError(portPath, err));
                scheduleReconnect(5000);
                return;
            }

            lastDataMs = Date.now();
            wakeAttempts = 0;
            if (logger) logger.info(`[FM Tuner] Connected to TEF6686 on ${portPath} (${baudRate} baud)`);
            setConnectionStatus('connected', '');
            const bootTimer = setTimeout(() => { sendStartupSequence(); }, 800);
            startupTimers.push(bootTimer);
        });

        sp.on('data', handleIncomingChunk);

        sp.on('error', (err) => {
            if (serialPort !== sp) return;
            setConnectionStatus('error', formatFriendlySerialError(portPath, err));
        });

        sp.on('close', () => {
            if (serialPort !== sp || stopped) return;
            serialPort = null;
            clearScanState(true, { error: 'Serial port disconnected during spectrum scan.' });
            setConnectionStatus('error', `Serial port ${portPath} disconnected. Reconnecting...`);
            scheduleReconnect(5000);
        });
    }

    function connectXdrd(host, port) {
        state.connectionTarget = `xdrd://${host}:${port}`;
        setConnectionStatus('connecting', '');

        const sock = net.createConnection({ host, port });
        tcpSocket = sock;
        sock.setKeepAlive(true, 10000);
        sock.setTimeout(12000);

        sock.on('connect', () => {
            if (tcpSocket !== sock || stopped) return;
            sock.setTimeout(0);
            lastDataMs = Date.now();
            const hasPwd = Boolean(configStore.get().tuner.xdrdPassword);
            if (hasPwd) {
                tcpAuthPending = true;
                if (logger) logger.info(`[FM Tuner] TCP connected to xdrd ${host}:${port}, authenticating...`);
            } else {
                if (logger) logger.info(`[FM Tuner] Connected to xdrd at ${host}:${port}`);
                setConnectionStatus('connected', '');
                sendStartupSequence();
            }
        });

        sock.on('data', handleIncomingChunk);

        sock.on('timeout', () => {
            if (tcpSocket !== sock) return;
            setConnectionStatus('error', `Timed out connecting to xdrd at ${host}:${port}.`);
            sock.destroy();
        });

        sock.on('error', (err) => {
            if (tcpSocket !== sock) return;
            setConnectionStatus('error', formatFriendlyTcpError(host, port, err));
        });

        sock.on('close', () => {
            if (tcpSocket !== sock || stopped) return;
            tcpSocket = null;
            tcpAuthPending = false;
            clearScanState(true, { error: 'xdrd disconnected during spectrum scan.' });
            if (!state.connectionError) {
                setConnectionStatus('error', `Disconnected from xdrd ${host}:${port}. Reconnecting...`);
            }
            scheduleReconnect(5000);
        });
    }

    function connectCurrentMode() {
        closeActiveTransport();
        const cfg = configStore.get();
        if (!cfg.setupCompleted) {
            state.mode = 'none';
            state.connectionTarget = '';
            setConnectionStatus('offline', 'Waiting for initial setup.');
            return;
        }

        const mode = String(cfg.tuner.mode || 'none').toLowerCase();
        state.mode = mode;

        if (!lastConfirmedFreq && Number.isFinite(Number(cfg.tuner.defaultFreq))) {
            const defMhz = Number(cfg.tuner.defaultFreq);
            if (defMhz >= 64.0 && defMhz <= 108.5) {
                state.freq = defMhz.toFixed(3);
            }
        }

        if (mode === 'serial') {
            const portPath = String(cfg.tuner.serialPort || '').trim();
            if (!portPath) {
                state.connectionTarget = '';
                setConnectionStatus('offline', 'No serial port selected (offline mode).');
                return;
            }
            const baud = parseInt(cfg.tuner.baudRate, 10) || 115200;
            connectSerial(portPath, baud);
            return;
        }

        if (mode === 'xdrd') {
            const host = String(cfg.tuner.xdrdHost || '127.0.0.1').trim();
            const port = parseInt(cfg.tuner.xdrdPort, 10) || 7373;
            connectXdrd(host, port);
            return;
        }

        state.connectionTarget = '';
        setConnectionStatus('offline', 'Tuner mode set to offline (configure later).');
    }

    function sendCommand(rawCmd) {
        const check = validateCommand(rawCmd);
        if (!check.ok) {
            return { ok: false, status: 400, error: check.reason };
        }
        if (check.kind === 'scan') {
            return triggerSpectrumScan();
        }
        if (isSpectrumScanning) {
            return { ok: false, status: 409, error: 'Spectrum scan in progress — wait a few seconds.' };
        }
        const cmdStr = check.cmd;

        if (!state.connected) {
            return {
                ok: false,
                status: 503,
                error: state.connectionError || 'Tuner is offline (not connected).'
            };
        }

        let outbound = cmdStr;
        let followUpCmd = '';
        let pollAgcSoon = false;
        if (cmdStr.startsWith('T')) {
            const khz = parseInt(cmdStr.slice(1), 10);
            const newFreq = (khz / 1000).toFixed(3);
            if (newFreq !== state.freq) {
                resetStationMetadata();
                state.freq = newFreq;
                awaitingTuneFreq = newFreq;
                awaitingTuneSinceMs = Date.now();
                if (tuneRevertTimer) clearTimeout(tuneRevertTimer);
                tuneRevertTimer = setTimeout(() => {
                    tuneRevertTimer = null;
                    if (awaitingTuneFreq === newFreq && !isSpectrumScanning && lastConfirmedFreq && lastConfirmedFreq !== state.freq) {
                        awaitingTuneFreq = null;
                        state.freq = lastConfirmedFreq;
                        refreshLocalEnrichments(true);
                        emitState(true);
                    }
                }, TUNE_CONFIRM_TIMEOUT_MS);
                if (tuneRevertTimer.unref) tuneRevertTimer.unref();
            }
        } else if (cmdStr.startsWith('L')) {
            const prof = parseInt(cmdStr.slice(1), 10);
            if (DSP_LAB_PROFILES[prof]) {
                state.dspLab = { ...state.dspLab, ...DSP_LAB_PROFILES[prof] };
            }
        } else if (cmdStr.startsWith('A')) {
            const aVal = parseInt(cmdStr.slice(1), 10);
            if (Number.isFinite(aVal)) {
                state.dspLab.rfAgcIdx = mapRfAgcValueToIdx(aVal);
                state.dspLab.profile = 3;
            }
        } else if (cmdStr.startsWith('N')) {
            const nVal = parseInt(cmdStr.slice(1), 10);
            if (nVal >= 0 && nVal <= 3) {
                state.dspLab.nbMode = nVal;
                state.dspLab.profile = 3;
            }
        } else if (cmdStr.startsWith('Jp')) {
            const jp = cmdStr.slice(2).split(',').map((s) => parseInt(s, 10));
            if (jp.length === 4 && jp.every((n) => Number.isFinite(n))) {
                state.dspLab.pacsAdjSens = jp[0];
                state.dspLab.pacsLowSens = jp[1];
                state.dspLab.pacsNominalBw = jp[2];
                state.dspLab.pacsAttack = jp[3];
                state.dspLab.profile = 3;
            }
        } else if (cmdStr.startsWith('Jm')) {
            state.dspLab.pacsModBoost = parseInt(cmdStr.slice(2), 10) || state.dspLab.pacsModBoost;
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('Js')) {
            state.dspLab.softMuteMode = parseInt(cmdStr.slice(2), 10) || 0;
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('Jh')) {
            state.dspLab.highCutMode = parseInt(cmdStr.slice(2), 10) || 0;
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('Jf')) {
            state.dspLab.highCutOptions = parseInt(cmdStr.slice(2), 10) || 1;
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('Jl')) {
            state.dspLab.lowCutFix = parseInt(cmdStr.slice(2), 10) || 0;
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('Jb')) {
            state.dspLab.stHiBlend = cmdStr.slice(2) === '1';
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('Jr')) {
            state.dspLab.rdsFirstPi = cmdStr.slice(2) === '1';
            state.dspLab.profile = 3;
        } else if (cmdStr.startsWith('W')) {
            state.bw = cmdStr.slice(1);
            state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, 0);
        } else if (cmdStr.startsWith('F')) {
            if (cmdStr === 'F-1') {
                state.bw = '0';
                state.bwKhz = computeBandwidthKhz(state.bw, state.sig, state.usn, state.wam, 0);
            }
        } else if (cmdStr.startsWith('O')) {
            state.offset = parseOffsetPayload(cmdStr);
        } else if (cmdStr.startsWith('V')) {
            const vVal = parseInt(cmdStr.slice(1), 10) || 0;
            state.att = vVal === 0 ? '0' : `-${vVal}`;
            state.rfAgc = Number(vVal).toFixed(1);
            pollAgcSoon = true;
        } else if (cmdStr.startsWith('Z')) {
            const newAnt = parseInt(cmdStr.slice(1), 10) || 0;
            if (newAnt !== state.ant) {
                state.ant = newAnt;
                resetStationMetadata();
                const cached = syncSpectrumMetaForAnt(newAnt);
                emitter.emit('spectrum', {
                    ...cached,
                    sd: cached.spectrum,
                    scanning: isSpectrumScanning
                });
            }
        } else if (cmdStr.startsWith('D')) {
            const dArg = cmdStr.slice(1);
            state.deemphasis = dArg === '2' ? '0' : (dArg === '1' ? '750' : '500');
            if (!state.stForced) followUpCmd = 'B0';
        } else if (cmdStr.startsWith('G') && cmdStr.length >= 3) {
            state.eq = cmdStr[1] === '1' ? 1 : 0;
            state.ims = cmdStr[2] === '1' ? 1 : 0;
            outbound = `G${state.eq}${state.ims}`;
        } else if (cmdStr.startsWith('E')) {
            state.eq = cmdStr[1] === '1' ? 1 : 0;
            outbound = `G${state.eq}${state.ims}`;
        } else if (cmdStr.startsWith('I')) {
            state.ims = cmdStr[1] === '1' ? 1 : 0;
            outbound = `G${state.eq}${state.ims}`;
        } else if (cmdStr.startsWith('B')) {
            state.stForced = cmdStr[1] === '1';
            if (state.stForced) state.st = false;
        }

        const sent = writeRaw(outbound);
        if (!sent) {
            return { ok: false, status: 503, error: 'Failed to write command to tuner transport.' };
        }
        if (followUpCmd) {
            writeRaw(followUpCmd);
        }
        if (pollAgcSoon) {
            const agcT = setTimeout(() => {
                if (state.connected && !isSpectrumScanning) writeRaw('U');
            }, 160);
            if (agcT.unref) agcT.unref();
        }
        refreshLocalEnrichments(false);
        emitState(true);
        return { ok: true, status: 200, sent: outbound };
    }

    function refreshMetadataNow() {
        refreshLocalEnrichments(true);
        emitState(true);
    }

    function start() {
        stopped = false;
        connectCurrentMode();

        if (!agcPollTimer) {
            agcPollTimer = setInterval(() => {
                if (state.connected && !isSpectrumScanning) writeRaw('U');
            }, 2500);
            if (agcPollTimer.unref) agcPollTimer.unref();
        }

        if (!watchdogTimer) {
            watchdogTimer = setInterval(() => {
                if (stopped || isSpectrumScanning || state.mode !== 'serial' || !serialPort || !serialPort.isOpen) return;
                const silentMs = Date.now() - lastDataMs;
                if (silentMs > 6500) {
                    wakeAttempts += 1;
                    if (wakeAttempts % 3 === 0 && typeof serialPort.set === 'function') {
                        if (logger) logger.warn(`[FM Tuner] No serial data for ${(silentMs / 1000).toFixed(1)}s -> pulsing RTS wake reset...`);
                        serialPort.set({ dtr: false, rts: true }, () => {
                            setTimeout(() => {
                                if (serialPort && serialPort.isOpen) {
                                    serialPort.set({ dtr: false, rts: false }, () => {
                                        setTimeout(() => sendStartupSequence(), 1200);
                                    });
                                }
                            }, 120);
                        });
                    } else {
                        if (logger) logger.warn(`[FM Tuner] No serial data for ${(silentMs / 1000).toFixed(1)}s -> sending wake sequence...`);
                        sendStartupSequence();
                    }
                }
            }, 5000);
            if (watchdogTimer.unref) watchdogTimer.unref();
        }
    }

    function stop() {
        stopped = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        if (agcPollTimer) { clearInterval(agcPollTimer); agcPollTimer = null; }
        if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
        if (nowPlayingLocal) nowPlayingLocal.stop();
        closeActiveTransport();
        setConnectionStatus('offline', '');
    }

    function setTefVolume(vol) {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(vol))));
        if (!Number.isFinite(clamped)) return false;
        if (!state.connected || isSpectrumScanning) return false;
        return writeRaw(`Y${clamped}`, true);
    }

    function reconfigure() {
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        connectCurrentMode();
    }

    return {
        on: (...args) => emitter.on(...args),
        off: (...args) => emitter.off(...args),
        start,
        stop,
        reconfigure,
        sendCommand,
        setTefVolume,
        triggerSpectrumScan,
        validateCommand,
        refreshMetadataNow,
        setNowPlaying,
        getState: getSnapshot,
        getTuningBoundsKhz,
        isScanning: () => isSpectrumScanning,
        getSpectrumForCurrentAnt: () => (spectrumStore ? spectrumStore.getForAntenna(state.ant) : { ant: state.ant, spectrum: [], timestamp: 0, count: 0 })
    };
}

module.exports = { createTefDriver };
