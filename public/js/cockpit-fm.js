(function () {
    'use strict';

    /**
     * FM-DX NextGen (beta1 / Step 5d) — Main FM Cockpit Controller.
     * - Strictly DOM-safe API.
     * - Aligned to original FM-DX // NEXTGEN v2026 visual rendering, Hero alignment,
     *   exact TEF6686 serial command mappings, Broadcast Lab S-Meter & Plasma VU,
     *   inline smart frequency typing, 100 kHz snapped tuning, LevelOffset wheel,
     *   AUTO FM audio (WebCodecs Opus + FMNoiseDSP / MP3 HTTP fallback),
     *   and Mobile SIMPLE / PRO DOM-anchor 2-card mode + HTTP Wake Lock fallback.
     */

    const el = (id) => document.getElementById(id);
    const i18n = () => window.NextGenI18n || { t: (k) => k, setLang: () => {}, applyI18n: () => {}, getLang: () => 'en', hasSavedLang: () => false };

    let ws = null;
    let reconnectTimer = null;
    let currentBounds = { minKhz: 87500, maxKhz: 108000 };
    let stationTimezone = 'UTC';
    let currentView = 'view-fm';
    let isAdminUser = false;
    let isTuneUser = false;
    let canTuneUser = true;
    let tuneLockEnabled = false;
    let lockToAdminEnabled = false;
    let publicTunerEnabled = true;

    // Live FM tuner state (confirmed + optimistic, reverts on server error)
    const tunerState = {
        freq: 87.5,
        sig: 0,
        snr: 0,
        usn: 0,
        wam: 0,
        bw: '0',
        bwKhz: 0,
        ant: 0,
        att: '0',
        rfAgc: 0,
        rfOverload: false,
        deemphasis: '500',
        eq: 1,
        ims: 1,
        st: false,
        stForced: false,
        offset: '-7.5',
        rds: false,
        pi: '',
        ps: '',
        rt0: '',
        rt1: '',
        rtFlag: 0,
        ptyName: 'None',
        tp: 0,
        ta: 0,
        ms: 0,
        txInfo: null,
        logoUrl: '',
        nowPlaying: null,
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
        }
    };
    let lastConfirmedTuner = null;
    let lastActiveNbMode = 2;

    // Signal / VU canvas smoothing states (matching original Broadcast Lab feel)
    let signalUnit = readStorage('ng_smeter_unit', 'dbf');
    if (!['dbf', 'dbuv', 'dbm'].includes(signalUnit)) signalUnit = 'dbf';
    let smeterSmoothDbf = 0;
    let smeterPeakDbf = 0;
    let smeterPeakHoldUntil = 0;

    let rawVuL = 0;
    let rawVuR = 0;
    const fmVuState = { smoothL: 0, smoothR: 0, peakL: 0, peakR: 0 };

    // Audio playback state + WebAudio FFT taps for MPX & Oscilloscope
    let preferredAudioMode = readStorage('ng_audio_mode', 'auto');
    if (!['auto', 'opus', 'mp3'].includes(preferredAudioMode)) preferredAudioMode = 'auto';
    let activeAudioMode = ''; // '' | 'opus' | 'mp3'
    let serverOpusBitrate = 256;
    let mp3AudioEl = null;
    let mp3AudioCtx = null;
    let mp3MediaSource = null;
    let mp3AnalyserL = null;
    let mp3AnalyserR = null;
    let mp3FreqL = null;
    let mp3FreqR = null;
    let mp3WaveL = null;
    let mp3WaveR = null;
    let opusAudioCtx = null;
    let opusGainNode = null;
    let opusAnalyserL = null;
    let opusAnalyserR = null;
    let opusFreqL = null;
    let opusFreqR = null;
    let opusWaveBuf = null;
    let opusWaveL = null;
    let opusWaveR = null;
    let opusDecoder = null;
    let wasmOpusDecoder = null;
    let wasmOpusReady = false;
    let opusBackend = ''; // 'webcodecs' | 'wasm' | ''
    let opusNextPlayTime = 0;
    let opusPacketIndex = 0;
    let opusDecoderActive = false;
    let opusBytesCount = 0;
    let opusLastMeterMs = 0;

    // Direct inline frequency entry state
    let isTypingFreq = false;
    let freqInputBuffer = '';
    let freqInputTimer = null;

    // Time limit countdown state
    let tlSnapshot = null;
    let tlReceivedAtMs = 0;
    let tlZeroRefreshPending = false;

    // Mobile Simple/PRO callback hook
    let syncMobileModeFn = null;

    function readStorage(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            return v !== null ? v : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function writeStorage(key, val) {
        try { localStorage.setItem(key, String(val)); } catch (e) {}
    }

    function setText(id, val) {
        const node = el(id);
        if (node) node.textContent = String(val === undefined || val === null ? '' : val);
    }

    function showToast(message, type = 'info', durationMs = 2600) {
        const host = el('ng-toast-host');
        if (!host || !message) return;
        const item = document.createElement('div');
        item.className = 'ng-toast' + (type === 'error' ? ' is-error' : (type === 'warn' ? ' is-warn' : ''));
        item.textContent = String(message);
        host.appendChild(item);
        while (host.childNodes.length > 4) host.removeChild(host.firstChild);
        setTimeout(() => {
            if (item.parentNode === host) host.removeChild(item);
        }, durationMs);
    }

    window.NextGenUI = { showToast };

    // Shared audio bus for FM/DAB+ mutual exclusivity & 100% Real 48 kHz Stereo FFT/Goniometer taps
    window.NextGenAudioBus = {
        stopFm: (silent = true) => stopAudio(silent),
        onAudioStateChanged: () => updateAudioUi(),
        getAudioActive: () => Boolean(activeAudioMode),
        getFmStereoData: () => {
            if (activeAudioMode === 'opus' && opusAnalyserL && opusAnalyserR && opusFreqL && opusFreqR && opusWaveL && opusWaveR) {
                opusAnalyserL.getFloatFrequencyData(opusFreqL);
                opusAnalyserR.getFloatFrequencyData(opusFreqR);
                opusAnalyserL.getFloatTimeDomainData(opusWaveL);
                opusAnalyserR.getFloatTimeDomainData(opusWaveR);
                return {
                    freqL: opusFreqL,
                    freqR: opusFreqR,
                    waveL: opusWaveL,
                    waveR: opusWaveR,
                    sampleRate: (opusAudioCtx && opusAudioCtx.sampleRate) || 48000,
                    mode: 'opus'
                };
            }
            if (activeAudioMode === 'mp3' && mp3AnalyserL && mp3AnalyserR && mp3FreqL && mp3FreqR && mp3WaveL && mp3WaveR) {
                mp3AnalyserL.getFloatFrequencyData(mp3FreqL);
                mp3AnalyserR.getFloatFrequencyData(mp3FreqR);
                mp3AnalyserL.getFloatTimeDomainData(mp3WaveL);
                mp3AnalyserR.getFloatTimeDomainData(mp3WaveR);
                return {
                    freqL: mp3FreqL,
                    freqR: mp3FreqR,
                    waveL: mp3WaveL,
                    waveR: mp3WaveR,
                    sampleRate: (mp3AudioCtx && mp3AudioCtx.sampleRate) || 48000,
                    mode: 'mp3'
                };
            }
            return null;
        },
        getFmFft: () => {
            if (activeAudioMode === 'opus' && opusAnalyserL && opusAnalyserR) {
                const bL = new Uint8Array(opusAnalyserL.frequencyBinCount);
                const bR = new Uint8Array(opusAnalyserR.frequencyBinCount);
                opusAnalyserL.getByteFrequencyData(bL);
                opusAnalyserR.getByteFrequencyData(bR);
                return { freqL: bL, freqR: bR };
            }
            return null;
        },
        getFmWave: () => {
            if (activeAudioMode === 'opus' && opusAnalyserL && opusWaveBuf) {
                opusAnalyserL.getByteTimeDomainData(opusWaveBuf);
                return opusWaveBuf;
            }
            return null;
        }
    };

    // =========================================================================
    // COMPASS DIAL TICKS (PURE SVG DOM API — PRECISION DEGREE SCALE)
    // =========================================================================
    function buildCompassTicks() {
        const g = el('ng-dial-ticks');
        if (!g) return;
        const NS = 'http://www.w3.org/2000/svg';
        while (g.firstChild) g.removeChild(g.firstChild);

        const cardinals = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
        for (let deg = 0; deg < 360; deg += 5) {
            const rad = ((deg - 90) * Math.PI) / 180;
            const isCard = cardinals[deg] !== undefined;
            const isMajor = deg % 30 === 0;
            const isTen = deg % 10 === 0;
            const rOuter = 100;
            const rInner = isCard ? 88 : (isMajor ? 90 : (isTen ? 94 : 96.5));
            const line = document.createElementNS(NS, 'line');
            line.setAttribute('x1', (110 + rInner * Math.cos(rad)).toFixed(1));
            line.setAttribute('y1', (110 + rInner * Math.sin(rad)).toFixed(1));
            line.setAttribute('x2', (110 + rOuter * Math.cos(rad)).toFixed(1));
            line.setAttribute('y2', (110 + rOuter * Math.sin(rad)).toFixed(1));
            line.setAttribute('stroke', isCard ? '#00f0ff' : (isMajor ? 'rgba(0,240,255,0.68)' : (isTen ? 'rgba(126,162,199,0.42)' : 'rgba(126,162,199,0.22)')));
            line.setAttribute('stroke-width', isCard ? '1.9' : (isMajor ? '1.3' : '0.8'));
            g.appendChild(line);

            if (isMajor) {
                const txt = document.createElementNS(NS, 'text');
                const rLbl = isCard ? 79 : 80;
                txt.setAttribute('x', (110 + rLbl * Math.cos(rad)).toFixed(1));
                txt.setAttribute('y', (110 + rLbl * Math.sin(rad) + 3.2).toFixed(1));
                txt.setAttribute('text-anchor', 'middle');
                txt.setAttribute('fill', deg === 0 ? '#ffb830' : (isCard ? '#8beeff' : 'rgba(155,200,235,0.72)'));
                txt.setAttribute('font-size', isCard ? '10' : '7.5');
                txt.setAttribute('font-weight', isCard ? '800' : '700');
                txt.setAttribute('font-family', '"JetBrains Mono", Consolas, monospace');
                txt.textContent = isCard ? cardinals[deg] : String(deg);
                g.appendChild(txt);
            }
        }
    }

    function degToCompassDir(deg) {
        const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
        return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
    }

    // =========================================================================
    // CANVAS HELPERS & BROADCAST LAB S-METER + TWIN VERTICAL PLASMA VU
    // =========================================================================
    function syncCanvasDpr(canvas, ctx) {
        if (!canvas || !ctx) return null;
        const W = canvas.clientWidth;
        const H = canvas.clientHeight;
        if (!W || !H) return null;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const tw = Math.round(W * dpr);
        const th = Math.round(H * dpr);
        if (canvas.width !== tw || canvas.height !== th) {
            canvas.width = tw;
            canvas.height = th;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { W, H, dpr };
    }

    function convertSignalFromDbf(dbf, unit = signalUnit) {
        const val = Number.isFinite(dbf) ? dbf : 0;
        if (unit === 'dbuv') return val - 11.25;
        if (unit === 'dbm') return val - 120.0;
        return val;
    }

    function getSignalUnitLabel(unit = signalUnit) {
        if (unit === 'dbuv') return 'dBµV';
        if (unit === 'dbm') return 'dBm';
        return 'dBf';
    }

    function formatSignalValue(dbf, unit = signalUnit, decimals = 1) {
        return `${convertSignalFromDbf(dbf, unit).toFixed(decimals)} ${getSignalUnitLabel(unit)}`;
    }

    function formatSUnit(dbf) {
        const valDbf = Number.isFinite(dbf) ? dbf : 0;
        if (valDbf < 47.0) {
            const sUnit = Math.max(1, Math.min(9, Math.round(1 + (valDbf - 5.0) / 5.25)));
            return `S${sUnit}`;
        }
        const plusDb = Math.max(0, Math.round(valDbf - 47.0));
        return plusDb >= 2 ? `S9+${plusDb} dB` : 'S9';
    }

    function setSignalUnit(newUnit) {
        if (!['dbf', 'dbuv', 'dbm'].includes(newUnit)) return;
        signalUnit = newUnit;
        writeStorage('ng_smeter_unit', signalUnit);
        syncUnitPills();
        updateSMeterReadout();
    }

    function syncUnitPills() {
        document.querySelectorAll('#ng-smeter-units .ng-unit-pill').forEach((p) => {
            p.classList.toggle('active', p.getAttribute('data-unit') === signalUnit);
        });
        if (el('ng-set-unit')) el('ng-set-unit').value = signalUnit;
        if (window.NextGenSpectrum) window.NextGenSpectrum.setSignalUnit(signalUnit);
    }

    function updateSMeterReadout() {
        setText('ng-smeter-text', formatSignalValue(tunerState.sig, signalUnit, 1));
        setText('ng-smeter-sunit', formatSUnit(tunerState.sig));
    }

    function drawLinearSMeter(time) {
        const canvas = el('ng-smeter-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H, dpr } = metrics;

        const snap = (v) => Math.round(v * dpr) / dpr;
        const snapHalf = (v) => (Math.round(v * dpr - 0.5) + 0.5) / dpr;

        ctx.clearRect(0, 0, W, H);

        const targetDbf = Math.max(0, Math.min(100, Number.isFinite(tunerState.sig) ? tunerState.sig : 0));
        smeterSmoothDbf = smeterSmoothDbf * 0.78 + targetDbf * 0.22;

        if (smeterSmoothDbf >= smeterPeakDbf) {
            smeterPeakDbf = smeterSmoothDbf;
            smeterPeakHoldUntil = time + 1400;
        } else if (time > smeterPeakHoldUntil) {
            smeterPeakDbf = Math.max(smeterSmoothDbf, smeterPeakDbf - 0.35);
        }

        const padL = 6;
        const padR = 8;
        const usableW = Math.max(80, W - padL - padR);
        const compact = H < 44;

        const rulerGrad = ctx.createLinearGradient(padL, 0, padL + usableW, 0);
        rulerGrad.addColorStop(0, '#00f0ff');
        rulerGrad.addColorStop(0.47, '#28f78d');
        rulerGrad.addColorStop(0.75, '#ffb830');
        rulerGrad.addColorStop(1, '#ff3860');

        let barTop = snap(19);
        let barH = snap(17);

        if (!compact) {
            const sMarks = [
                { label: 'S1', dbf: 5 },
                { label: 'S3', dbf: 15.5 },
                { label: 'S5', dbf: 26 },
                { label: 'S7', dbf: 36.5 },
                { label: 'S9', dbf: 47 },
                { label: '+10', dbf: 57 },
                { label: '+20', dbf: 67 },
                { label: '+40', dbf: 83 },
                { label: '+60', dbf: 98 }
            ];
            ctx.font = '700 8.5px "JetBrains Mono", Consolas, monospace';
            ctx.textAlign = 'center';
            for (const m of sMarks) {
                const x = Math.round(padL + (m.dbf / 100) * usableW);
                ctx.fillStyle = m.dbf >= 67 ? '#ffb830' : (m.dbf === 47 ? '#28f78d' : '#cfe8ff');
                ctx.fillText(m.label, x, 8.5);
            }

            const upperY = snapHalf(15.5);
            ctx.strokeStyle = rulerGrad;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(padL, upperY);
            ctx.lineTo(padL + usableW, upperY);
            ctx.stroke();

            for (let d = 0; d <= 100; d += 2.5) {
                const x = snapHalf(padL + (d / 100) * usableW);
                const isMajor = (d % 10 === 0);
                ctx.strokeStyle = isMajor ? 'rgba(215, 242, 255, 0.88)' : 'rgba(145, 190, 230, 0.42)';
                ctx.beginPath();
                ctx.moveTo(x, upperY);
                ctx.lineTo(x, isMajor ? 10.5 : 13);
                ctx.stroke();
            }
        } else {
            barTop = snap(4);
            barH = snap(16);
        }

        // 34-Segment LED Bargraph (USN/WAM unified plasma gradient)
        const segCount = 34;
        const segGap = 2;
        const rawStep = (usableW + segGap) / segCount;
        const activeNorm = smeterSmoothDbf / 100;

        const smeterGrad = ctx.createLinearGradient(padL, 0, padL + usableW, 0);
        smeterGrad.addColorStop(0.00, '#00f0ff');
        smeterGrad.addColorStop(0.22, '#28f78d');
        smeterGrad.addColorStop(0.42, '#28f78d');
        smeterGrad.addColorStop(0.56, '#ffe600');
        smeterGrad.addColorStop(0.74, '#ffcf00');
        smeterGrad.addColorStop(0.88, '#ff3860');
        smeterGrad.addColorStop(1.00, '#ff3860');

        for (let i = 0; i < segCount; i++) {
            const segNorm = (i + 0.5) / segCount;
            const x0 = snap(padL + i * rawStep);
            const x1 = snap(padL + (i + 1) * rawStep - segGap);
            const sw = Math.max(2, x1 - x0);

            if (segNorm <= activeNorm) {
                ctx.fillStyle = smeterGrad;
                ctx.fillRect(x0, barTop, sw, barH);
                ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
                ctx.fillRect(x0, barTop, sw, Math.max(1, snap(1.5)));
            } else {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.075)';
                ctx.fillRect(x0, barTop, sw, barH);
            }
        }

        // White Peak-Hold Cursor
        if (smeterPeakDbf > 1.5) {
            const peakX = snap(padL + Math.max(0.005, Math.min(0.995, smeterPeakDbf / 100)) * usableW - 1);
            const peakW = Math.max(2, snap(2));
            ctx.fillStyle = '#030a18';
            ctx.fillRect(peakX - 1, barTop - 2, peakW + 2, barH + 4);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(peakX, barTop - 1, peakW, barH + 2);
        }

        // Lower Unit Scale Ruler
        const lowerY = snapHalf(compact ? 24.5 : 40.5);
        ctx.strokeStyle = rulerGrad;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, lowerY);
        ctx.lineTo(padL + usableW, lowerY);
        ctx.stroke();

        for (let d = 0; d <= 100; d += 2.5) {
            const x = snapHalf(padL + (d / 100) * usableW);
            const isMajor = (d % 20 === 0);
            const isMid = (d % 10 === 0);
            ctx.strokeStyle = isMajor ? 'rgba(215, 242, 255, 0.90)' : (isMid ? 'rgba(145, 190, 230, 0.55)' : 'rgba(145, 190, 230, 0.28)');
            ctx.beginPath();
            ctx.moveTo(x, lowerY);
            ctx.lineTo(x, lowerY + (isMajor ? 4.5 : (isMid ? 3 : 1.8)));
            ctx.stroke();
        }

        ctx.font = '700 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#cbe7ff';
        const dbfStops = [0, 20, 40, 60, 80, 100];
        dbfStops.forEach((dStop, idx) => {
            const x = Math.round(padL + (dStop / 100) * usableW);
            const conv = Math.round(convertSignalFromDbf(dStop, signalUnit));
            const label = idx === dbfStops.length - 1 ? `${conv} ${getSignalUnitLabel(signalUnit)}` : String(conv);
            if (idx === 0) ctx.textAlign = 'left';
            else if (idx === dbfStops.length - 1) ctx.textAlign = 'right';
            else ctx.textAlign = 'center';
            ctx.fillText(label, idx === 0 ? x - 1 : (idx === dbfStops.length - 1 ? x + 4 : x), Math.min(H - 1.5, compact ? 34.5 : 53.5));
        });
    }

    function drawPlasmaVuMeters() {
        const canvas = el('ng-vu-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H, dpr } = metrics;
        const snap = (v) => Math.round(v * dpr) / dpr;

        ctx.clearRect(0, 0, W, H);

        fmVuState.smoothL = rawVuL >= fmVuState.smoothL ? fmVuState.smoothL * 0.45 + rawVuL * 0.55 : fmVuState.smoothL * 0.84 + rawVuL * 0.16;
        fmVuState.smoothR = rawVuR >= fmVuState.smoothR ? fmVuState.smoothR * 0.45 + rawVuR * 0.55 : fmVuState.smoothR * 0.84 + rawVuR * 0.16;
        fmVuState.peakL = Math.max(fmVuState.smoothL, fmVuState.peakL - 0.0045);
        fmVuState.peakR = Math.max(fmVuState.smoothR, fmVuState.peakR - 0.0045);

        const padTop = snap(6);
        const padBot = snap(6);
        const yTopBound = padTop;
        const yBotBound = snap(H - padBot);
        const spanPhys = Math.max(40, Math.round((yBotBound - yTopBound) * dpr));
        const gapPx = Math.max(1, Math.round(2 * dpr));
        const stepPx = Math.max(gapPx + Math.max(2, Math.round(2 * dpr)), Math.round(6.2 * dpr));
        const segments = Math.max(18, Math.floor((spanPhys + gapPx) / stepPx));
        const segPx = stepPx - gapPx;
        const totalPhys = segments * stepPx - gapPx;
        const botPhys = Math.round(yBotBound * dpr) - Math.floor((spanPhys - totalPhys) / 2);
        const topPhys = botPhys - totalPhys;
        const yTop = topPhys / dpr;
        const yBot = botPhys / dpr;

        const leftX = snap(5);
        const barW = snap(Math.max(16, Math.min(24, Math.floor((W - 36) / 2))));
        const rightX = snap(W - leftX - barW);
        const segH = segPx / dpr;
        const specH = 1 / dpr;

        const vuGrad = ctx.createLinearGradient(0, yBot, 0, yTop);
        vuGrad.addColorStop(0.00, '#00f0ff');
        vuGrad.addColorStop(0.24, '#28f78d');
        vuGrad.addColorStop(0.44, '#28f78d');
        vuGrad.addColorStop(0.60, '#ffe600');
        vuGrad.addColorStop(0.76, '#ffcf00');
        vuGrad.addColorStop(0.88, '#ff3860');
        vuGrad.addColorStop(1.00, '#ff3860');

        const drawSeg = (x, y, lit) => {
            if (lit) {
                ctx.fillStyle = vuGrad;
                ctx.fillRect(x, y, barW, segH);
                if (segPx >= 3) {
                    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
                    ctx.fillRect(x, y, barW, specH);
                }
            } else {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
                ctx.fillRect(x, y, barW, segH);
            }
        };

        for (let i = 0; i < segments; i++) {
            const norm = (i + 1) / segments;
            const y = (botPhys - (i + 1) * stepPx + gapPx) / dpr;
            drawSeg(leftX, y, norm <= fmVuState.smoothL);
            drawSeg(rightX, y, norm <= fmVuState.smoothR);
        }

        // Peak-hold markers
        const peakH = Math.max(1 / dpr, snap(2));
        if (fmVuState.peakL > 0.01) {
            const peakYL = Math.max(yTop, Math.min(yBot - peakH, snap(yBot - Math.max(0, Math.min(1, fmVuState.peakL)) * (yBot - yTop))));
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(leftX, peakYL, barW, peakH);
        }
        if (fmVuState.peakR > 0.01) {
            const peakYR = Math.max(yTop, Math.min(yBot - peakH, snap(yBot - Math.max(0, Math.min(1, fmVuState.peakR)) * (yBot - yTop))));
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(rightX, peakYR, barW, peakH);
        }

        ctx.font = '700 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#8cb4d8';
        ctx.textAlign = 'center';
        const scaleMarks = [
            { label: '+3', pos: 0.95 },
            { label: '0', pos: 0.82 },
            { label: '-6', pos: 0.66 },
            { label: '-12', pos: 0.50 },
            { label: '-24', pos: 0.30 },
            { label: '-40', pos: 0.12 }
        ];
        const centerX = Math.round(W / 2);
        for (const m of scaleMarks) {
            const y = Math.round(yBot - m.pos * (yBot - yTop) + 3);
            ctx.fillText(m.label, centerX, y);
        }
    }

    function animationLoop(time) {
        if (currentView === 'view-fm') {
            drawLinearSMeter(time);
            drawPlasmaVuMeters();
            if (window.NextGenSpectrum && typeof window.NextGenSpectrum.drawFrame === 'function') {
                window.NextGenSpectrum.drawFrame(time);
            }
        } else if (currentView === 'view-dab') {
            if (window.NextGenDab && typeof window.NextGenDab.drawFrame === 'function') {
                window.NextGenDab.drawFrame(time);
            }
        }
        window.requestAnimationFrame(animationLoop);
    }

    // =========================================================================
    // SCREEN WAKE LOCK (NATIVE API + OFFLINE BASE64 MUTED MP4 FALLBACK FOR LAN HTTP)
    // =========================================================================
    function initScreenWakeLock() {
        const WAKE_MP4_URI = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAJ0bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAgB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAGcbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAD6AAAB9BVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABR21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAQdzdGJsAAAAg3N0c2QAAAAAAAAAAQAAAHNhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAHWF2Y0MBQsAK/+EABmdCwAr7iAEABGjOOIAAAAAYc3R0cwAAAAAAAAABAAAAAgAAA+gAAAAYc3RzcwAAAAAAAAACAAAAAQAAAAIAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAIAAAABAAAAHHN0c3oAAAAAAAAAAAAAAAIAAAGKAAABigAAABRzdGNvAAAAAAAAAAEAAAKcAAADHG1kYXQAAAGGZYiECGgQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAAAABhmWIggIaEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
        let wakeSentinel = null;
        let wakeVideo = null;
        let wakeVideoStarting = false;

        const getOrCreateWakeVideo = () => {
            if (wakeVideo) return wakeVideo;
            const v = document.createElement('video');
            v.muted = true;
            v.loop = true;
            v.playsInline = true;
            v.disablePictureInPicture = true;
            v.tabIndex = -1;
            v.setAttribute('muted', '');
            v.setAttribute('loop', '');
            v.setAttribute('playsinline', '');
            v.setAttribute('webkit-playsinline', '');
            v.setAttribute('aria-hidden', 'true');
            v.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0.001;pointer-events:none;z-index:-1;';
            v.src = WAKE_MP4_URI;
            (document.body || document.documentElement).appendChild(v);
            wakeVideo = v;
            return v;
        };

        const ensureWakeLock = async () => {
            if (document.visibilityState === 'hidden') return;
            if ('wakeLock' in navigator && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
                if (wakeSentinel && !wakeSentinel.released) return;
                try {
                    wakeSentinel = await navigator.wakeLock.request('screen');
                    if (wakeSentinel && typeof wakeSentinel.addEventListener === 'function') {
                        wakeSentinel.addEventListener('release', () => { wakeSentinel = null; });
                    }
                    return;
                } catch (err) {
                    wakeSentinel = null;
                }
            }
            const v = getOrCreateWakeVideo();
            if (!v.paused || wakeVideoStarting) return;
            wakeVideoStarting = true;
            try {
                const p = v.play();
                if (p && typeof p.then === 'function') await p;
            } catch (e) {
            } finally {
                wakeVideoStarting = false;
            }
        };

        const onWakeEvent = () => { if (document.visibilityState !== 'hidden') ensureWakeLock(); };
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ensureWakeLock(); });
        window.addEventListener('pageshow', onWakeEvent);
        window.addEventListener('focus', onWakeEvent);
        ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((evt) => {
            document.addEventListener(evt, onWakeEvent, { passive: true, capture: true });
        });
        ensureWakeLock();
    }

    // =========================================================================
    // AUDIO PLAYER (AUTO = WEBCODECS OPUS ON LOCALHOST/HTTPS, MP3 FALLBACK ON LAN)
    // =========================================================================
    function getCurrentVolume() {
        const v = Number(el('ng-vol-slider') ? el('ng-vol-slider').value : 85);
        return Math.max(0, Math.min(1, Number.isFinite(v) ? v / 100 : 0.85));
    }

    function updateAudioUi() {
        const fmPlaying = Boolean(activeAudioMode);
        const dabPlaying = Boolean(window.NextGenDab && window.NextGenDab.isPlaying && window.NextGenDab.isPlaying());

        const btn = el('ng-audio-btn');
        if (btn) btn.classList.toggle('playing', fmPlaying);
        setText('ng-audio-icon', fmPlaying ? '■' : '▶');
        setText('ng-audio-txt', fmPlaying ? i18n().t('audio_stop') : i18n().t('audio_live'));

        let badge = preferredAudioMode.toUpperCase();
        if (activeAudioMode === 'opus') badge = `OPUS ${serverOpusBitrate}k`;
        else if (activeAudioMode === 'mp3') badge = 'MP3 HTTP';
        else if (preferredAudioMode === 'auto') badge = `OPUS ${serverOpusBitrate}k`;
        setText('ng-codec-badge', badge);
    }

    function closeOpusContext() {
        opusDecoderActive = false;
        opusBackend = '';
        // Keep wasmOpusDecoder pre-compiled in memory and simply reset its state for instant next Play
        if (wasmOpusDecoder && wasmOpusReady) {
            try { if (typeof wasmOpusDecoder.reset === 'function') wasmOpusDecoder.reset(); } catch (e) {}
        }
        if (opusDecoder) { try { opusDecoder.close(); } catch (e) {} opusDecoder = null; }
        if (opusAudioCtx) { try { opusAudioCtx.close(); } catch (e) {} opusAudioCtx = null; }
        opusGainNode = null;
        opusAnalyserL = null;
        opusAnalyserR = null;
        opusFreqL = null;
        opusFreqR = null;
        opusWaveBuf = null;
        opusWaveL = null;
        opusWaveR = null;
        opusNextPlayTime = 0;
        opusPacketIndex = 0;
        opusBytesCount = 0;
        opusLastMeterMs = 0;
        const badge = el('ng-codec-badge');
        if (badge) {
            badge.style.color = '';
            badge.style.borderColor = '';
        }
    }

    function closeMp3Analyser() {
        if (mp3MediaSource) { try { mp3MediaSource.disconnect(); } catch (e) {} mp3MediaSource = null; }
        if (mp3AudioCtx) { try { mp3AudioCtx.close(); } catch (e) {} mp3AudioCtx = null; }
        mp3AnalyserL = null;
        mp3AnalyserR = null;
        mp3FreqL = null;
        mp3FreqR = null;
        mp3WaveL = null;
        mp3WaveR = null;
    }

    function stopAudio(silent = false) {
        if (activeAudioMode === 'mp3' && mp3AudioEl) {
            try { mp3AudioEl.pause(); mp3AudioEl.removeAttribute('src'); mp3AudioEl.load(); } catch (e) {}
            mp3AudioEl = null;
            closeMp3Analyser();
        }
        if (activeAudioMode === 'opus') {
            if (ws && ws.readyState === WebSocket.OPEN) {
                try { ws.send(JSON.stringify({ type: 'opus_stop' })); } catch (e) {}
            }
            closeOpusContext();
        }
        activeAudioMode = '';
        updateAudioUi();
        if (!silent) showToast(i18n().t('status_audio_stopped'), 'info', 1600);
    }

    function scheduleDecodedPcm(planes, sampleRate, frames) {
        if (!opusAudioCtx || !opusGainNode || activeAudioMode !== 'opus' || !planes || !planes.length || frames <= 0) return;
        try {
            const sr = sampleRate || 48000;
            const buf = opusAudioCtx.createBuffer(2, frames, sr);
            const chL = buf.getChannelData(0);
            const chR = buf.getChannelData(1);
            if (planes.length >= 2) {
                chL.set(planes[0].subarray(0, frames));
                chR.set(planes[1].subarray(0, frames));
            } else {
                chL.set(planes[0].subarray(0, frames));
                chR.set(planes[0].subarray(0, frames));
            }

            if (window.FMNoiseDSP && typeof window.FMNoiseDSP.processStereo === 'function') {
                window.FMNoiseDSP.processStereo(chL, chR, sr);
            }

            const src = opusAudioCtx.createBufferSource();
            src.buffer = buf;
            src.connect(opusGainNode);

            const now = opusAudioCtx.currentTime;
            // Drop excess catch-up bursts so glass-to-glass latency stays ultra-low (~80-120 ms)
            if (opusNextPlayTime > now + 0.30) {
                return;
            }
            if (opusNextPlayTime === 0 || opusNextPlayTime < now + 0.005) {
                opusNextPlayTime = now + 0.06;
            }
            src.start(opusNextPlayTime);
            opusNextPlayTime += buf.duration;
        } catch (e) {}
    }

    function handleDecodedOpusFrame(audioData) {
        try {
            if (!opusAudioCtx || !opusGainNode || activeAudioMode !== 'opus') return;
            const ch = audioData.numberOfChannels || 2;
            const frames = audioData.numberOfFrames || 0;
            const sr = audioData.sampleRate || 48000;
            if (frames <= 0) return;

            const chL = new Float32Array(frames);
            const chR = new Float32Array(frames);
            const fmt = String(audioData.format || '');
            if (fmt.endsWith('-planar')) {
                audioData.copyTo(chL, { planeIndex: 0, format: 'f32-planar' });
                if (ch >= 2) audioData.copyTo(chR, { planeIndex: 1, format: 'f32-planar' });
                else chR.set(chL);
            } else {
                const inter = new Float32Array(frames * ch);
                audioData.copyTo(inter, { planeIndex: 0, format: 'f32' });
                for (let i = 0; i < frames; i++) {
                    chL[i] = inter[i * ch];
                    chR[i] = ch >= 2 ? inter[i * ch + 1] : chL[i];
                }
            }

            scheduleDecodedPcm([chL, chR], sr, frames);
        } catch (e) {
        } finally {
            try { audioData.close(); } catch (e) {}
        }
    }

    async function configureWebCodecsOpus(opusHeadBytes) {
        try {
            const cfg = { codec: 'opus', sampleRate: 48000, numberOfChannels: 2, description: opusHeadBytes };
            const sup = await window.AudioDecoder.isConfigSupported(cfg);
            if (!sup || !sup.supported) {
                if (canUseWasmOpus()) {
                    await initWasmOpusDecoder();
                    return;
                }
                if (preferredAudioMode === 'auto') {
                    stopAudio(true);
                    startMp3Fallback(true);
                } else {
                    showToast('Browser does not support Opus — switch to AUTO or MP3 HTTP in Settings.', 'warn', 3600);
                    stopAudio(true);
                }
                return;
            }
            if (activeAudioMode !== 'opus') return;
            if (opusDecoder) { try { opusDecoder.close(); } catch (e) {} }
            opusDecoder = new window.AudioDecoder({
                output: handleDecodedOpusFrame,
                error: (err) => { showToast(`Opus error: ${err.message}`, 'error', 3000); }
            });
            opusDecoder.configure(cfg);
            opusDecoderActive = true;
            updateAudioUi();
            showToast(i18n().t('status_audio_playing_opus'), 'info', 2200);
        } catch (err) {
            if (canUseWasmOpus()) {
                await initWasmOpusDecoder();
                return;
            }
            showToast(`Opus init failed: ${err.message}`, 'error', 3000);
            stopAudio(true);
        }
    }

    function canUseWasmOpus() {
        return Boolean(
            window['opus-decoder'] &&
            typeof window['opus-decoder'].OpusDecoder === 'function' &&
            typeof window.WebAssembly === 'object'
        );
    }

    let wasmOpusInitPromise = null;

    function prewarmWasmOpusDecoder() {
        if (!canUseWasmOpus()) return Promise.resolve(false);
        if (wasmOpusDecoder && wasmOpusReady) return Promise.resolve(true);
        if (wasmOpusInitPromise) return wasmOpusInitPromise;
        wasmOpusInitPromise = (async () => {
            try {
                const dec = new window['opus-decoder'].OpusDecoder({
                    channels: 2,
                    preSkip: 312,
                    sampleRate: 48000,
                    forceStereo: false,
                    streamCount: 1,
                    coupledStreamCount: 1,
                    channelMappingTable: [0, 1]
                });
                wasmOpusDecoder = dec;
                await Promise.resolve(dec.ready);
                wasmOpusReady = true;
                return true;
            } catch (err) {
                wasmOpusDecoder = null;
                wasmOpusReady = false;
                return false;
            } finally {
                wasmOpusInitPromise = null;
            }
        })();
        return wasmOpusInitPromise;
    }

    async function initWasmOpusDecoder() {
        const ok = await prewarmWasmOpusDecoder();
        if (!ok || activeAudioMode !== 'opus') return false;
        try { if (wasmOpusDecoder && typeof wasmOpusDecoder.reset === 'function') wasmOpusDecoder.reset(); } catch (e) {}
        opusBackend = 'wasm';
        opusDecoderActive = true;
        updateAudioUi();
        showToast(i18n().t('status_audio_playing_opus'), 'info', 2200);
        return true;
    }

    function handleBinaryOpus(arrayBuf) {
        if (activeAudioMode !== 'opus' || !arrayBuf || arrayBuf.byteLength < 1) return;
        const u8 = new Uint8Array(arrayBuf);

        // Live Opus bitrate readout on codec badge
        opusBytesCount += u8.byteLength;
        const nowMs = performance.now();
        if (opusLastMeterMs === 0) opusLastMeterMs = nowMs;
        if (nowMs - opusLastMeterMs >= 1000) {
            const kbps = Math.round((opusBytesCount * 8) / ((nowMs - opusLastMeterMs) / 1000) / 1000);
            const badge = el('ng-codec-badge');
            if (badge && kbps > 10) {
                badge.textContent = `OPUS ${kbps}k`;
                badge.style.color = '#28f78d';
                badge.style.borderColor = 'rgba(40, 247, 141, 0.55)';
            }
            opusBytesCount = 0;
            opusLastMeterMs = nowMs;
        }

        // Handle Ogg Opus header packets ('OpusHead' / 'OpusTags')
        if (u8.length >= 8 && u8[0] === 0x4F && u8[1] === 0x70 && u8[2] === 0x75 && u8[3] === 0x73) {
            if (u8[4] === 0x48) {
                opusNextPlayTime = 0;
                if (opusBackend === 'webcodecs') {
                    configureWebCodecsOpus(u8);
                }
            }
            return;
        }

        // 1. Decode via local self-hosted WASM OpusDecoder (works on plain public HTTP, LAN HTTP & mobile)
        if (opusBackend === 'wasm' && wasmOpusDecoder && wasmOpusReady) {
            try {
                const out = wasmOpusDecoder.decodeFrame(u8);
                if (out && out.samplesDecoded > 0 && out.channelData) {
                    scheduleDecodedPcm(out.channelData, out.sampleRate || 48000, out.samplesDecoded);
                }
            } catch (e) {}
            return;
        }

        // 2. Decode via native WebCodecs AudioDecoder (localhost / HTTPS)
        if (opusBackend === 'webcodecs' && opusDecoderActive && opusDecoder && opusDecoder.state === 'configured') {
            try {
                const chunk = new window.EncodedAudioChunk({
                    type: 'key',
                    timestamp: opusPacketIndex * 20000,
                    duration: 20000,
                    data: u8
                });
                opusPacketIndex += 1;
                opusDecoder.decode(chunk);
            } catch (e) {}
        }
    }

    async function startMp3Fallback(wasAutoFallback = false) {
        activeAudioMode = 'mp3';
        updateAudioUi();
        const a = new Audio();
        a.preload = 'none';
        a.crossOrigin = 'anonymous';
        a.volume = getCurrentVolume();
        a.src = `/api/audio/mp3?_t=${Date.now()}`;
        mp3AudioEl = a;

        // Attach optional real-time WebAudio stereo analyser for Audio FFT & Phase Goniometer
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
                mp3AudioCtx = new AudioCtx();
                mp3MediaSource = mp3AudioCtx.createMediaElementSource(a);
                const splitter = mp3AudioCtx.createChannelSplitter(2);
                mp3AnalyserL = mp3AudioCtx.createAnalyser();
                mp3AnalyserR = mp3AudioCtx.createAnalyser();
                mp3AnalyserL.fftSize = 2048;
                mp3AnalyserR.fftSize = 2048;
                mp3AnalyserL.smoothingTimeConstant = 0.78;
                mp3AnalyserR.smoothingTimeConstant = 0.78;
                mp3FreqL = new Float32Array(mp3AnalyserL.frequencyBinCount);
                mp3FreqR = new Float32Array(mp3AnalyserR.frequencyBinCount);
                mp3WaveL = new Float32Array(mp3AnalyserL.fftSize);
                mp3WaveR = new Float32Array(mp3AnalyserR.fftSize);
                mp3MediaSource.connect(splitter);
                splitter.connect(mp3AnalyserL, 0);
                splitter.connect(mp3AnalyserR, 1);
                mp3MediaSource.connect(mp3AudioCtx.destination);
                try { mp3AudioCtx.resume(); } catch (e) {}
            }
        } catch (e) {
            closeMp3Analyser();
        }

        a.addEventListener('playing', () => {
            if (mp3AudioEl !== a) return;
            showToast(wasAutoFallback ? i18n().t('status_audio_fallback_mp3') : i18n().t('status_audio_playing_mp3'), 'info', 2400);
        });
        a.addEventListener('error', () => {
            if (mp3AudioEl === a) {
                showToast('MP3 stream unavailable (check audio device & ffmpeg in config).', 'error', 3600);
                stopAudio(true);
            }
        });
        try {
            await a.play();
        } catch (err) {
            showToast(`Audio play error: ${err.message}`, 'error', 3000);
            stopAudio(true);
        }
    }

    let webCodecsOpusSupported = null;

    async function canUseWebCodecsOpus() {
        if (typeof window.AudioDecoder !== 'function' || typeof window.EncodedAudioChunk !== 'function') {
            webCodecsOpusSupported = false;
            return false;
        }
        try {
            const sup = await window.AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
            webCodecsOpusSupported = Boolean(sup && sup.supported);
            return webCodecsOpusSupported;
        } catch (e) {
            webCodecsOpusSupported = false;
            return false;
        }
    }

    async function startAudio() {
        stopAudio(true);
        if (window.NextGenDab && typeof window.NextGenDab.stopAudio === 'function') {
            window.NextGenDab.stopAudio(true);
        }

        const wsOpen = Boolean(ws && ws.readyState === WebSocket.OPEN);
        const wasmOk = canUseWasmOpus();
        const webCodecsOk = (webCodecsOpusSupported === null)
            ? Boolean(typeof window.AudioDecoder === 'function' && typeof window.EncodedAudioChunk === 'function')
            : webCodecsOpusSupported;
        const canOpus = wsOpen && (webCodecsOk || wasmOk);

        let chosen = preferredAudioMode;
        if (chosen === 'auto') {
            chosen = canOpus ? 'opus' : 'mp3';
        }

        if (chosen === 'mp3') {
            await startMp3Fallback(preferredAudioMode === 'auto');
            return;
        }

        if (!wsOpen) {
            showToast('WebSocket offline — falling back to MP3 HTTP.', 'warn', 2600);
            await startMp3Fallback(true);
            return;
        }

        if (!webCodecsOk && !wasmOk) {
            showToast('Opus decoder unavailable — falling back to MP3 HTTP.', 'warn', 3200);
            await startMp3Fallback(true);
            return;
        }

        activeAudioMode = 'opus';
        opusPacketIndex = 0;
        opusBytesCount = 0;
        opusLastMeterMs = performance.now();
        opusBackend = webCodecsOk ? 'webcodecs' : 'wasm';
        updateAudioUi();

        // Create & resume AudioContext synchronously inside the click gesture (strict Firefox & Safari policy)
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
            try {
                opusAudioCtx = new AudioCtx({ sampleRate: 48000 });
            } catch (e) {
                opusAudioCtx = new AudioCtx();
            }
            opusGainNode = opusAudioCtx.createGain();
            opusGainNode.gain.value = getCurrentVolume();

            const splitter = opusAudioCtx.createChannelSplitter(2);
            opusAnalyserL = opusAudioCtx.createAnalyser();
            opusAnalyserR = opusAudioCtx.createAnalyser();
            opusAnalyserL.fftSize = 2048;
            opusAnalyserR.fftSize = 2048;
            opusAnalyserL.smoothingTimeConstant = 0.78;
            opusAnalyserR.smoothingTimeConstant = 0.78;
            opusFreqL = new Float32Array(opusAnalyserL.frequencyBinCount);
            opusFreqR = new Float32Array(opusAnalyserR.frequencyBinCount);
            opusWaveBuf = new Uint8Array(opusAnalyserL.fftSize);
            opusWaveL = new Float32Array(opusAnalyserL.fftSize);
            opusWaveR = new Float32Array(opusAnalyserR.fftSize);

            opusGainNode.connect(splitter);
            splitter.connect(opusAnalyserL, 0);
            splitter.connect(opusAnalyserR, 1);
            opusGainNode.connect(opusAudioCtx.destination);

            try { opusAudioCtx.resume(); } catch (e) {}
        }

        if (opusBackend === 'wasm') {
            const ok = await initWasmOpusDecoder();
            if (!ok) {
                showToast('WASM Opus init failed — falling back to MP3 HTTP.', 'warn', 3000);
                stopAudio(true);
                await startMp3Fallback(true);
                return;
            }
        }

        if (ws && ws.readyState === WebSocket.OPEN && activeAudioMode === 'opus') {
            ws.send(JSON.stringify({ type: 'opus_start' }));
        }
    }

    // =========================================================================
    // LEVEL OFFSET & SMART DIRECT INLINE FREQUENCY ENTRY
    // =========================================================================
    function normalizeOffsetDisplay(raw) {
        const num = parseFloat(String(raw || '').trim());
        if (isNaN(num)) return '-7.5';
        const rounded = Number(Math.max(-48.0, Math.min(15.0, num)).toFixed(1));
        if (rounded === 0) return '0';
        return rounded > 0 ? `+${rounded}` : `${rounded}`;
    }

    function updateLevelOffsetUI() {
        const norm = normalizeOffsetDisplay(tunerState.offset);
        tunerState.offset = norm;
        let matchedPreset = false;
        document.querySelectorAll('#ng-offset-track .ng-offset-btn').forEach((btn) => {
            const isMatch = btn.getAttribute('data-offset') === norm;
            btn.classList.toggle('active', isMatch);
            if (isMatch) matchedPreset = true;
        });
        const customEl = el('ng-offset-custom');
        if (customEl) customEl.textContent = matchedPreset ? '' : `${norm} dB`;
    }

    function setLevelOffsetDb(dbFloat) {
        const clampedDb = Number(Math.max(-48.0, Math.min(15.0, dbFloat)).toFixed(1));
        const tenths = Math.round(clampedDb * 10);
        tunerState.offset = normalizeOffsetDisplay(clampedDb);
        updateLevelOffsetUI();
        sendTunerCmd(`O${tenths}`);
    }

    function parseSmartFrequency(rawStr) {
        if (!rawStr) return NaN;
        const s = String(rawStr).trim().replace(',', '.');
        if (!s) return NaN;
        if (s.includes('.')) {
            const val = parseFloat(s);
            return (val >= 64.0 && val <= 108.5) ? val : NaN;
        }
        const digits = s.replace(/\D/g, '');
        if (!digits) return NaN;
        const n = parseInt(digits, 10);
        const len = digits.length;
        if (len === 2 && n >= 64 && n <= 99) return n;
        if (len === 3) {
            if (n >= 100 && n <= 108) return n;
            if (n >= 640 && n <= 999) return n / 10.0;
        } else if (len === 4) {
            if (n >= 1000 && n <= 1085) return n / 10.0;
            if (n >= 6400 && n <= 9999) return n / 100.0;
        } else if (len === 5) {
            if (n >= 10000 && n <= 10850) return n / 100.0;
            if (n >= 64000 && n <= 99999) return n / 1000.0;
        } else if (len === 6 && n >= 100000 && n <= 108500) {
            return n / 1000.0;
        }
        return NaN;
    }

    function formatFreqBufferDisplay(buf) {
        if (!buf) return '___._';
        if (buf.includes('.')) return buf;
        if (buf.startsWith('1')) return buf.length > 3 ? `${buf.slice(0, 3)}.${buf.slice(3, 5)}` : buf;
        if (/^[6-9]/.test(buf)) return buf.length > 2 ? `${buf.slice(0, 2)}.${buf.slice(2, 4)}` : buf;
        return buf;
    }

    function normalizeFreqBufferInput(rawVal) {
        const s = String(rawVal || '').replace(/,/g, '.').replace(/[^0-9.]/g, '');
        let digits = 0;
        let out = '';
        for (const ch of s) {
            if (ch === '.') {
                if (out.length > 0 && !out.includes('.')) out += '.';
            } else if (digits < 6) {
                out += ch;
                digits++;
            }
        }
        return out;
    }

    function getFreqAutoCommitDelay(buf, preferMobile = false) {
        if (!buf) return preferMobile ? 4500 : 3000;
        const cand = parseSmartFrequency(buf);
        const hasDec = buf.includes('.') ? buf.split('.')[1].length >= 1 : (buf.startsWith('1') ? buf.length >= 4 : buf.length >= 3);
        if (isNaN(cand)) return preferMobile ? 3200 : 2500;
        if (preferMobile) return hasDec ? 1300 : 2200;
        return hasDec ? 750 : 1600;
    }

    function renderFreqEditState() {
        const freqEl = el('ng-freq');
        const freqBox = el('ng-freq-box');
        if (freqBox) freqBox.classList.toggle('editing', isTypingFreq);
        if (freqEl && isTypingFreq) freqEl.textContent = formatFreqBufferDisplay(freqInputBuffer);
    }

    function clearFreqMobileInput() {
        const inp = el('ng-freq-mobile-input');
        if (!inp) return;
        inp.value = '';
        if (document.activeElement === inp) {
            try { inp.blur(); } catch (e) {}
        }
    }

    function scheduleFreqAutoCommit(delayMs) {
        if (freqInputTimer) clearTimeout(freqInputTimer);
        freqInputTimer = setTimeout(() => {
            if (!isTypingFreq) return;
            if (freqInputBuffer && !isNaN(parseSmartFrequency(freqInputBuffer))) commitDirectFreqEntry();
            else cancelDirectFreqEntry();
        }, delayMs);
    }

    function cancelDirectFreqEntry() {
        if (freqInputTimer) { clearTimeout(freqInputTimer); freqInputTimer = null; }
        isTypingFreq = false;
        freqInputBuffer = '';
        if (el('ng-freq-box')) el('ng-freq-box').classList.remove('editing');
        clearFreqMobileInput();
        setText('ng-freq', tunerState.freq.toFixed(2));
    }

    function commitDirectFreqEntry() {
        if (freqInputTimer) { clearTimeout(freqInputTimer); freqInputTimer = null; }
        const raw = freqInputBuffer;
        isTypingFreq = false;
        freqInputBuffer = '';
        if (el('ng-freq-box')) el('ng-freq-box').classList.remove('editing');
        clearFreqMobileInput();
        const parsed = parseSmartFrequency(raw);
        if (!isNaN(parsed)) sendTuneMhz(parsed);
        else setText('ng-freq', tunerState.freq.toFixed(2));
    }

    function stepFrequency100kHz(direction) {
        const curr10k = Math.round((Number.isFinite(tunerState.freq) ? tunerState.freq : 87.5) * 100);
        const next10k = direction > 0
            ? (Math.floor(curr10k / 10) * 10 + 10)
            : (Math.ceil(curr10k / 10) * 10 - 10);
        sendTuneMhz(next10k / 100);
    }

    function stepFrequency10kHz(direction) {
        const curr10k = Math.round((Number.isFinite(tunerState.freq) ? tunerState.freq : 87.5) * 100);
        const next10k = curr10k + (direction > 0 ? 1 : -1);
        sendTuneMhz(next10k / 100);
    }

    // =========================================================================
    // HERO DYNAMIC ALIGNMENT (EXACT ORIGINAL syncAudioBtnAlignment)
    // =========================================================================
    function syncAudioBtnAlignment() {
        const btn = el('ng-audio-btn');
        const heroCenter = btn ? btn.closest('.ng-hero-center') : null;
        const bwEl = el('ng-bw-select');
        const artistSlotEl = el('ng-artist-slot');
        const artistFrameEl = el('ng-artist-frame');
        const freqValEl = el('ng-freq');
        const rtEl = el('ng-rt');
        if (!btn || !heroCenter || !bwEl) return;

        if (window.innerWidth <= 1280 || document.body.classList.contains('ng-mobile-simple')) {
            btn.style.left = '';
            if (artistSlotEl) {
                artistSlotEl.style.left = '';
                artistSlotEl.style.width = '';
            }
            if (artistFrameEl) {
                artistFrameEl.style.width = '';
                artistFrameEl.style.height = '';
            }
            return;
        }

        const centerRect = heroCenter.getBoundingClientRect();
        const bwRect = bwEl.getBoundingClientRect();
        if (centerRect.width <= 0 || bwRect.width <= 0) return;

        const btnLeftLocal = Math.max(12, Math.round(bwRect.left - centerRect.left));
        btn.style.left = `${btnLeftLocal}px`;

        if (artistSlotEl && artistFrameEl && freqValEl) {
            const btnRect = btn.getBoundingClientRect();
            const freqRect = freqValEl.getBoundingClientRect();
            const rtRect = rtEl ? rtEl.getBoundingClientRect() : null;
            const availLeft = Math.round(btnRect.right - centerRect.left) + 8;
            const availRight = Math.round(freqRect.left - centerRect.left) - 10;
            const availW = availRight - availLeft;
            const availH = rtRect ? Math.round(rtRect.top - centerRect.top) - 6 : 114;

            if (availW >= 72) {
                artistSlotEl.style.left = `${availLeft}px`;
                artistSlotEl.style.width = `${availW}px`;
                const frameH = Math.max(52, Math.min(96, availH - 32));
                const frameW = Math.max(56, Math.min(availW - 6, Math.round(frameH * 1.28)));
                artistFrameEl.style.width = `${frameW}px`;
                artistFrameEl.style.height = `${frameH}px`;
            }
        }
    }

    // =========================================================================
    // RENDERING LIVE TELEMETRY & HARDWARE CONTROLS
    // =========================================================================
    function renderAlertBar(tuner) {
        const bar = el('ng-alert-bar');
        if (!bar) return;
        if (tuner && tuner.connectionError) {
            bar.hidden = false;
            bar.classList.add('is-error');
            setText('ng-alert-text', tuner.connectionError);
            setText('ng-alert-meta', `${tuner.mode || 'offline'} | ${tuner.status || 'offline'}`);
        } else {
            bar.hidden = true;
            bar.classList.remove('is-error');
        }
    }

    function renderStereoAndRdsIndicators() {
        const stInd = el('ng-ind-stereo');
        if (stInd) {
            stInd.classList.remove('is-stereo', 'is-mono', 'is-forced-mono');
            if (tunerState.stForced) {
                stInd.classList.add('is-forced-mono');
                stInd.title = 'Reception mode: Forced Mono (B1)';
            } else if (tunerState.st) {
                stInd.classList.add('is-stereo');
                stInd.title = 'Reception mode: Stereo Locked';
            } else {
                stInd.classList.add('is-mono');
                stInd.title = 'Reception mode: Mono';
            }
        }
        const rdsInd = el('ng-ind-rds');
        if (rdsInd) {
            rdsInd.classList.toggle('is-active', Boolean(tunerState.rds));
            rdsInd.title = tunerState.rds ? 'RDS (Radio Data System): Locked' : 'RDS (Radio Data System): Inactive';
        }
    }

    function renderBwAndAttReadouts() {
        const isAutoBw = String(tunerState.bw) === '0';
        const bwKhz = tunerState.bwKhz || (parseInt(tunerState.bw, 10) > 1000 ? Math.round(parseInt(tunerState.bw, 10) / 1000) : parseInt(tunerState.bw, 10));
        setText('ng-bw', bwKhz > 0 ? `${bwKhz} kHz${isAutoBw ? ' (AUTO)' : ''}` : 'AUTO');

        const attEl = el('ng-att');
        const attRow = el('ng-att-row');
        if (attEl) {
            const over = Boolean(tunerState.rfOverload);
            const agcNum = Number(tunerState.rfAgc) || 0;
            const manualAttNum = Math.abs(parseInt(tunerState.att, 10) || 0);
            if (attRow) attRow.classList.toggle('overload', over);
            attEl.classList.toggle('is-overload', over);
            if (over) {
                attEl.textContent = `OVERLOAD (-${agcNum.toFixed(1)} dB)`;
            } else if (agcNum > 0) {
                attEl.textContent = `-${agcNum.toFixed(1)} dB`;
            } else {
                attEl.textContent = manualAttNum > 0 ? `-${manualAttNum} dB` : '0 dB';
            }
        }
    }

    function normalizeBwOptionValue(rawBw) {
        const n = parseInt(rawBw, 10);
        if (isNaN(n) || n <= 0) return '0';
        if (n >= 56 && n <= 311) return String(n * 1000);
        return String(n);
    }

    function renderTuner(d, fromServer = true) {
        if (!d || typeof d !== 'object') return;
        if (fromServer) lastConfirmedTuner = { ...d };
        renderAlertBar(d);

        const fNum = parseFloat(d.freq);
        if (Number.isFinite(fNum)) {
            if (Math.abs(fNum - tunerState.freq) > 0.001 && window.FMNoiseDSP) {
                window.FMNoiseDSP.resetAdaptiveState();
            }
            tunerState.freq = fNum;
            if (!isTypingFreq) setText('ng-freq', fNum.toFixed(2));
        }

        if (d.sig !== undefined && Number.isFinite(Number(d.sig))) tunerState.sig = Number(d.sig);
        if (d.snr !== undefined && Number.isFinite(Number(d.snr))) tunerState.snr = Number(d.snr);
        if (d.usn !== undefined) tunerState.usn = Math.max(0, Math.min(100, Number(d.usn) || 0));
        if (d.wam !== undefined) tunerState.wam = Math.max(0, Math.min(100, Number(d.wam) || 0));
        if (d.bw !== undefined) tunerState.bw = normalizeBwOptionValue(d.bw);
        if (d.bwKhz !== undefined) tunerState.bwKhz = Number(d.bwKhz) || 0;
        if (d.att !== undefined) tunerState.att = String(d.att);
        if (d.rfAgc !== undefined) tunerState.rfAgc = parseFloat(d.rfAgc) || 0;
        if (d.rfOverload !== undefined) tunerState.rfOverload = Boolean(d.rfOverload);
        if (d.deemphasis !== undefined) tunerState.deemphasis = String(d.deemphasis);
        if (d.eq !== undefined) tunerState.eq = Number(d.eq) ? 1 : 0;
        if (d.ims !== undefined) tunerState.ims = Number(d.ims) ? 1 : 0;
        if (d.st !== undefined) tunerState.st = Boolean(d.st);
        if (d.stForced !== undefined) tunerState.stForced = Boolean(d.stForced);
        if (d.offset !== undefined) tunerState.offset = String(d.offset);
        if (d.ant !== undefined) tunerState.ant = parseInt(d.ant, 10) || 0;
        if (d.rds !== undefined) tunerState.rds = Boolean(d.rds);
        if (d.hwInfo && typeof d.hwInfo === 'object') {
            tunerState.hwInfo = { ...tunerState.hwInfo, ...d.hwInfo };
            if (tunerState.hwInfo.detected && Number.isFinite(Number(tunerState.hwInfo.minKhz))) {
                const hwMin = Number(tunerState.hwInfo.minKhz);
                if (hwMin > currentBounds.minKhz && hwMin < currentBounds.maxKhz) {
                    currentBounds = { ...currentBounds, minKhz: hwMin };
                    if (window.NextGenSpectrum) window.NextGenSpectrum.setBounds(currentBounds.minKhz, currentBounds.maxKhz);
                }
            }
        }
        if (d.dspLab && typeof d.dspLab === 'object') {
            tunerState.dspLab = { ...tunerState.dspLab, ...d.dspLab };
            if (tunerState.dspLab.nbMode > 0) lastActiveNbMode = tunerState.dspLab.nbMode;
        }

        updateSMeterReadout();
        const snrText = `${tunerState.snr.toFixed(1)} dB`;
        setText('ng-snr', snrText);
        setText('ng-smeter-snr-val', snrText);
        renderBwAndAttReadouts();

        // Segmented USN / WAM quality bars (exact clip-path reveal)
        const updateQBar = (barId, rowId, label, val) => {
            const pct = Math.max(0, Math.min(100, Math.round(val)));
            const bar = el(barId);
            if (bar) {
                bar.style.clipPath = `inset(0 ${(100 - pct).toFixed(1)}% 0 0)`;
                if (bar.parentElement) bar.parentElement.setAttribute('aria-valuenow', String(pct));
            }
            const row = el(rowId);
            if (row) row.title = `${label}: ${pct}%`;
        };
        updateQBar('ng-usn-bar', 'ng-usn-row', 'Ultrasonic Noise (USN)', tunerState.usn);
        updateQBar('ng-wam-bar', 'ng-wam-row', 'Wideband AM / Multipath (WAM)', tunerState.wam);

        renderStereoAndRdsIndicators();

        // Sync ALL hardware controls cleanly with server state
        const antSel = el('ng-ant-select');
        if (antSel && Array.from(antSel.options).some((o) => o.value === String(tunerState.ant))) {
            antSel.value = String(tunerState.ant);
        }
        const agcSel = el('ng-agc-select');
        if (agcSel) {
            const agcIdx = String(Math.max(0, Math.min(3, parseInt(tunerState.dspLab.rfAgcIdx, 10) || 0)));
            if (Array.from(agcSel.options).some((o) => o.value === agcIdx)) {
                agcSel.value = agcIdx;
            }
            agcSel.classList.toggle('is-dx', Number(agcIdx) > 0);
        }
        const attSel = el('ng-att-select');
        if (attSel) {
            const v102Locked = Boolean(tunerState.hwInfo && tunerState.hwInfo.detected && !tunerState.hwInfo.hasV205);
            const opt0 = attSel.options[0];
            if (v102Locked) {
                if (opt0) opt0.textContent = 'ATT (V205)';
                attSel.value = '0';
                attSel.disabled = true;
                attSel.classList.add('is-v205-locked');
                attSel.title = i18n().t('att_v205_only_title');
            } else {
                if (opt0) opt0.textContent = 'ATT 0 dB';
                attSel.disabled = false;
                attSel.classList.remove('is-v205-locked');
                attSel.title = i18n().t('att_select_title');
                const absAtt = String(Math.abs(parseInt(tunerState.att, 10) || 0));
                if (Array.from(attSel.options).some((o) => o.value === absAtt)) {
                    attSel.value = absAtt;
                }
            }
        }
        const nbBtn = el('ng-nb-btn');
        if (nbBtn) {
            const nbMode = Math.max(0, Math.min(3, parseInt(tunerState.dspLab.nbMode, 10) || 0));
            const nbLabels = ['NB OFF', 'NB LOW', 'NB STD', 'NB MAX'];
            nbBtn.textContent = nbLabels[nbMode];
            nbBtn.classList.toggle('active', nbMode > 0);
            nbBtn.classList.toggle('is-off', nbMode === 0);
        }
        const dxProfBtn = el('ng-dx-profile-btn');
        if (dxProfBtn) {
            const prof = Math.max(0, Math.min(3, parseInt(tunerState.dspLab.profile, 10) || 0));
            const profLabels = ['DX: STD', 'DX: URBAN', 'DX: EXTREME', 'DX: CUSTOM'];
            dxProfBtn.textContent = profLabels[prof];
            dxProfBtn.classList.remove('is-std', 'is-urban', 'is-extreme', 'is-custom');
            dxProfBtn.classList.add(prof === 2 ? 'is-extreme' : (prof === 1 ? 'is-urban' : (prof === 3 ? 'is-custom' : 'is-std')));
        }
        const bwSel = el('ng-bw-select');
        if (bwSel && Array.from(bwSel.options).some((o) => o.value === tunerState.bw)) {
            bwSel.value = tunerState.bw;
        }
        const deSel = el('ng-deemp-select');
        if (deSel) {
            const dCode = tunerState.deemphasis === '750' ? 'D1' : (tunerState.deemphasis === '0' ? 'D2' : 'D0');
            deSel.value = dCode;
        }
        if (el('ng-eq-btn')) el('ng-eq-btn').classList.toggle('active', tunerState.eq === 1);
        if (el('ng-ims-btn')) el('ng-ims-btn').classList.toggle('active', tunerState.ims === 1);
        if (el('ng-st-btn')) {
            el('ng-st-btn').classList.toggle('active', !tunerState.stForced);
            el('ng-st-btn').textContent = tunerState.stForced ? 'MONO' : 'STEREO';
        }
        updateLevelOffsetUI();

        // RDS PS / RT / A-B LEDs / PI / PTY / Flags
        setText('ng-ps', (d.ps && d.ps.trim()) ? d.ps : '--------');
        const rtA = String(d.rt0 || '').trim();
        const rtB = String(d.rt1 || '').trim();
        const flagB = Number(d.rtFlag) === 1;
        const rtActive = flagB ? (rtB || rtA) : (rtA || rtB);
        setText('ng-rt-text', rtActive || '');

        const hasRt = Boolean(rtActive);
        const setRtDot = (id, isOn, isOff) => {
            const node = el(id);
            if (!node) return;
            node.classList.remove('is-on', 'is-off', 'is-na');
            node.classList.add(isOn ? 'is-on' : (isOff ? 'is-off' : 'is-na'));
        };
        setRtDot('ng-rt-led-l0', hasRt && !flagB, hasRt && flagB);
        setRtDot('ng-rt-led-r0', hasRt && !flagB, hasRt && flagB);
        setRtDot('ng-rt-led-l1', hasRt && flagB, hasRt && !flagB);
        setRtDot('ng-rt-led-r1', hasRt && flagB, hasRt && !flagB);

        const hasRdsPi = Boolean(d.pi && d.pi !== '----' && d.pi !== '?');
        setText('ng-pi', d.pi || '----');
        setText('ng-pty', d.ptyName || 'None');
        if (el('ng-flag-tp')) el('ng-flag-tp').classList.toggle('is-active', hasRdsPi && Boolean(d.tp));
        if (el('ng-flag-ta')) el('ng-flag-ta').classList.toggle('is-active', hasRdsPi && Boolean(d.ta));
        if (el('ng-flag-m')) el('ng-flag-m').classList.toggle('is-active', Boolean((hasRdsPi || d.rds) && Number(d.ms) === 1));
        if (el('ng-flag-s')) el('ng-flag-s').classList.toggle('is-active', Boolean((hasRdsPi || d.rds) && Number(d.ms) === 0));

        // TX & Compass Dial
        const tx = d.txInfo;
        const aziGroup = el('ng-azimuth-group');
        if (tx && typeof tx === 'object') {
            const city = tx.city ? String(tx.city).trim() : '';
            const itu = tx.itu ? ` [${String(tx.itu).trim().toUpperCase()}]` : '';
            const stName = tx.station ? String(tx.station).trim() : '';
            const txLabel = city ? `${city}${itu}` : (stName ? `${stName}${itu}` : '---');
            setText('ng-tx', txLabel);
            if (el('ng-tx')) el('ng-tx').title = stName ? `${stName} — ${txLabel}` : txLabel;

            const rawAzi = (tx.azi !== null && tx.azi !== undefined && tx.azi !== '') ? Number(tx.azi) : NaN;
            if (Number.isFinite(rawAzi)) {
                const normAzi = Math.round(((rawAzi % 360) + 360) % 360);
                if (aziGroup) {
                    aziGroup.setAttribute('transform', `rotate(${normAzi} 110 110)`);
                    aziGroup.style.opacity = '1';
                }
                setText('ng-bearing-deg', `${String(normAzi).padStart(3, '0')}°`);
                setText('ng-bearing-sub', `${degToCompassDir(normAzi)} • ${tx.dist !== null && tx.dist !== undefined ? tx.dist + ' km' : '-- km'}`);
            } else {
                if (aziGroup) {
                    aziGroup.setAttribute('transform', 'rotate(0 110 110)');
                    aziGroup.style.opacity = '0.28';
                }
                setText('ng-bearing-deg', '---°');
                setText('ng-bearing-sub', city || tx.itu || '-- • -- km');
            }
            const erpTxt = (tx.erp !== null && tx.erp !== undefined && Number(tx.erp) > 0) ? `${tx.erp} kW` : '-- kW';
            const polTxt = tx.pol ? String(tx.pol).trim().toUpperCase() : '-';
            setText('ng-dial-erp', `${erpTxt} | ${polTxt}`);
        } else {
            setText('ng-tx', d.countryName ? `[${d.countryIso || d.countryName}]` : '---');
            if (aziGroup) {
                aziGroup.setAttribute('transform', 'rotate(0 110 110)');
                aziGroup.style.opacity = '0.28';
            }
            setText('ng-bearing-deg', '---°');
            setText('ng-bearing-sub', '-- • -- km');
            setText('ng-dial-erp', '-- kW | -');
        }

        // Local Floating Station Logo (strictly frameless & invisible when empty on desktop)
        const logoSlot = el('ng-station-logo-slot');
        const logoImg = el('ng-station-logo-img');
        const cleanLogo = typeof d.logoUrl === 'string' && d.logoUrl.startsWith('/api/logo/file?name=') ? d.logoUrl : '';
        if (cleanLogo && logoImg) {
            if (logoImg.getAttribute('src') !== cleanLogo) logoImg.setAttribute('src', cleanLogo);
            logoImg.classList.add('loaded');
            if (logoSlot) {
                logoSlot.classList.remove('is-empty');
                logoSlot.classList.add('has-logo');
                logoSlot.setAttribute('aria-hidden', 'false');
            }
        } else if (logoImg) {
            logoImg.classList.remove('loaded');
            logoImg.removeAttribute('src');
            if (logoSlot) {
                logoSlot.classList.add('is-empty');
                logoSlot.classList.remove('has-logo');
                logoSlot.setAttribute('aria-hidden', 'true');
            }
        }

        renderNowPlaying(d.nowPlaying || null);

        if (window.NextGenSpectrum && typeof window.NextGenSpectrum.updateTuner === 'function') {
            window.NextGenSpectrum.updateTuner(d);
        }
    }

    function renderNowPlaying(np) {
        const slot = el('ng-artist-slot');
        const img = el('ng-artist-img');
        if (np && np.active && (np.artist || np.title)) {
            if (slot) {
                slot.classList.remove('is-empty');
                slot.classList.add('has-track');
                slot.setAttribute('aria-hidden', 'false');
                slot.title = `${np.artist || ''}${np.title ? ' — ' + np.title : ''} (RDS local)`;
            }
            setText('ng-artist-name', np.artist || 'RDS');
            setText('ng-artist-title', np.title || '');
            const pUrl = typeof np.photoUrl === 'string' && np.photoUrl.startsWith('/api/artist-photo?name=') ? np.photoUrl : '';
            if (pUrl && img) {
                if (img.getAttribute('src') !== pUrl) img.setAttribute('src', pUrl);
                img.classList.add('loaded');
                if (slot) slot.classList.add('has-photo');
            } else if (img) {
                img.classList.remove('loaded');
                img.removeAttribute('src');
                if (slot) slot.classList.remove('has-photo');
            }
        } else {
            if (slot) {
                slot.classList.add('is-empty');
                slot.classList.remove('has-track', 'has-photo');
                slot.setAttribute('aria-hidden', 'true');
            }
            setText('ng-artist-name', '');
            setText('ng-artist-title', '');
            if (img) {
                img.classList.remove('loaded');
                img.removeAttribute('src');
            }
        }
        syncAudioBtnAlignment();
    }

    function renderVuTelemetry(vu) {
        if (!vu || typeof vu !== 'object') return;
        rawVuL = Math.max(0, Math.min(1, Number(vu.vuL) || 0));
        rawVuR = Math.max(0, Math.min(1, Number(vu.vuR) || 0));
        if (window.NextGenSpectrum && typeof window.NextGenSpectrum.updateVu === 'function') {
            window.NextGenSpectrum.updateVu(vu);
        }
        if (window.NextGenAdmin && typeof window.NextGenAdmin.updateLiveVu === 'function') {
            window.NextGenAdmin.updateLiveVu(vu);
        }
    }

    function renderAudioStatus(st) {
        if (!st || typeof st !== 'object') return;
        if (st.opusBitrate) serverOpusBitrate = st.opusBitrate;
        updateAudioUi();
        setText('ng-set-audio-diag', `Audio pipeline: ${st.state || '-'} | driver=${st.driver || '-'} | capture=${st.captureRunning ? 'ON' : 'OFF'} | Opus=${st.opusEncoderRunning ? 'ON' : 'OFF'} (${st.opusBitrate}k) | MP3=${st.mp3EncoderRunning ? 'ON' : 'OFF'}${st.error ? ' | ' + st.error : ''}`);
        if (st.vu) renderVuTelemetry(st.vu);
    }

    function renderTimeLimitChip() {
        const chip = el('ng-hdr-tl');
        if (!chip || !tlSnapshot) return;
        if (!tlSnapshot.enabled || tlSnapshot.exempt || tlSnapshot.state === 'disabled' || tlSnapshot.state === 'exempt_admin') {
            chip.hidden = true;
            return;
        }
        const elapsed = Math.floor((Date.now() - tlReceivedAtMs) / 1000);
        const rem = Math.max(0, Number(tlSnapshot.remainingSec || 0) - (tlSnapshot.state === 'active' ? elapsed : 0));
        const cd = Math.max(0, Number(tlSnapshot.cooldownSec || 0) - (tlSnapshot.state === 'cooldown' ? elapsed : 0));

        chip.hidden = false;
        chip.classList.toggle('is-warn', tlSnapshot.state === 'active');
        chip.classList.toggle('is-danger', tlSnapshot.state === 'cooldown');

        const fmt = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
        if (tlSnapshot.state === 'cooldown') setText('ng-hdr-tl-val', `CD ${fmt(cd)}`);
        else if (tlSnapshot.state === 'active') setText('ng-hdr-tl-val', `TL ${fmt(rem)}`);
        else setText('ng-hdr-tl-val', `TL ${tlSnapshot.activeMinutes}m`);

        if ((tlSnapshot.state === 'active' && rem === 0) || (tlSnapshot.state === 'cooldown' && cd === 0)) {
            if (!tlZeroRefreshPending) {
                tlZeroRefreshPending = true;
                setTimeout(() => {
                    tlZeroRefreshPending = false;
                    fetch('/api/timelimit', { cache: 'no-store' })
                        .then((r) => r.json())
                        .then((d) => { if (d && d.ok && d.timeLimit) { tlSnapshot = d.timeLimit; tlReceivedAtMs = Date.now(); renderTimeLimitChip(); } })
                        .catch(() => {});
                }, 1200);
            }
        }
    }

    // =========================================================================
    // COMMAND SENDING (WS PRIMARY + HTTP FALLBACK)
    // =========================================================================
    async function sendTunerCmd(cmdStr) {
        if (!cmdStr) return;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'cmd', cmd: cmdStr }));
            return;
        }
        try {
            const res = await fetch('/api/cmd', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cmd: cmdStr })
            });
            const data = await res.json();
            if (data && data.timeLimit) { tlSnapshot = data.timeLimit; tlReceivedAtMs = Date.now(); renderTimeLimitChip(); }
            if (!res.ok || !data.ok) {
                showToast(data.error || `HTTP ${res.status}`, 'warn', 2800);
                if (lastConfirmedTuner) renderTuner(lastConfirmedTuner, false);
            } else {
                setTimeout(() => { refreshInitialState(); }, 80);
            }
        } catch (err) {
            showToast(err.message, 'error', 2800);
            if (lastConfirmedTuner) renderTuner(lastConfirmedTuner, false);
        }
    }

    async function triggerSpectrumScan() {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'spectrum_scan' }));
            return;
        }
        try {
            const res = await fetch('/api/spectrum/scan', { method: 'POST' });
            const data = await res.json();
            if (!res.ok || !data.ok) showToast(data.error || `HTTP ${res.status}`, 'warn', 3000);
        } catch (err) {
            showToast(err.message, 'error', 2800);
        }
    }

    function sendTuneMhz(mhzVal) {
        const mhz = Number(String(mhzVal).replace(',', '.').trim());
        if (!Number.isFinite(mhz)) {
            showToast('Invalid frequency value.', 'warn', 2200);
            return;
        }
        const rounded = Math.round(mhz * 100) / 100;
        const khz = Math.round(rounded * 1000);
        if (khz < currentBounds.minKhz || khz > currentBounds.maxKhz) {
            showToast(`Allowed range: ${(currentBounds.minKhz / 1000).toFixed(1)} - ${(currentBounds.maxKhz / 1000).toFixed(1)} MHz`, 'warn', 2600);
            return;
        }
        tunerState.freq = rounded;
        if (!isTypingFreq) setText('ng-freq', rounded.toFixed(2));
        sendTunerCmd(`T${khz}`);
    }

    // =========================================================================
    // MOBILE SIMPLE / PRO MODE (EXACT DOM-ANCHOR 2-CARD ENGINE FROM NEXTGEN v2026)
    // =========================================================================
    function initMobileSimpleMode() {
        const STORAGE_KEY = 'ng_mobile_simple';
        const btn = el('ng-mobile-mode-btn');
        const lbl = el('ng-mobile-mode-label');

        const audioBtn = el('ng-audio-btn');
        const subbar = el('ng-rf-subbar');
        const dspBar = document.querySelector('.ng-center-dsp-bar');
        const rfStack = document.querySelector('.ng-rf-stack');
        const smeterBox = el('ng-smeter-box');
        const antSelect = el('ng-ant-select');
        const ifGroup = document.querySelector('.ng-center-if-group');

        const anchors = new Map();
        const createAnchor = (node, key) => {
            if (!node || !node.parentNode || anchors.has(key)) return;
            const marker = document.createComment(`ng-anchor-${key}`);
            node.parentNode.insertBefore(marker, node);
            anchors.set(key, marker);
        };
        const restoreAnchor = (node, key) => {
            const marker = anchors.get(key);
            if (node && marker && marker.parentNode) {
                marker.parentNode.insertBefore(node, marker.nextSibling);
            }
        };

        createAnchor(audioBtn, 'audio');
        createAnchor(dspBar, 'dsp');
        createAnchor(antSelect, 'ant');

        const syncSimpleDomLayout = (useSimple) => {
            if (useSimple) {
                if (audioBtn && subbar && audioBtn.parentNode !== subbar) {
                    subbar.insertBefore(audioBtn, subbar.firstChild);
                }
                if (dspBar && rfStack && smeterBox && dspBar.parentNode !== rfStack) {
                    rfStack.insertBefore(dspBar, smeterBox);
                }
                if (antSelect && ifGroup && antSelect.parentNode !== ifGroup) {
                    ifGroup.appendChild(antSelect);
                }
            } else {
                restoreAnchor(antSelect, 'ant');
                restoreAnchor(dspBar, 'dsp');
                restoreAnchor(audioBtn, 'audio');
            }
            if (antSelect) {
                Array.from(antSelect.options).forEach((opt, idx) => {
                    if (!opt.dataset.fullLabel) opt.dataset.fullLabel = opt.textContent;
                    if (useSimple) {
                        const m = opt.dataset.fullLabel.match(/^(ANT\s*\d+)/i);
                        opt.textContent = m ? m[1].toUpperCase() : `ANT ${idx + 1}`;
                    } else {
                        opt.textContent = opt.dataset.fullLabel;
                    }
                });
            }
        };

        let lastUseSimple = null;
        const isProSelected = () => readStorage(STORAGE_KEY, '1') === '0';

        const syncMobileMode = () => {
            const isMobileViewport = window.innerWidth <= 768;
            const pro = isProSelected();
            const useSimple = isMobileViewport && !pro;

            document.body.classList.toggle('ng-mobile-simple', useSimple);
            document.body.classList.toggle('ng-mobile-pro', isMobileViewport && pro);

            const layoutChanged = lastUseSimple !== useSimple;
            lastUseSimple = useSimple;
            syncSimpleDomLayout(useSimple);
            updateAudioUi();

            if (btn && lbl) {
                btn.classList.toggle('is-pro', isMobileViewport && pro);
                btn.setAttribute('aria-pressed', pro ? 'true' : 'false');
                lbl.textContent = pro ? i18n().t('mode_simple') : i18n().t('mode_pro');
            }

            if (useSimple && currentView !== 'view-fm' && currentView !== 'view-dab') {
                const fmTab = document.querySelector('#ng-mode-tabs .ng-tab[data-view="view-fm"]');
                if (fmTab) fmTab.click();
            }

            if (layoutChanged) {
                requestAnimationFrame(() => syncAudioBtnAlignment());
            }
        };

        if (btn) {
            btn.addEventListener('click', () => {
                const nextPro = !isProSelected();
                writeStorage(STORAGE_KEY, nextPro ? '0' : '1');
                syncMobileMode();
            });
        }

        window.addEventListener('resize', syncMobileMode);
        syncMobileModeFn = syncMobileMode;
        syncMobileMode();
    }

    // =========================================================================
    // INITIALIZATION, CONFIG, AUTH & WEBSOCKET
    // =========================================================================
    function populateAntennas(antCfg) {
        const sel = el('ng-ant-select');
        if (!sel) return;
        const curVal = String(tunerState.ant || 0);
        while (sel.firstChild) sel.removeChild(sel.firstChild);
        const list = (antCfg && Array.isArray(antCfg.list)) ? antCfg.list : [{ id: 0, enabled: true, name: 'ANT 1' }];
        const activeList = antCfg && antCfg.enabled ? list.filter((a) => a && a.enabled !== false) : [list[0] || { id: 0, name: 'ANT 1' }];
        for (const a of activeList) {
            const opt = document.createElement('option');
            opt.value = String(a.id || 0);
            const az = a.azimuth !== null && a.azimuth !== undefined ? ` ${a.azimuth}°` : '';
            const pol = a.polarization ? ` ${a.polarization}` : '';
            const fullLabel = `${a.name || 'ANT ' + ((a.id || 0) + 1)}${pol}${az}`;
            opt.dataset.fullLabel = fullLabel;
            opt.textContent = fullLabel;
            sel.appendChild(opt);
        }
        sel.disabled = activeList.length <= 1;
        if (Array.from(sel.options).some((o) => o.value === curVal)) sel.value = curVal;
        if (typeof syncMobileModeFn === 'function') syncMobileModeFn();
    }

    async function loadPublicConfig() {
        try {
            const res = await fetch('/api/config/public', { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data.ok || !data.config) return;
            const c = data.config;
            if (c.station && c.station.name) document.title = `${c.station.name} — FM-DX // NEXTGEN`;
            if (c.station && c.station.timezone) stationTimezone = c.station.timezone;
            if (c.station && c.station.defaultLang && !i18n().hasSavedLang()) {
                i18n().setLang(c.station.defaultLang, false);
            }
            if (c.audio && c.audio.opusBitrate) serverOpusBitrate = c.audio.opusBitrate;
            if (c.antennas) populateAntennas(c.antennas);
            updateAudioUi();
        } catch (e) {}
    }

    function renderTuneLockIndicators() {
        const lockActive = Boolean(tuneLockEnabled || lockToAdminEnabled || !publicTunerEnabled);
        const showBadge = !canTuneUser || lockActive;
        let tip = '';
        if (!canTuneUser) {
            tip = lockToAdminEnabled ? i18n().t('lock_admin_only_title') : i18n().t('lock_guest_title');
        } else if (isAdminUser) {
            tip = i18n().t('lock_unlocked_admin_title');
        } else {
            tip = i18n().t('lock_unlocked_tune_title');
        }

        ['ng-freq-lock-btn', 'ng-dab-lock-btn'].forEach((id) => {
            const btn = el(id);
            if (!btn) return;
            btn.hidden = !showBadge;
            btn.classList.toggle('is-locked', !canTuneUser);
            btn.classList.toggle('is-unlocked', canTuneUser && lockActive);
            btn.setAttribute('title', tip);
            btn.setAttribute('aria-label', tip);
        });
    }

    function openAuthModalForTune() {
        if (isAdminUser && window.NextGenAdmin && typeof window.NextGenAdmin.openConsole === 'function') {
            window.NextGenAdmin.openConsole('adm-pane-security');
            return;
        }
        setText('ng-auth-msg', '');
        const modal = el('ng-auth-modal');
        if (modal) modal.hidden = false;
        const passEl = el('ng-auth-pass');
        if (passEl) {
            passEl.value = '';
            passEl.focus();
        }
    }

    function reconnectWsNow() {
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        const old = ws;
        ws = null;
        if (old) {
            try { old.close(); } catch (e) {}
        }
        reconnectTimer = setTimeout(connectWs, 100);
    }

    async function refreshAuthStatus() {
        try {
            const res = await fetch('/api/auth/status', { cache: 'no-store' });
            const a = await res.json();
            if (!res.ok || !a.ok) return;
            isAdminUser = Boolean(a.isAdmin);
            isTuneUser = Boolean(a.isTune);
            canTuneUser = a.canTune !== false;
            tuneLockEnabled = Boolean(a.tuneLockEnabled);
            lockToAdminEnabled = Boolean(a.lockToAdmin);
            publicTunerEnabled = a.publicTuner !== false;
            setText('ng-auth-role', (a.role || 'guest').toUpperCase());
            if (el('ng-hdr-admin-btn')) el('ng-hdr-admin-btn').classList.toggle('is-admin', isAdminUser);
            if (el('ng-auth-logout')) el('ng-auth-logout').hidden = !(a.isAdmin || a.isTune);
            if (el('ng-auth-open-admin')) el('ng-auth-open-admin').hidden = !a.isAdmin;
            renderTuneLockIndicators();
            if (window.NextGenDab && typeof window.NextGenDab.setAdminState === 'function') {
                window.NextGenDab.setAdminState(isAdminUser);
            }
            if (window.NextGenAdmin && typeof window.NextGenAdmin.setAdminState === 'function') {
                window.NextGenAdmin.setAdminState(isAdminUser);
            }
        } catch (e) {}
    }

    async function refreshInitialState() {
        try {
            const res = await fetch('/api/state', { cache: 'no-store' });
            const data = await res.json();
            if (res.ok && data && data.ok) {
                setText('ng-hdr-users-val', data.users || 0);
                if (data.boundsKhz) {
                    currentBounds = data.boundsKhz;
                    if (window.NextGenSpectrum) window.NextGenSpectrum.setBounds(data.boundsKhz.minKhz, data.boundsKhz.maxKhz);
                }
                if (data.tuner) renderTuner(data.tuner, true);
                if (data.audio) renderAudioStatus(data.audio);
                if (data.dab && window.NextGenDab) window.NextGenDab.renderStatus(data.dab);
                if (data.timeLimit) { tlSnapshot = data.timeLimit; tlReceivedAtMs = Date.now(); renderTimeLimitChip(); }
            }
        } catch (e) {}
    }

    function connectWs() {
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${proto}//${window.location.host}/ws`;
        let sock;
        try {
            sock = new WebSocket(url);
            sock.binaryType = 'arraybuffer';
            ws = sock;
        } catch (err) {
            reconnectTimer = setTimeout(connectWs, 3000);
            return;
        }

        sock.addEventListener('open', () => {
            if (ws !== sock) return;
            if (el('ng-ws-led')) el('ng-ws-led').classList.remove('offline');
            if (activeAudioMode === 'opus') sock.send(JSON.stringify({ type: 'opus_start' }));
        });

        sock.addEventListener('message', (ev) => {
            if (ws !== sock) return;
            if (ev.data instanceof ArrayBuffer) {
                handleBinaryOpus(ev.data);
                return;
            }
            try {
                const msg = JSON.parse(ev.data);
                if (msg.type === 'tuner' && msg.data) renderTuner(msg.data, true);
                else if (msg.type === 'vu' && msg.data) renderVuTelemetry(msg.data);
                else if (msg.type === 'audio_status' && msg.data) renderAudioStatus(msg.data);
                else if (msg.type === 'dab_status' && msg.data && window.NextGenDab) window.NextGenDab.renderStatus(msg.data);
                else if (msg.type === 'spectrum' && msg.data && window.NextGenSpectrum) {
                    window.NextGenSpectrum.setSpectrumData(msg.data.spectrum || msg.data.sd || [], {
                        timestamp: msg.data.timestamp,
                        scanning: msg.data.scanning
                    });
                } else if (msg.type === 'spectrum_status' && msg.data && window.NextGenSpectrum) {
                    window.NextGenSpectrum.setScanningStatus(Boolean(msg.data.scanning));
                    if (msg.data.error) showToast(msg.data.error, 'warn', 3200);
                } else if (msg.type === 'now_playing') renderNowPlaying(msg.data || null);
                else if (msg.type === 'config_updated') {
                    loadPublicConfig();
                    refreshAuthStatus();
                    refreshInitialState();
                } else if (msg.type === 'time_limit' && msg.data) {
                    tlSnapshot = msg.data;
                    tlReceivedAtMs = Date.now();
                    renderTimeLimitChip();
                } else if (msg.type === 'meta' && msg.data && typeof msg.data.users === 'number') {
                    setText('ng-hdr-users-val', msg.data.users);
                } else if (msg.type === 'audio_error') {
                    showToast(msg.error || 'Audio error', 'error', 3400);
                    stopAudio(true);
                } else if (msg.type === 'error' && msg.error) {
                    showToast(msg.error, 'warn', 3000);
                    if (lastConfirmedTuner) renderTuner(lastConfirmedTuner, false);
                }
            } catch (e) {}
        });

        sock.addEventListener('close', () => {
            if (ws !== sock) return;
            if (el('ng-ws-led')) el('ng-ws-led').classList.add('offline');
            ws = null;
            reconnectTimer = setTimeout(connectWs, 3000);
        });
    }

    function updateClock() {
        try {
            const fmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: stationTimezone });
            setText('ng-hdr-clock-val', fmt.format(new Date()));
        } catch (e) {
            const d = new Date();
            setText('ng-hdr-clock-val', `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
        }
    }

    // =========================================================================
    // EVENT BINDINGS (EVERY BUTTON VERIFIED END-TO-END)
    // =========================================================================
    function bindEvents() {
        document.querySelectorAll('.ng-tab[data-view]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = btn.getAttribute('data-view');
                currentView = target;
                document.querySelectorAll('.ng-tab[data-view]').forEach((b) => b.classList.toggle('active', b === btn));
                document.querySelectorAll('.ng-view-section').forEach((sec) => sec.classList.toggle('active', sec.id === target));
                updateAudioUi();
                if (target === 'view-fm') requestAnimationFrame(syncAudioBtnAlignment);
                if (target === 'view-dab' && window.NextGenDab && typeof window.NextGenDab.onShow === 'function') {
                    window.NextGenDab.onShow();
                }
            });
        });

        document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const lang = btn.getAttribute('data-lang-choice');
                i18n().setLang(lang, true);
                if (el('ng-set-lang')) el('ng-set-lang').value = lang;
                if (typeof syncMobileModeFn === 'function') syncMobileModeFn();
                updateAudioUi();
                renderTuneLockIndicators();
                if (window.NextGenSpectrum) window.NextGenSpectrum.updateToolbarUi();
            });
        });

        el('ng-audio-btn').addEventListener('click', () => {
            if (activeAudioMode) stopAudio(false);
            else startAudio();
        });

        el('ng-vol-slider').addEventListener('input', () => {
            const v = getCurrentVolume();
            setText('ng-vol-pct', `${Math.round(v * 100)}%`);
            if (mp3AudioEl) mp3AudioEl.volume = v;
            if (opusGainNode && opusAudioCtx) opusGainNode.gain.setValueAtTime(v, opusAudioCtx.currentTime);
        });

        // Direct Inline Frequency Entry (Desktop + Mobile Keypad + Mouse Wheel)
        const freqBox = el('ng-freq-box');
        const freqMobileInput = el('ng-freq-mobile-input');
        const directBtn = el('ng-direct-freq-btn');

        // Padlock buttons next to FM & DAB+ frequency (Tune Password Lock)
        ['ng-freq-lock-btn', 'ng-dab-lock-btn'].forEach((id) => {
            const lockBtn = el(id);
            if (!lockBtn) return;
            lockBtn.addEventListener('mousedown', (e) => e.stopPropagation());
            lockBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
            lockBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (isTypingFreq) cancelDirectFreqEntry();
                openAuthModalForTune();
            });
        });

        const activateInlineFreqEntry = (e, resetBuffer = true) => {
            if (e) e.stopPropagation();
            if (!canTuneUser) {
                showToast(i18n().t('status_locked'), 'warn', 2600);
                return;
            }
            if (resetBuffer || !isTypingFreq) {
                isTypingFreq = true;
                freqInputBuffer = '';
                if (freqMobileInput) freqMobileInput.value = '';
                renderFreqEditState();
            }
            if (freqMobileInput && document.activeElement !== freqMobileInput) {
                try { freqMobileInput.focus({ preventScroll: true }); } catch (err) {
                    try { freqMobileInput.focus(); } catch (err2) {}
                }
            }
            scheduleFreqAutoCommit(freqMobileInput ? 5000 : 4500);
        };

        if (freqBox) {
            freqBox.addEventListener('click', (e) => activateInlineFreqEntry(e, !isTypingFreq));
            freqBox.addEventListener('wheel', (e) => {
                e.preventDefault();
                if (isTypingFreq) cancelDirectFreqEntry();
                const dir = e.deltaY < 0 ? 1 : -1;
                if (e.shiftKey) {
                    sendTuneMhz((tunerState.freq + dir * 0.01).toFixed(2));
                } else {
                    stepFrequency100kHz(dir);
                }
            }, { passive: false });
        }
        if (directBtn) directBtn.addEventListener('click', (e) => activateInlineFreqEntry(e, true));

        if (freqMobileInput) {
            freqMobileInput.addEventListener('focus', () => {
                if (!isTypingFreq) {
                    isTypingFreq = true;
                    freqInputBuffer = '';
                    freqMobileInput.value = '';
                    renderFreqEditState();
                    scheduleFreqAutoCommit(5000);
                }
            });
            freqMobileInput.addEventListener('input', () => {
                const cleaned = normalizeFreqBufferInput(freqMobileInput.value);
                if (freqMobileInput.value !== cleaned) freqMobileInput.value = cleaned;
                isTypingFreq = true;
                freqInputBuffer = cleaned;
                renderFreqEditState();
                scheduleFreqAutoCommit(getFreqAutoCommitDelay(cleaned, true));
            });
            freqMobileInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); commitDirectFreqEntry(); }
                else if (e.key === 'Escape') { e.preventDefault(); cancelDirectFreqEntry(); }
            });
            freqMobileInput.addEventListener('change', () => {
                if (isTypingFreq && freqInputBuffer) commitDirectFreqEntry();
            });
            freqMobileInput.addEventListener('blur', () => {
                if (!isTypingFreq) return;
                if (freqInputBuffer && !isNaN(parseSmartFrequency(freqInputBuffer))) commitDirectFreqEntry();
                else cancelDirectFreqEntry();
            });
        }

        // Stepper buttons (exact 100 kHz grid snapping + 10 kHz + 1.0 MHz)
        document.querySelectorAll('.ng-step-btn[data-step]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (isTypingFreq) cancelDirectFreqEntry();
                const delta = parseFloat(btn.getAttribute('data-step')) || 0;
                if (Math.abs(Math.abs(delta) - 0.1) < 0.001) {
                    stepFrequency100kHz(delta > 0 ? 1 : -1);
                } else {
                    sendTuneMhz((tunerState.freq + delta).toFixed(2));
                }
            });
        });

        // Hardware Controls: Exact TEF6686 Command Mappings
        el('ng-ant-select').addEventListener('change', () => {
            const antIdx = parseInt(el('ng-ant-select').value, 10) || 0;
            tunerState.ant = antIdx;
            if (window.FMNoiseDSP) window.FMNoiseDSP.resetAdaptiveState();
            sendTunerCmd(`Z${antIdx}`);
        });

        const agcSel = el('ng-agc-select');
        if (agcSel) {
            agcSel.addEventListener('change', () => {
                const idx = Math.max(0, Math.min(3, parseInt(agcSel.value, 10) || 0));
                tunerState.dspLab.rfAgcIdx = idx;
                tunerState.dspLab.profile = 3;
                agcSel.classList.toggle('is-dx', idx > 0);
                sendTunerCmd(`A${idx}`);
            });
        }

        el('ng-att-select').addEventListener('change', () => {
            if (tunerState.hwInfo && tunerState.hwInfo.detected && !tunerState.hwInfo.hasV205) {
                el('ng-att-select').value = '0';
                showToast(i18n().t('att_v205_only_title'), 'warn', 2800);
                return;
            }
            const attVal = parseInt(el('ng-att-select').value, 10) || 0;
            tunerState.att = attVal === 0 ? '0' : `-${attVal}`;
            tunerState.rfAgc = attVal;
            renderBwAndAttReadouts();
            sendTunerCmd(`V${attVal}`);
        });

        const nbBtn = el('ng-nb-btn');
        if (nbBtn) {
            nbBtn.addEventListener('click', () => {
                const cur = parseInt(tunerState.dspLab.nbMode, 10) || 0;
                const next = cur === 0 ? (lastActiveNbMode > 0 ? lastActiveNbMode : 2) : 0;
                if (next > 0) lastActiveNbMode = next;
                tunerState.dspLab.nbMode = next;
                tunerState.dspLab.profile = 3;
                sendTunerCmd(`N${next}`);
            });
            nbBtn.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                const cur = parseInt(tunerState.dspLab.nbMode, 10) || 0;
                const next = (cur + 1) % 4;
                if (next > 0) lastActiveNbMode = next;
                tunerState.dspLab.nbMode = next;
                tunerState.dspLab.profile = 3;
                sendTunerCmd(`N${next}`);
            });
        }

        const dxProfBtn = el('ng-dx-profile-btn');
        if (dxProfBtn) {
            dxProfBtn.addEventListener('click', () => {
                const cur = parseInt(tunerState.dspLab.profile, 10) || 0;
                const next = cur >= 2 ? 0 : (cur + 1);
                tunerState.dspLab.profile = next;
                sendTunerCmd(`L${next}`);
            });
        }

        el('ng-bw-select').addEventListener('change', () => {
            const val = parseInt(el('ng-bw-select').value, 10);
            tunerState.bw = isNaN(val) ? '0' : String(val);
            if (val > 0) tunerState.bwKhz = val > 1000 ? Math.round(val / 1000) : val;
            renderBwAndAttReadouts();
            sendTunerCmd(`W${tunerState.bw}`);
        });

        el('ng-deemp-select').addEventListener('change', () => {
            const cmd = el('ng-deemp-select').value; // D0 | D1 | D2
            tunerState.deemphasis = cmd === 'D2' ? '0' : (cmd === 'D1' ? '750' : '500');
            sendTunerCmd(cmd);
        });

        const sendCombinedEqIms = () => {
            sendTunerCmd(`G${tunerState.eq ? 1 : 0}${tunerState.ims ? 1 : 0}`);
        };

        el('ng-eq-btn').addEventListener('click', () => {
            tunerState.eq = tunerState.eq ? 0 : 1;
            el('ng-eq-btn').classList.toggle('active', tunerState.eq === 1);
            sendCombinedEqIms();
        });

        el('ng-ims-btn').addEventListener('click', () => {
            tunerState.ims = tunerState.ims ? 0 : 1;
            el('ng-ims-btn').classList.toggle('active', tunerState.ims === 1);
            sendCombinedEqIms();
        });

        el('ng-st-btn').addEventListener('click', () => {
            tunerState.stForced = !tunerState.stForced;
            if (tunerState.stForced) tunerState.st = false;
            el('ng-st-btn').classList.toggle('active', !tunerState.stForced);
            el('ng-st-btn').textContent = tunerState.stForced ? 'MONO' : 'STEREO';
            renderStereoAndRdsIndicators();
            sendTunerCmd(`B${tunerState.stForced ? 1 : 0}`);
        });

        // LevelOffset Presets & Wheel Fine Tuning (-48.0 .. +15.0 dB)
        document.querySelectorAll('#ng-offset-track .ng-offset-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const cmd = btn.getAttribute('data-cmd');
                const offVal = btn.getAttribute('data-offset');
                if (offVal) {
                    tunerState.offset = offVal;
                    updateLevelOffsetUI();
                }
                if (cmd) sendTunerCmd(cmd);
            });
        });

        const offsetBox = el('ng-level-offset-box');
        if (offsetBox) {
            offsetBox.addEventListener('wheel', (e) => {
                e.preventDefault();
                const step = e.shiftKey ? 5.0 : 0.5;
                const dir = e.deltaY < 0 ? 1 : -1;
                const cur = parseFloat(tunerState.offset);
                setLevelOffsetDb((isNaN(cur) ? -7.5 : cur) + dir * step);
            }, { passive: false });
        }

        // S-Meter Unit Switching (Direct pill click or Box cycle)
        document.querySelectorAll('#ng-smeter-units .ng-unit-pill').forEach((pill) => {
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                setSignalUnit(pill.getAttribute('data-unit'));
            });
        });
        el('ng-smeter-box').addEventListener('click', () => {
            const order = ['dbf', 'dbuv', 'dbm'];
            setSignalUnit(order[(order.indexOf(signalUnit) + 1) % order.length]);
        });

        // Settings modal
        el('ng-settings-btn').addEventListener('click', () => {
            if (el('ng-set-audio-mode')) el('ng-set-audio-mode').value = preferredAudioMode;
            if (el('ng-set-unit')) el('ng-set-unit').value = signalUnit;
            if (el('ng-set-lang')) el('ng-set-lang').value = i18n().getLang();
            el('ng-settings-modal').hidden = false;
        });
        const closeSettings = () => { el('ng-settings-modal').hidden = true; };
        el('ng-settings-close').addEventListener('click', closeSettings);
        el('ng-settings-done').addEventListener('click', closeSettings);

        el('ng-set-audio-mode').addEventListener('change', () => {
            preferredAudioMode = el('ng-set-audio-mode').value;
            writeStorage('ng_audio_mode', preferredAudioMode);
            updateAudioUi();
            if (activeAudioMode) {
                stopAudio(true);
                startAudio();
            }
        });
        el('ng-set-unit').addEventListener('change', () => setSignalUnit(el('ng-set-unit').value));
        el('ng-set-lang').addEventListener('change', () => {
            i18n().setLang(el('ng-set-lang').value, true);
            if (typeof syncMobileModeFn === 'function') syncMobileModeFn();
            updateAudioUi();
            renderTuneLockIndicators();
            if (window.NextGenSpectrum) window.NextGenSpectrum.updateToolbarUi();
        });

        // Header Admin button & Sign-In modal
        el('ng-hdr-admin-btn').addEventListener('click', () => {
            if (isAdminUser && window.NextGenAdmin && typeof window.NextGenAdmin.openConsole === 'function') {
                window.NextGenAdmin.openConsole('adm-pane-dash');
                return;
            }
            setText('ng-auth-msg', '');
            el('ng-auth-modal').hidden = false;
            el('ng-auth-pass').focus();
        });
        el('ng-auth-close').addEventListener('click', () => { el('ng-auth-modal').hidden = true; });
        el('ng-auth-open-admin')?.addEventListener('click', () => {
            el('ng-auth-modal').hidden = true;
            if (window.NextGenAdmin) window.NextGenAdmin.openConsole('adm-pane-dash');
        });

        el('ng-auth-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const passEl = el('ng-auth-pass');
            try {
                const res = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: passEl.value })
                });
                const data = await res.json();
                passEl.value = '';
                if (res.ok && data.ok) {
                    setText('ng-auth-msg', `Signed in as ${data.role}.`);
                    await refreshAuthStatus();
                    reconnectWsNow();
                    el('ng-auth-modal').hidden = true;
                    if (data.isAdmin && window.NextGenAdmin) {
                        window.NextGenAdmin.openConsole('adm-pane-dash');
                    } else if (data.isTune) {
                        showToast(i18n().t('status_tune_unlocked'), 'info', 2800);
                    }
                } else {
                    setText('ng-auth-msg', `HTTP ${res.status}: ${data.error || 'Login failed'}`);
                }
            } catch (err) { setText('ng-auth-msg', err.message); }
        });

        el('ng-auth-logout').addEventListener('click', async () => {
            const res = await fetch('/api/auth/logout', { method: 'POST' });
            if (res.ok) {
                setText('ng-auth-msg', '');
                el('ng-auth-modal').hidden = true;
                await refreshAuthStatus();
                reconnectWsNow();
                showToast(i18n().t('status_signed_out'), 'info', 2200);
            }
        });

        // Global Keyboard Handler: Direct Digit Frequency Typing + Arrow Key Tuning
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            if (currentView !== 'view-fm') return;
            if (el('ng-admin-modal') && !el('ng-admin-modal').hidden) return;
            if (el('ng-auth-modal') && !el('ng-auth-modal').hidden) return;
            if (el('ng-settings-modal') && !el('ng-settings-modal').hidden) return;

            if (/^[0-9]$/.test(e.key)) {
                e.preventDefault();
                if (document.activeElement && document.activeElement !== document.body) {
                    try { document.activeElement.blur(); } catch (err) {}
                }
                if (!isTypingFreq) { isTypingFreq = true; freqInputBuffer = ''; }
                const digitsOnly = freqInputBuffer.replace(/\D/g, '');
                if (digitsOnly.length < 6) freqInputBuffer += e.key;
                renderFreqEditState();
                scheduleFreqAutoCommit(getFreqAutoCommitDelay(freqInputBuffer, false));
                return;
            }
            if ((e.key === '.' || e.key === ',') && isTypingFreq) {
                e.preventDefault();
                if (!freqInputBuffer.includes('.') && freqInputBuffer.length > 0) {
                    freqInputBuffer += '.';
                    renderFreqEditState();
                    scheduleFreqAutoCommit(2500);
                }
                return;
            }
            if (e.key === 'Backspace' && isTypingFreq) {
                e.preventDefault();
                freqInputBuffer = freqInputBuffer.slice(0, -1);
                if (!freqInputBuffer) cancelDirectFreqEntry();
                else { renderFreqEditState(); scheduleFreqAutoCommit(2500); }
                return;
            }
            if (e.key === 'Enter' && isTypingFreq) {
                e.preventDefault();
                commitDirectFreqEntry();
                return;
            }
            if (e.key === 'Escape' && isTypingFreq) {
                e.preventDefault();
                cancelDirectFreqEntry();
                return;
            }
            if (tag === 'SELECT') return;

            if (e.key === 'ArrowRight') {
                e.preventDefault();
                if (isTypingFreq) cancelDirectFreqEntry();
                stepFrequency100kHz(1);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                if (isTypingFreq) cancelDirectFreqEntry();
                stepFrequency100kHz(-1);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (isTypingFreq) cancelDirectFreqEntry();
                stepFrequency10kHz(1);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (isTypingFreq) cancelDirectFreqEntry();
                stepFrequency10kHz(-1);
            }
        });

        // Dynamic Hero Center Alignment (Play button & Artist portrait)
        window.addEventListener('resize', syncAudioBtnAlignment);
        if (typeof ResizeObserver === 'function') {
            const heroCenterEl = document.querySelector('.ng-hero-center');
            const dspBarEl = document.querySelector('.ng-center-dsp-bar');
            const freqBoxEl = el('ng-freq-box');
            const ro = new ResizeObserver(syncAudioBtnAlignment);
            if (heroCenterEl) ro.observe(heroCenterEl);
            if (dspBarEl) ro.observe(dspBarEl);
            if (freqBoxEl) ro.observe(freqBoxEl);
        }
    }

    // Boot
    i18n().applyI18n();
    buildCompassTicks();
    syncUnitPills();
    updateAudioUi();
    bindEvents();
    initMobileSimpleMode();
    initScreenWakeLock();
    syncAudioBtnAlignment();

    if (window.NextGenSpectrum && typeof window.NextGenSpectrum.init === 'function') {
        window.NextGenSpectrum.init({
            onTune: (mhz) => sendTuneMhz(mhz),
            onScan: () => triggerSpectrumScan(),
            onCmd: (cmd) => sendTunerCmd(cmd),
            signalUnit
        });
    }
    if (window.NextGenDab && typeof window.NextGenDab.init === 'function') {
        window.NextGenDab.init();
    }
    if (window.NextGenAdmin && typeof window.NextGenAdmin.init === 'function') {
        window.NextGenAdmin.init({
            onAuthChanged: async () => {
                await refreshAuthStatus();
                reconnectWsNow();
            },
            onConfigSaved: () => {
                loadPublicConfig();
                refreshAuthStatus();
                refreshInitialState();
            }
        });
    }

    updateClock();
    setInterval(updateClock, 15000);
    setInterval(renderTimeLimitChip, 1000);

    loadPublicConfig();
    refreshAuthStatus();
    refreshInitialState();
    connectWs();
    canUseWebCodecsOpus();
    if (canUseWasmOpus()) {
        prewarmWasmOpusDecoder();
    }
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
            buildCompassTicks();
            syncAudioBtnAlignment();
        }).catch(() => {});
    }
    window.requestAnimationFrame(animationLoop);
})();
