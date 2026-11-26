'use strict';

/**
 * Cross-platform FM Audio Capture & Streaming Pipeline (Step 3).
 * - Single PCM 48kHz stereo capture (dshow on Windows, arecord/ALSA on Linux/RPi/LibreELEC, avfoundation on macOS).
 * - Capture runs whenever >= 1 WebSocket client or HTTP MP3 listener is active (live ~20 Hz VU/MPX telemetry).
 * - Opus (libopus 128-510 kbps over WS binary frames) & MP3 fallback (libmp3lame over HTTP) spawn strictly on demand.
 * - Zero shell execution: all subprocesses use spawn() with fixed argument arrays and windowsHide: true.
 */

const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const platform = require('../core/platform');
const alsaMixer = require('./alsa-mixer');
const { OggOpusDemuxer } = require('./ogg-opus-demux');

const AUDIO_LIMITS = {
    maxOpusClientsTotal: 32,
    maxOpusClientsPerIp: 3,
    maxMp3ClientsTotal: 16,
    maxMp3ClientsPerIp: 2,
    wsBackpressureBytes: 65536,
    captureIdleStopMs: 15000,
    encoderIdleStopMs: 10000,
    usbResetCooldownMs: 8000
};

const ALSA_PARAM_NOISE_RE = /^(?:HW Params of device|ACCESS:|FORMAT:|SUBFORMAT:|SAMPLE_BITS:|FRAME_BITS:|CHANNELS:|RATE:|PERIOD_TIME:|PERIOD_SIZE:|PERIOD_BYTES:|PERIODS:|BUFFER_TIME:|BUFFER_SIZE:|BUFFER_BYTES:|TICK_TIME:|Recording raw data|---+)/i;

function extractMeaningfulCaptureError(prevErr, stderrText) {
    const lines = String(stderrText || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    let candidate = prevErr || '';
    for (const line of lines) {
        if (ALSA_PARAM_NOISE_RE.test(line)) continue;
        // Prefer the first concrete error message instead of trailing ALSA hw_params dumps
        if (/arecord:|main:|set_params|unable|busy|invalid|no such|error|failed|cannot|permission|i\/o|input\/output/i.test(line)) {
            return line.slice(0, 220);
        }
        if (!candidate) candidate = line.slice(0, 220);
    }
    return candidate;
}

function killOrphanArecordOnLinux(deviceName, logger) {
    if (!platform.IS_LINUX || !deviceName) return 0;
    let killed = 0;
    try {
        const entries = fs.readdirSync('/proc');
        for (const pidStr of entries) {
            if (!/^\d+$/.test(pidStr)) continue;
            const pid = parseInt(pidStr, 10);
            if (pid === process.pid) continue;
            let raw = '';
            try { raw = fs.readFileSync(`/proc/${pidStr}/cmdline`, 'utf8'); } catch (e) { continue; }
            if (!raw) continue;
            const cmd = raw.replace(/\0/g, ' ').trim();
            // Match strictly our own exact NextGen arecord capture signature
            if (
                /(?:^|\/)arecord\b/.test(cmd) &&
                cmd.includes(`-D ${deviceName}`) &&
                cmd.includes('-f S16_LE') &&
                cmd.includes('-r 48000') &&
                cmd.includes('-F 20000') &&
                cmd.includes('-B 500000') &&
                cmd.includes('-t raw')
            ) {
                try {
                    process.kill(pid, 'SIGTERM');
                    killed += 1;
                    if (logger) logger.warn(`[Audio] Terminated orphaned arecord capture process (PID ${pid}) holding "${deviceName}"`);
                } catch (e) {}
            }
        }
    } catch (e) {}
    return killed;
}

function dbfsToVuNorm(dbfs) {
    // Calibrated studio VU scale aligned to panel marks (0 dB VU = -9.5 dBFS)
    const vuDb = dbfs + 9.5;
    if (vuDb <= -52) return 0.0;
    const pts = [
        [-52, 0.0],
        [-40, 0.12],
        [-24, 0.30],
        [-12, 0.50],
        [-6, 0.66],
        [0, 0.82],
        [3, 0.95],
        [6, 0.99]
    ];
    for (let k = 1; k < pts.length; k++) {
        if (vuDb <= pts[k][0]) {
            const [x0, y0] = pts[k - 1];
            const [x1, y1] = pts[k];
            return y0 + ((vuDb - x0) / (x1 - x0)) * (y1 - y0);
        }
    }
    return 0.99;
}

function applyPcmInputGain(pcmBuf, gainDb) {
    if (!pcmBuf || pcmBuf.length < 2 || !Number.isFinite(gainDb) || Math.abs(gainDb) < 0.05) {
        return pcmBuf;
    }
    const clampedDb = Math.max(-12, Math.min(18, gainDb));
    const gainLin = Math.pow(10, clampedDb / 20);
    const out = Buffer.allocUnsafe(pcmBuf.length);
    for (let i = 0; i + 1 < pcmBuf.length; i += 2) {
        let x = (pcmBuf.readInt16LE(i) / 32768.0) * gainLin;
        const ax = Math.abs(x);
        if (ax > 0.88) {
            const over = (ax - 0.88) / 0.12;
            const soft = 0.88 + 0.119 * (over / (1 + over));
            x = x < 0 ? -soft : soft;
        }
        let s = Math.round(x * 32767);
        if (s > 32767) s = 32767;
        else if (s < -32768) s = -32768;
        out.writeInt16LE(s, i);
    }
    return out;
}

function sanitizeDeviceInput(raw) {
    return String(raw === undefined || raw === null ? '' : raw)
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim()
        .slice(0, 200);
}

function createMeterProcessor() {
    let prevSampleL = 0;
    let prevSampleR = 0;
    let smoothDevKhz = 0.0;
    let peakHoldDevKhz = 0.0;
    let peakHoldTime = 0;
    let smoothMpxPower = 1.8;
    let smoothVuL = 0.0;
    let smoothVuR = 0.0;
    let smoothVuDiff = 0.0;

    function reset() {
        prevSampleL = 0;
        prevSampleR = 0;
        smoothDevKhz = 0.0;
        peakHoldDevKhz = 0.0;
        peakHoldTime = 0;
        smoothMpxPower = 1.8;
        smoothVuL = 0.0;
        smoothVuR = 0.0;
        smoothVuDiff = 0.0;
    }

    function processChunk(pcmChunk, tunerMeta = {}) {
        if (!pcmChunk || pcmChunk.length < 64) return null;

        let peakL = 0;
        let peakR = 0;
        let sumSqL = 0;
        let sumSqR = 0;
        let sumSqDiff = 0;
        let peakPreEmph = 0;
        let sumSqKhz = 0;
        let sumEnvPre = 0;
        let sampleCount = 0;

        const step = 8; // 24 kHz effective stereo pair sampling
        const isDeemphActive = String(tunerMeta.deemphasis || '500') !== '0';
        const kPre = isDeemphActive ? 0.35 : 0.0;
        const K_CAL_KHZ = 65.5 / 33500.0;

        for (let i = 0; i + 3 < pcmChunk.length; i += step) {
            const rawL = pcmChunk.readInt16LE(i);
            const rawR = pcmChunk.readInt16LE(i + 2);
            const normL = rawL / 32768.0;
            const normR = rawR / 32768.0;
            const normDiff = (rawL - rawR) / 65536.0;
            const sL = Math.abs(rawL);
            const sR = Math.abs(rawR);
            if (sL > peakL) peakL = sL;
            if (sR > peakR) peakR = sR;
            sumSqL += normL * normL;
            sumSqR += normR * normR;
            sumSqDiff += normDiff * normDiff;

            const sigPreL = rawL + kPre * (rawL - prevSampleL);
            const sigPreR = rawR + kPre * (rawR - prevSampleR);
            prevSampleL = rawL;
            prevSampleR = rawR;

            const preL = Math.abs(sigPreL);
            const preR = Math.abs(sigPreR);
            const muxSample = preL > preR ? preL : preR;
            if (muxSample > peakPreEmph) peakPreEmph = muxSample;
            sumEnvPre += muxSample;

            const mMono = (sigPreL + sigPreR) * 0.5 * K_CAL_KHZ;
            const mDiff = (sigPreL - sigPreR) * 0.5 * K_CAL_KHZ;
            sumSqKhz += ((mMono * mMono) + 0.5 * (mDiff * mDiff)) * 0.72;
            sampleCount++;
        }

        if (sampleCount === 0) return null;

        const rmsDbL = 20 * Math.log10(Math.max(1e-5, Math.sqrt(sumSqL / sampleCount)));
        const rmsDbR = 20 * Math.log10(Math.max(1e-5, Math.sqrt(sumSqR / sampleCount)));
        const rmsDbDiff = 20 * Math.log10(Math.max(1e-5, Math.sqrt(sumSqDiff / sampleCount)));
        const peakDbL = peakL > 32 ? 20 * Math.log10(peakL / 32768.0) : -60;
        const peakDbR = peakR > 32 ? 20 * Math.log10(peakR / 32768.0) : -60;

        const instVuL = dbfsToVuNorm(rmsDbL * 0.85 + peakDbL * 0.15);
        const instVuR = dbfsToVuNorm(rmsDbR * 0.85 + peakDbR * 0.15);
        const instVuDiff = dbfsToVuNorm(rmsDbDiff + 4.0);

        smoothVuL = instVuL >= smoothVuL ? smoothVuL * 0.38 + instVuL * 0.62 : smoothVuL * 0.72 + instVuL * 0.28;
        smoothVuR = instVuR >= smoothVuR ? smoothVuR * 0.38 + instVuR * 0.62 : smoothVuR * 0.72 + instVuR * 0.28;
        smoothVuDiff = smoothVuDiff * 0.75 + instVuDiff * 0.25;

        const meanEnvPre = sumEnvPre / sampleCount;
        const quasiPeakSample = peakPreEmph * 0.78 + meanEnvPre * 0.48;
        const devAudioKhz = Math.min(68.5, quasiPeakSample * K_CAL_KHZ);
        const devPilotKhz = tunerMeta.st ? 6.8 : 0.0;
        const devRdsKhz = (tunerMeta.rds && tunerMeta.pi && (tunerMeta.rdsQuality || 0) > 0) ? 2.2 : 0.0;
        const instTotalDevKhz = Math.min(82.0, devAudioKhz + devPilotKhz + devRdsKhz);

        if (instTotalDevKhz >= smoothDevKhz) {
            smoothDevKhz = smoothDevKhz * 0.35 + instTotalDevKhz * 0.65;
        } else {
            smoothDevKhz = smoothDevKhz * 0.86 + instTotalDevKhz * 0.14;
        }

        const nowMs = Date.now();
        if (smoothDevKhz >= peakHoldDevKhz || nowMs - peakHoldTime > 2000) {
            peakHoldDevKhz = smoothDevKhz;
            peakHoldTime = nowMs;
        } else {
            peakHoldDevKhz = Math.max(smoothDevKhz, peakHoldDevKhz - 0.18);
        }

        const meanSqAudioKhz = sumSqKhz / sampleCount;
        const instMpxPower = meanSqAudioKhz + 0.5 * (devPilotKhz * devPilotKhz) + 0.5 * (devRdsKhz * devRdsKhz);
        smoothMpxPower = smoothMpxPower * 0.92 + instMpxPower * 0.08;
        const mpxDbr = 10 * Math.log10(Math.max(1.8, smoothMpxPower) / 180.5);

        return {
            vuL: Number(smoothVuL.toFixed(3)),
            vuR: Number(smoothVuR.toFixed(3)),
            peakDbfsL: Number(peakDbL.toFixed(1)),
            peakDbfsR: Number(peakDbR.toFixed(1)),
            clipping: Boolean(peakL >= 32100 || peakR >= 32100),
            stereoDiff: Number(smoothVuDiff.toFixed(3)),
            mpxDev: Number(smoothDevKhz.toFixed(1)),
            mpxPeak: Number(peakHoldDevKhz.toFixed(1)),
            mpxDbr: Number(mpxDbr.toFixed(1))
        };
    }

    return { processChunk, reset };
}

function buildCaptureSpawnSpec(baseDir, deviceName) {
    const dev = sanitizeDeviceInput(deviceName);
    if (!dev) {
        return { ok: false, error: 'No audio capture device configured (select one in Audio Settings).' };
    }

    const ff = platform.resolveFfmpegBinary(baseDir);

    if (platform.IS_WIN) {
        if (!ff.path) {
            return {
                ok: false,
                error: 'ffmpeg not found (required for Windows DirectShow audio capture). Install ffmpeg or approve ffmpeg-static.'
            };
        }
        const cleanDev = dev.replace(/^audio=/i, '');
        return {
            ok: true,
            driver: 'dshow',
            bin: ff.path,
            args: [
                '-hide_banner', '-loglevel', 'error',
                '-f', 'dshow',
                '-audio_buffer_size', '20',
                '-i', `audio=${cleanDev}`,
                '-f', 's16le', '-acodec', 'pcm_s16le',
                '-ar', '48000', '-ac', '2',
                'pipe:1'
            ]
        };
    }

    if (platform.IS_LINUX) {
        const arec = platform.resolveArecordBinary();
        if (arec.path) {
            return {
                ok: true,
                driver: 'alsa-arecord',
                bin: arec.path,
                args: [
                    '-D', dev,
                    '-f', 'S16_LE',
                    '-r', '48000',
                    '-c', '2',
                    '-F', '20000',
                    '-B', '500000',
                    '-t', 'raw'
                ]
            };
        }
        if (ff.path) {
            return {
                ok: true,
                driver: 'alsa-ffmpeg',
                bin: ff.path,
                args: [
                    '-hide_banner', '-loglevel', 'error',
                    '-f', 'alsa', '-i', dev,
                    '-f', 's16le', '-acodec', 'pcm_s16le',
                    '-ar', '48000', '-ac', '2',
                    'pipe:1'
                ]
            };
        }
        return { ok: false, error: 'Neither arecord nor ffmpeg found on Linux host.' };
    }

    if (platform.IS_MAC) {
        if (!ff.path) {
            return { ok: false, error: 'ffmpeg not found (required for macOS AVFoundation audio capture).' };
        }
        return {
            ok: true,
            driver: 'avfoundation',
            bin: ff.path,
            args: [
                '-hide_banner', '-loglevel', 'error',
                '-f', 'avfoundation', '-i', dev,
                '-f', 's16le', '-acodec', 'pcm_s16le',
                '-ar', '48000', '-ac', '2',
                'pipe:1'
            ]
        };
    }

    return { ok: false, error: `Unsupported audio capture platform: ${platform.PLATFORM}` };
}

function createAudioPipeline({ baseDir, configStore, getTunerMeta, logger }) {
    const emitter = new EventEmitter();
    const meters = createMeterProcessor();

    const opusClients = new Set();
    const opusCountByIp = new Map();
    const mp3Clients = new Set();
    const mp3CountByIp = new Map();

    let wsClientCount = 0;
    let stopped = false;

    let captureProc = null;
    let captureStartedAt = 0;
    let captureRestartTimer = null;
    let captureBackoffMs = 2000;
    let captureIdleTimer = null;
    let captureStderrLast = '';
    let captureStarting = false;
    let hasRunInitialReset = false;
    let audioResetInFlight = null;
    let lastAudioResetAt = 0;
    let exitCleanupRegistered = false;

    let opusProc = null;
    let opusDemuxer = null;
    let latestOpusHead = null;
    let opusIdleTimer = null;

    let mp3Proc = null;
    let mp3IdleTimer = null;

    let pcmRemainder = Buffer.alloc(0);
    let lastVuEmitMs = 0;
    let lastLoggedErr = '';
    let currentInputGainDb = 0;

    const status = {
        state: 'idle', // 'idle' | 'capturing' | 'unconfigured' | 'error'
        driver: '',
        configured: false,
        ffmpegFound: false,
        ffmpegSource: 'missing',
        opusBitrate: 256,
        mp3Fallback: true,
        inputGainDb: 0,
        captureRunning: false,
        opusEncoderRunning: false,
        mp3EncoderRunning: false,
        opusListeners: 0,
        mp3Listeners: 0,
        error: '',
        vu: { vuL: 0, vuR: 0, peakDbfsL: -60, peakDbfsR: -60, clipping: false, stereoDiff: 0, mpxDev: 0, mpxPeak: 0, mpxDbr: -20.0 }
    };

    function refreshStaticInfo() {
        const cfg = configStore.get();
        const ff = platform.resolveFfmpegBinary(baseDir);
        status.configured = Boolean(sanitizeDeviceInput(cfg.audio && cfg.audio.device));
        status.ffmpegFound = Boolean(ff.path);
        status.ffmpegSource = ff.source;
        status.opusBitrate = configStore.clampOpusBitrate(cfg.audio && cfg.audio.opusBitrate, 256);
        status.mp3Fallback = cfg.audio ? cfg.audio.mp3Fallback !== false : true;
        currentInputGainDb = configStore.clampInputGainDb ? configStore.clampInputGainDb(cfg.audio && cfg.audio.inputGainDb, 0) : (Number(cfg.audio && cfg.audio.inputGainDb) || 0);
        status.inputGainDb = currentInputGainDb;
        status.captureRunning = Boolean(captureProc);
        status.opusEncoderRunning = Boolean(opusProc);
        status.mp3EncoderRunning = Boolean(mp3Proc);
        status.opusListeners = opusClients.size;
        status.mp3Listeners = mp3Clients.size;
    }

    function setInputGainDb(db) {
        const clamped = configStore.clampInputGainDb ? configStore.clampInputGainDb(db, 0) : Math.max(-12, Math.min(18, Number(db) || 0));
        currentInputGainDb = clamped;
        status.inputGainDb = clamped;
        emitStatus();
        return clamped;
    }

    function getPublicStatus() {
        refreshStaticInfo();
        return {
            ...status,
            vu: { ...status.vu }
        };
    }

    function emitStatus() {
        emitter.emit('status', getPublicStatus());
    }

    function setErrorState(msg) {
        status.state = status.configured ? 'error' : 'unconfigured';
        status.error = msg || '';
        if (msg && msg !== lastLoggedErr) {
            lastLoggedErr = msg;
            if (logger) logger.warn(`[Audio] ${msg}`);
        } else if (!msg) {
            lastLoggedErr = '';
        }
        emitStatus();
    }

    function killProcSafe(proc) {
        if (!proc) return Promise.resolve();
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve();
            };
            try { proc.removeAllListeners(); } catch (e) {}
            try { if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end(); } catch (e) {}
            if (proc.exitCode !== null || proc.signalCode !== null) {
                finish();
                return;
            }
            const hardTimer = setTimeout(() => {
                try {
                    if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL');
                } catch (e) {}
                setTimeout(finish, 120).unref?.();
            }, 400);
            if (hardTimer.unref) hardTimer.unref();
            proc.once('exit', () => {
                clearTimeout(hardTimer);
                finish();
            });
            try {
                proc.kill('SIGTERM');
            } catch (e) {
                clearTimeout(hardTimer);
                finish();
            }
        });
    }

    function registerExitCleanup() {
        if (exitCleanupRegistered) return;
        exitCleanupRegistered = true;
        process.on('exit', () => {
            for (const p of [opusProc, mp3Proc, captureProc]) {
                if (p && p.exitCode === null) {
                    try { p.kill('SIGKILL'); } catch (e) {}
                }
            }
        });
    }
    registerExitCleanup();

    function hasLinuxAudioResetHook() {
        return platform.IS_LINUX && Boolean(platform.resolveAudioResetHook().path);
    }

    function runAudioResetHook(reason, force = false) {
        if (!platform.IS_LINUX) return Promise.resolve(false);
        const hook = platform.resolveAudioResetHook();
        if (!hook.path) return Promise.resolve(false);
        if (audioResetInFlight) return audioResetInFlight;

        const now = Date.now();
        if (!force && lastAudioResetAt > 0 && now - lastAudioResetAt < AUDIO_LIMITS.usbResetCooldownMs) {
            return Promise.resolve(false);
        }

        lastAudioResetAt = now;
        audioResetInFlight = new Promise((resolve) => {
            if (logger) logger.info(`[Audio] Running Linux USB audio reset hook (${reason})...`);
            const envPath = process.env.PATH || '';
            const extraPath = '/opt/bin:/storage/.opt/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
            const mergedPath = envPath ? `${extraPath}:${envPath}` : extraPath;
            try {
                execFile(hook.path, [], {
                    timeout: 8000,
                    windowsHide: true,
                    env: { ...process.env, PATH: mergedPath }
                }, (err) => {
                    if (err && logger) {
                        logger.warn(`[Audio] USB audio reset hook warning: ${err.message}`);
                    } else if (logger) {
                        logger.info('[Audio] USB audio reset hook completed.');
                    }
                    // Give USB subsystem & ALSA a brief moment to settle after reset
                    setTimeout(() => resolve(!err), 350).unref?.();
                });
            } catch (err) {
                if (logger) logger.warn(`[Audio] USB audio reset hook error: ${err.message}`);
                resolve(false);
            }
        }).finally(() => {
            audioResetInFlight = null;
        });

        return audioResetInFlight;
    }

    function stopOpusEncoder() {
        if (opusIdleTimer) { clearTimeout(opusIdleTimer); opusIdleTimer = null; }
        if (opusProc) {
            const p = opusProc;
            opusProc = null;
            killProcSafe(p);
        }
        if (opusDemuxer) opusDemuxer.reset();
        latestOpusHead = null;
        status.opusEncoderRunning = false;
        emitStatus();
    }

    function stopMp3Encoder() {
        if (mp3IdleTimer) { clearTimeout(mp3IdleTimer); mp3IdleTimer = null; }
        if (mp3Proc) {
            const p = mp3Proc;
            mp3Proc = null;
            killProcSafe(p);
        }
        status.mp3EncoderRunning = false;
        emitStatus();
    }

    function emitZeroVu() {
        meters.reset();
        status.vu = { vuL: 0, vuR: 0, peakDbfsL: -60, peakDbfsR: -60, clipping: false, stereoDiff: 0, mpxDev: 0, mpxPeak: 0, mpxDbr: -20.0 };
        emitter.emit('vu', { ...status.vu });
    }

    function stopCapture(newState = 'idle', errMsg = '') {
        if (captureRestartTimer) { clearTimeout(captureRestartTimer); captureRestartTimer = null; }
        if (captureIdleTimer) { clearTimeout(captureIdleTimer); captureIdleTimer = null; }
        const waits = [];
        if (opusIdleTimer) { clearTimeout(opusIdleTimer); opusIdleTimer = null; }
        if (opusProc) {
            const p = opusProc;
            opusProc = null;
            waits.push(killProcSafe(p));
        }
        if (opusDemuxer) opusDemuxer.reset();
        latestOpusHead = null;
        status.opusEncoderRunning = false;

        if (mp3IdleTimer) { clearTimeout(mp3IdleTimer); mp3IdleTimer = null; }
        if (mp3Proc) {
            const p = mp3Proc;
            mp3Proc = null;
            waits.push(killProcSafe(p));
        }
        status.mp3EncoderRunning = false;

        if (captureProc) {
            const p = captureProc;
            captureProc = null;
            waits.push(killProcSafe(p));
        }
        pcmRemainder = Buffer.alloc(0);
        status.captureRunning = false;
        status.state = newState;
        status.error = errMsg;
        emitZeroVu();
        emitStatus();
        return Promise.all(waits);
    }

    function handleDemuxedOpusPacket(packet) {
        if (!packet || packet.length < 1) return;
        if (packet.length >= 8) {
            const magic = packet.toString('ascii', 0, 8);
            if (magic === 'OpusHead') {
                latestOpusHead = Buffer.from(packet);
                for (const ws of opusClients) {
                    if (ws.readyState === 1) {
                        try { ws.send(latestOpusHead, { binary: true }); } catch (e) {}
                    }
                }
                return;
            }
            if (magic === 'OpusTags') return;
        }
        for (const ws of opusClients) {
            if (ws.readyState === 1 && ws.bufferedAmount < AUDIO_LIMITS.wsBackpressureBytes) {
                try { ws.send(packet, { binary: true }); } catch (e) {}
            }
        }
    }

    function hasOpusDemand() {
        return wsClientCount > 0 || opusClients.size > 0;
    }

    function ensureOpusEncoderRunning() {
        if (stopped || !hasOpusDemand()) return;
        if (opusIdleTimer) { clearTimeout(opusIdleTimer); opusIdleTimer = null; }
        if (opusProc) return;

        const ff = platform.resolveFfmpegBinary(baseDir);
        if (!ff.path) {
            setErrorState('ffmpeg not found — cannot start Opus encoder.');
            return;
        }

        const cfg = configStore.get();
        const bitrate = configStore.clampOpusBitrate(cfg.audio && cfg.audio.opusBitrate, 256);
        opusDemuxer = new OggOpusDemuxer(handleDemuxedOpusPacket);
        latestOpusHead = null;

        const proc = spawn(ff.path, [
            '-hide_banner', '-loglevel', 'error',
            '-fflags', '+nobuffer+flush_packets',
            '-flags', 'low_delay',
            '-analyzeduration', '0', '-probesize', '32',
            '-f', 's16le', '-ar', '48000', '-ac', '2',
            '-i', 'pipe:0',
            '-c:a', 'libopus', '-ar', '48000', '-ac', '2',
            '-b:a', `${bitrate}k`, '-vbr', 'on',
            '-application', 'audio', '-frame_duration', '20',
            '-f', 'ogg', '-page_duration', '20000',
            '-flush_packets', '1', '-fflags', '+nobuffer',
            'pipe:1'
        ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

        opusProc = proc;
        status.opusEncoderRunning = true;
        if (logger) logger.info(`[Audio] Started on-demand Opus encoder (${bitrate} kbps, 48 kHz stereo)`);
        emitStatus();

        if (proc.stdin) proc.stdin.on('error', () => {});
        proc.on('error', (err) => {
            if (logger) logger.warn('[Audio] Opus encoder error:', err.message);
        });
        proc.stdout.on('data', (oggChunk) => {
            if (opusProc === proc && opusDemuxer) opusDemuxer.push(oggChunk);
        });
        proc.stderr.on('data', (d) => {
            const msg = String(d || '').trim();
            if (msg && logger) logger.warn(`[Audio/Opus] ${msg.slice(0, 180)}`);
        });
        proc.on('exit', () => {
            if (opusProc !== proc) return;
            opusProc = null;
            latestOpusHead = null;
            status.opusEncoderRunning = false;
            emitStatus();
            if (!stopped && captureProc && hasOpusDemand()) {
                setTimeout(() => ensureOpusEncoderRunning(), 1500).unref?.();
            }
        });
    }

    function ensureMp3EncoderRunning() {
        if (stopped || mp3Clients.size === 0) return;
        if (mp3IdleTimer) { clearTimeout(mp3IdleTimer); mp3IdleTimer = null; }
        if (mp3Proc) return;

        const ff = platform.resolveFfmpegBinary(baseDir);
        if (!ff.path) {
            setErrorState('ffmpeg not found — cannot start MP3 fallback encoder.');
            return;
        }

        const cfg = configStore.get();
        const mp3Bitrate = Math.min(320, configStore.clampOpusBitrate(cfg.audio && cfg.audio.opusBitrate, 256));

        const proc = spawn(ff.path, [
            '-hide_banner', '-loglevel', 'error',
            '-fflags', '+nobuffer+flush_packets',
            '-flags', 'low_delay',
            '-f', 's16le', '-ar', '48000', '-ac', '2',
            '-i', 'pipe:0',
            '-c:a', 'libmp3lame', '-b:a', `${mp3Bitrate}k`, '-ac', '2',
            '-reservoir', '0', '-f', 'mp3',
            '-write_xing', '0', '-id3v2_version', '0',
            '-fflags', '+nobuffer', '-flush_packets', '1',
            'pipe:1'
        ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

        mp3Proc = proc;
        status.mp3EncoderRunning = true;
        if (logger) logger.info(`[Audio] Started on-demand MP3 fallback encoder (${mp3Bitrate} kbps, 48 kHz stereo)`);
        emitStatus();

        if (proc.stdin) proc.stdin.on('error', () => {});
        proc.on('error', (err) => {
            if (logger) logger.warn('[Audio] MP3 encoder error:', err.message);
        });
        proc.stdout.on('data', (mp3Chunk) => {
            for (const res of mp3Clients) {
                if (!res.writableEnded && !res.destroyed) {
                    try { res.write(mp3Chunk); } catch (e) {}
                }
            }
        });
        proc.stderr.on('data', (d) => {
            const msg = String(d || '').trim();
            if (msg && logger) logger.warn(`[Audio/MP3] ${msg.slice(0, 180)}`);
        });
        proc.on('exit', () => {
            if (mp3Proc !== proc) return;
            mp3Proc = null;
            status.mp3EncoderRunning = false;
            emitStatus();
            if (!stopped && captureProc && mp3Clients.size > 0) {
                setTimeout(() => ensureMp3EncoderRunning(), 1500).unref?.();
            }
        });
    }

    function handlePcmData(chunk) {
        if (!chunk || chunk.length === 0) return;

        // Align to 4-byte stereo 16-bit PCM frames
        let data = pcmRemainder.length > 0 ? Buffer.concat([pcmRemainder, chunk]) : chunk;
        const remBytes = data.length % 4;
        if (remBytes !== 0) {
            pcmRemainder = Buffer.from(data.subarray(data.length - remBytes));
            data = data.subarray(0, data.length - remBytes);
        } else {
            pcmRemainder = Buffer.alloc(0);
        }
        if (data.length === 0) return;

        if (Date.now() - captureStartedAt > 5000) {
            captureBackoffMs = 2000;
        }

        if (Math.abs(currentInputGainDb) >= 0.05) {
            data = applyPcmInputGain(data, currentInputGainDb);
        }

        if (opusProc && opusProc.stdin && !opusProc.stdin.destroyed) {
            try { opusProc.stdin.write(data); } catch (e) {}
        }
        if (mp3Clients.size > 0 && mp3Proc && mp3Proc.stdin && !mp3Proc.stdin.destroyed) {
            try { mp3Proc.stdin.write(data); } catch (e) {}
        }

        const tunerMeta = typeof getTunerMeta === 'function' ? getTunerMeta() : {};
        const vuRes = meters.processChunk(data, tunerMeta);
        if (vuRes) {
            status.vu = vuRes;
            const nowMs = Date.now();
            if (nowMs - lastVuEmitMs >= 50) {
                lastVuEmitMs = nowMs;
                emitter.emit('vu', vuRes);
            }
        }
    }

    function hasAnyActiveDemand() {
        return wsClientCount > 0 || mp3Clients.size > 0 || opusClients.size > 0;
    }

    function keepAlsaWarmOnIdle() {
        return status.driver === 'alsa-arecord' && hasLinuxAudioResetHook();
    }

    function spawnCaptureNow(cfg, spec) {
        if (stopped || captureProc) return;

        captureStderrLast = '';
        captureStartedAt = Date.now();
        status.driver = spec.driver;

        if (spec.driver === 'alsa-arecord') {
            killOrphanArecordOnLinux(sanitizeDeviceInput(cfg.audio && cfg.audio.device), logger);
        }
        if (spec.driver === 'alsa-arecord' || spec.driver === 'alsa-ffmpeg') {
            alsaMixer.applySavedConfig(sanitizeDeviceInput(cfg.audio && cfg.audio.device), cfg.audio, logger).catch(() => {});
        }

        let proc;
        try {
            proc = spawn(spec.bin, spec.args, {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true
            });
        } catch (err) {
            setErrorState(`Cannot start audio capture (${spec.driver}): ${err.message}`);
            return;
        }

        captureProc = proc;
        status.captureRunning = true;
        status.state = 'capturing';
        status.error = '';
        lastLoggedErr = '';
        if (logger) {
            logger.info(`[Audio] PCM capture started (${spec.driver}: "${sanitizeDeviceInput(cfg.audio.device)}", 48 kHz stereo)`);
        }
        emitStatus();

        if (hasOpusDemand()) ensureOpusEncoderRunning();
        if (mp3Clients.size > 0) ensureMp3EncoderRunning();

        proc.stdout.on('data', (pcmChunk) => {
            if (captureProc === proc) handlePcmData(pcmChunk);
        });

        proc.stderr.on('data', (d) => {
            const text = String(d || '').trim();
            if (!text) return;
            const extracted = extractMeaningfulCaptureError(captureStderrLast, text);
            if (extracted) captureStderrLast = extracted;
        });

        proc.on('error', (err) => {
            if (captureProc !== proc) return;
            captureStderrLast = err.message;
        });

        proc.on('exit', (code) => {
            if (captureProc !== proc) return;
            captureProc = null;
            stopOpusEncoder();
            stopMp3Encoder();
            pcmRemainder = Buffer.alloc(0);
            status.captureRunning = false;
            emitZeroVu();

            const shouldRecover = !stopped && (hasAnyActiveDemand() || keepAlsaWarmOnIdle());
            if (!shouldRecover) {
                status.state = status.configured ? 'idle' : 'unconfigured';
                status.error = '';
                emitStatus();
                return;
            }

            const errDetail = captureStderrLast
                ? `Audio capture exited (code ${code}): ${captureStderrLast}`
                : `Audio capture exited unexpectedly (code ${code}). Check audio device configuration.`;
            setErrorState(errDetail);

            const scheduleRestart = (delayMs) => {
                if (stopped) return;
                if (captureRestartTimer) clearTimeout(captureRestartTimer);
                captureRestartTimer = setTimeout(() => {
                    captureRestartTimer = null;
                    if (!stopped && (hasAnyActiveDemand() || keepAlsaWarmOnIdle())) {
                        ensureCaptureRunning(keepAlsaWarmOnIdle());
                    }
                }, delayMs);
                if (captureRestartTimer.unref) captureRestartTimer.unref();
            };

            // On Linux ALSA USB sound cards (e.g. C-Media xHCI usb_set_interface -22), run optional reset hook on non-zero exit
            if (spec.driver === 'alsa-arecord' && code !== 0 && hasLinuxAudioResetHook()) {
                runAudioResetHook(`arecord exit ${code}`).then((didReset) => {
                    if (didReset) {
                        captureBackoffMs = 2000;
                        scheduleRestart(1200);
                    } else {
                        const delay = captureBackoffMs;
                        captureBackoffMs = Math.min(15000, captureBackoffMs * 2);
                        scheduleRestart(delay);
                    }
                }).catch(() => {
                    const delay = captureBackoffMs;
                    captureBackoffMs = Math.min(15000, captureBackoffMs * 2);
                    scheduleRestart(delay);
                });
                return;
            }

            const delay = captureBackoffMs;
            captureBackoffMs = Math.min(15000, captureBackoffMs * 2);
            scheduleRestart(delay);
        });
    }

    function ensureCaptureRunning(allowWarmWithoutDemand = false) {
        if (stopped || (!allowWarmWithoutDemand && !hasAnyActiveDemand())) return;
        if (captureIdleTimer) { clearTimeout(captureIdleTimer); captureIdleTimer = null; }
        if (captureProc) {
            if (hasOpusDemand()) ensureOpusEncoderRunning();
            if (mp3Clients.size > 0) ensureMp3EncoderRunning();
            return;
        }
        if (captureStarting) return;

        const cfg = configStore.get();
        if (!cfg.setupCompleted) return;

        refreshStaticInfo();
        const spec = buildCaptureSpawnSpec(baseDir, cfg.audio && cfg.audio.device);
        if (!spec.ok) {
            status.driver = '';
            setErrorState(spec.error);
            return;
        }

        status.driver = spec.driver;

        // On Linux hosts with a USB audio reset hook, cleanly reset codec once before first ALSA open after server start/restart
        if (spec.driver === 'alsa-arecord' && !hasRunInitialReset && hasLinuxAudioResetHook()) {
            hasRunInitialReset = true;
            captureStarting = true;
            killOrphanArecordOnLinux(sanitizeDeviceInput(cfg.audio && cfg.audio.device), logger);
            runAudioResetHook('initial startup/restart', true)
                .finally(() => {
                    captureStarting = false;
                    if (!stopped && !captureProc && (allowWarmWithoutDemand || hasAnyActiveDemand() || keepAlsaWarmOnIdle())) {
                        const latestCfg = configStore.get();
                        const latestSpec = buildCaptureSpawnSpec(baseDir, latestCfg.audio && latestCfg.audio.device);
                        if (latestSpec.ok) spawnCaptureNow(latestCfg, latestSpec);
                    }
                });
            return;
        }

        spawnCaptureNow(cfg, spec);
    }

    function warmUpIfNeeded() {
        if (stopped) return;
        const cfg = configStore.get();
        if (!cfg.setupCompleted) return;
        if (!hasLinuxAudioResetHook()) return;
        if (!sanitizeDeviceInput(cfg.audio && cfg.audio.device)) return;
        ensureCaptureRunning(true);
    }

    function scheduleIdleChecks() {
        if (!hasOpusDemand() && opusProc && !opusIdleTimer) {
            opusIdleTimer = setTimeout(() => {
                opusIdleTimer = null;
                if (!hasOpusDemand()) {
                    if (logger) logger.info('[Audio] Stopping idle Opus encoder (0 active clients)');
                    stopOpusEncoder();
                }
            }, AUDIO_LIMITS.encoderIdleStopMs);
            if (opusIdleTimer.unref) opusIdleTimer.unref();
        }
        if (mp3Clients.size === 0 && mp3Proc && !mp3IdleTimer) {
            mp3IdleTimer = setTimeout(() => {
                mp3IdleTimer = null;
                if (mp3Clients.size === 0) {
                    if (logger) logger.info('[Audio] Stopping idle MP3 encoder (0 listeners)');
                    stopMp3Encoder();
                }
            }, AUDIO_LIMITS.encoderIdleStopMs);
            if (mp3IdleTimer.unref) mp3IdleTimer.unref();
        }
        if (!hasAnyActiveDemand() && captureProc && !captureIdleTimer && !keepAlsaWarmOnIdle()) {
            captureIdleTimer = setTimeout(() => {
                captureIdleTimer = null;
                if (!hasAnyActiveDemand() && !keepAlsaWarmOnIdle()) {
                    if (logger) logger.info('[Audio] Stopping idle PCM capture (0 active clients)');
                    stopCapture(status.configured ? 'idle' : 'unconfigured', '');
                }
            }, AUDIO_LIMITS.captureIdleStopMs);
            if (captureIdleTimer.unref) captureIdleTimer.unref();
        }
    }

    function setWsClientCount(count) {
        wsClientCount = Math.max(0, parseInt(count, 10) || 0);
        if (wsClientCount > 0) {
            ensureCaptureRunning();
        } else {
            scheduleIdleChecks();
        }
    }

    function addOpusClient(ws, clientIp) {
        if (!ws) return { ok: false, error: 'Invalid WebSocket.' };
        if (opusClients.has(ws)) return { ok: true };

        refreshStaticInfo();
        if (!status.configured) {
            return { ok: false, error: 'Audio device is not configured yet (select one in Audio Settings).' };
        }
        if (!status.ffmpegFound) {
            return { ok: false, error: 'ffmpeg binary not found (required for Opus encoding).' };
        }

        const ipCount = opusCountByIp.get(clientIp) || 0;
        if (opusClients.size >= AUDIO_LIMITS.maxOpusClientsTotal || ipCount >= AUDIO_LIMITS.maxOpusClientsPerIp) {
            return { ok: false, error: 'Opus listener limit reached for this IP.' };
        }

        opusClients.add(ws);
        opusCountByIp.set(clientIp, ipCount + 1);
        ws._opusAudioIp = clientIp;

        ensureCaptureRunning();
        ensureOpusEncoderRunning();
        if (latestOpusHead && ws.readyState === 1) {
            try { ws.send(latestOpusHead, { binary: true }); } catch (e) {}
        }
        emitStatus();
        return { ok: true, bitrate: status.opusBitrate };
    }

    function removeOpusClient(ws) {
        if (!ws || !opusClients.has(ws)) return;
        opusClients.delete(ws);
        const ip = ws._opusAudioIp;
        if (ip) {
            const c = opusCountByIp.get(ip) || 1;
            if (c <= 1) opusCountByIp.delete(ip);
            else opusCountByIp.set(ip, c - 1);
        }
        emitStatus();
        scheduleIdleChecks();
    }

    function attachMp3HttpClient(req, res, clientIp) {
        refreshStaticInfo();
        if (!status.mp3Fallback) {
            return { ok: false, status: 503, error: 'MP3 fallback stream is disabled in configuration.' };
        }
        if (!status.configured) {
            return { ok: false, status: 503, error: 'Audio device is not configured yet (select one in Audio Settings).' };
        }
        if (!status.ffmpegFound) {
            return { ok: false, status: 503, error: 'ffmpeg binary not found (required for MP3 streaming).' };
        }

        const ipCount = mp3CountByIp.get(clientIp) || 0;
        if (mp3Clients.size >= AUDIO_LIMITS.maxMp3ClientsTotal || ipCount >= AUDIO_LIMITS.maxMp3ClientsPerIp) {
            return { ok: false, status: 429, error: 'MP3 stream connection limit reached.' };
        }

        res.writeHead(200, {
            'Content-Type': 'audio/mpeg',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
            'Connection': 'close',
            'X-Content-Type-Options': 'nosniff'
        });

        mp3Clients.add(res);
        mp3CountByIp.set(clientIp, ipCount + 1);

        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            mp3Clients.delete(res);
            const c = mp3CountByIp.get(clientIp) || 1;
            if (c <= 1) mp3CountByIp.delete(clientIp);
            else mp3CountByIp.set(clientIp, c - 1);
            emitStatus();
            scheduleIdleChecks();
        };

        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);

        ensureCaptureRunning();
        ensureMp3EncoderRunning();
        emitStatus();
        return { ok: true };
    }

    function reconfigure() {
        captureBackoffMs = 2000;
        lastLoggedErr = '';
        hasRunInitialReset = false;
        refreshStaticInfo();
        stopCapture(status.configured ? 'idle' : 'unconfigured', '').finally(() => {
            if (!stopped && (hasAnyActiveDemand() || hasLinuxAudioResetHook())) {
                ensureCaptureRunning(hasLinuxAudioResetHook());
            }
        });
    }

    function stop() {
        stopped = true;
        for (const res of Array.from(mp3Clients)) {
            try { res.end(); } catch (e) {}
        }
        mp3Clients.clear();
        mp3CountByIp.clear();
        opusClients.clear();
        opusCountByIp.clear();
        return stopCapture('idle', '');
    }

    refreshStaticInfo();
    status.state = status.configured ? 'idle' : 'unconfigured';

    return {
        on: (...args) => emitter.on(...args),
        off: (...args) => emitter.off(...args),
        setWsClientCount,
        addOpusClient,
        removeOpusClient,
        attachMp3HttpClient,
        getPublicStatus,
        setInputGainDb,
        warmUpIfNeeded,
        reconfigure,
        stop
    };
}

module.exports = {
    createAudioPipeline,
    createMeterProcessor,
    applyPcmInputGain,
    dbfsToVuNorm,
    buildCaptureSpawnSpec,
    sanitizeDeviceInput,
    AUDIO_LIMITS
};
