(function () {
    'use strict';

    /**
     * FM-DX NextGen (beta1 / Step 5b) — Wideband RF Spectrum & Thermal Waterfall,
     * MPX Baseband Analyzer (0-100 kHz) + Green Phosphor Oscilloscope,
     * and RDS AF / EON Matrix + Extended RDS Info & DI Flags.
     * Strictly DOM-safe API, offline-first.
     */

    const el = (id) => document.getElementById(id);
    const i18n = () => window.NextGenI18n || { t: (k) => k };

    const SPEC_RBW_MODES = ['med', 'narrow', '56k'];
    const SPEC_RANGE_MODES = ['dyn', '80', 'dx'];

    const PTY_NAMES = [
        'None', 'News', 'Affairs', 'Info', 'Sport', 'Educate', 'Drama', 'Culture',
        'Science', 'Varied', 'Pop M', 'Rock M', 'Easy M', 'Light M', 'Classics', 'Other M',
        'Weather', 'Finance', 'Children', 'Social', 'Religion', 'Phone In', 'Travel', 'Leisure',
        'Jazz', 'Country', 'Nation M', 'Oldies', 'Folk M', 'Document', 'Alarm T', 'Alarm'
    ];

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

    // Internal state synchronized from cockpit-fm.js
    const state = {
        freq: 87.5,
        ant: 0,
        sig: 0,
        snr: 0,
        usn: 0,
        wam: 0,
        aci: null,
        bw: '0',
        bwKhz: 0,
        bwReal: false,
        hwTelemetry: false,
        ifOffset: null,
        mod: null,
        fmDevKhz: null,
        fmDevPeakKhz: 0,
        rfAgc: 0,
        rfAgcIn: 0,
        rfAgcFeedback: 0,
        rfOverload: false,
        dspSoftmute: null,
        dspHighcut: null,
        dspStereoBlend: null,
        dspStHiBlend: null,
        st: false,
        stForced: false,
        rds: false,
        rdsQuality: 0,
        rdsBlocks: { a: null, b: null, c: null, d: null },
        rdsErrSeq: 0,
        pi: '',
        vuL: 0,
        vuR: 0,
        stereoDiff: 0,
        mpxDev: 0,
        mpxPeak: 0,
        mpxDbr: -20.0,
        spectrum: [],
        spectrumTimestamp: 0,
        spectrumScanning: false,
        signalUnit: 'dbf',
        minFreq: 87.5,
        maxFreq: 108.0,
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

    const PACS_BW_TABLE = [56, 64, 72, 84, 97, 114, 133, 151, 168, 184, 200, 217, 236, 254, 287, 311];

    // Real-time DX & Audio Analyzer panel state (RF DX / AUDIO FFT / SPLIT VIEW / DSP LAB)
    let dxPanelMode = readStorage('ng_dx_panel_mode', 'split');
    if (!['rf', 'audio', 'split', 'lab'].includes(dxPanelMode)) dxPanelMode = 'split';
    const DX_HISTORY_MAX = 240; // 60 seconds @ 4 Hz (250 ms)
    let dxHistory = [];
    let dxLastSampleMs = 0;
    let dxLastRdsErrSeq = 0;
    let dxPendingRdsErr = false;

    const AUDIO_VIS_STYLES = ['rta31', 'curve', 'scope'];
    let audioVisStyle = readStorage('ng_dx_audio_style', 'rta31');
    if (!AUDIO_VIS_STYLES.includes(audioVisStyle)) audioVisStyle = 'rta31';

    const RTA_31_CENTERS = [
        20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160,
        200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
        2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 15000, 16000
    ];
    const rtaSmooth = new Float32Array(RTA_31_CENTERS.length).fill(-78);
    const rtaPeak = new Float32Array(RTA_31_CENTERS.length).fill(-78);
    const rtaPeakUntil = new Float64Array(RTA_31_CENTERS.length).fill(0);

    const FFT_PEAK_BINS = 128;
    const fftPeakHold = new Float32Array(FFT_PEAK_BINS).fill(-85);
    const fftPeakHoldUntil = new Float64Array(FFT_PEAK_BINS).fill(0);
    let lastAudioPeakText = '';
    let smoothCorr = 0;
    let gonioHistory = [];
    let smoothDevKhz = 0;
    let smoothOffKhz = 0;

    let tuneCb = null;
    let scanCb = null;
    let cmdCb = null;
    let labSliderDragging = false;
    let pacsDebounceTimer = null;
    let modDebounceTimer = null;

    // Spectrum display controls
    let specRbwMode = readStorage('ng_spec_rbw_mode', 'med');
    if (!SPEC_RBW_MODES.includes(specRbwMode)) specRbwMode = 'med';
    let specAutoScale = readStorage('ng_spec_autoscale', '1') !== '0';
    let specRangeMode = readStorage('ng_spec_range', 'dyn');
    if (!SPEC_RANGE_MODES.includes(specRangeMode)) specRangeMode = 'dyn';
    let specHoldEnabled = false;
    let specHoldOutline = [];
    let wfEnabled = readStorage('ng_spec_wf', '1') !== '0';
    let wfPaused = false;
    let specMarkedFreqs = [];
    let spectrumDisplayCache = null;
    let spectrumDisplayCacheMode = '';
    let spectrumHoverPos = null;

    // Offscreen waterfall buffer
    const wfCanvas = document.createElement('canvas');
    wfCanvas.width = 900;
    wfCanvas.height = 80;
    const wfCtx = wfCanvas.getContext('2d');
    let lastWfDrawMs = 0;

    // Smooth MPX indicators
    let mpxPilotSmooth = 0;
    let mpxRdsSmooth = 0;
    let lastAfDigest = '';
    let lastEonDigest = '';

    // =========================================================================
    // SIGNAL CONVERSION & RBW SPECTRAL SHAPING
    // =========================================================================
    function convertSignalFromDbf(dbf, unit) {
        if (unit === 'dbuv') return dbf - 11.25;
        if (unit === 'dbm') return dbf - 120.0;
        return dbf;
    }

    function getUnitLabel(unit) {
        if (unit === 'dbuv') return 'dBµV';
        if (unit === 'dbm') return 'dBm';
        return 'dBf';
    }

    function buildNarrowRbwSpectrum(pts, mode) {
        if (!Array.isArray(pts) || pts.length < 3) return pts || [];
        const cfg = mode === 'narrow'
            ? { halfKeep: 0.16, gridKeep: 0.34, valleyKeep: 0.25, waistDf: 0.018, waistFrac: 0.20, minProm: 2.0, peakMin: 5.0 }
            : { halfKeep: 0.28, gridKeep: 0.52, valleyKeep: 0.42, waistDf: 0.022, waistFrac: 0.34, minProm: 1.8, peakMin: 4.5 };

        const n = pts.length;
        const trimmed = new Array(n);

        for (let k = 0; k < n; k++) {
            const curr = pts[k].sig;
            const prev = k > 0 ? pts[k - 1].sig : curr;
            const next = k < n - 1 ? pts[k + 1].sig : curr;
            const isGrid = (Math.round(pts[k].freq * 100) % 10) === 0;
            const prevIsGrid = k > 0 ? (Math.round(pts[k - 1].freq * 100) % 10) === 0 : false;

            let isPeak = (k === 0 && curr > next) ||
                (k === n - 1 && curr > prev) ||
                (curr > prev && curr > next) ||
                (curr === next && curr > prev && isGrid) ||
                (curr === prev && curr > next && !prevIsGrid);

            if (isPeak) {
                let localMax = curr;
                for (let j = Math.max(0, k - 2); j <= Math.min(n - 1, k + 2); j++) {
                    if (pts[j].sig > localMax) localMax = pts[j].sig;
                }
                const localProm = curr - Math.min(prev, next);
                if (localMax - curr >= 7 && localProm < 3.0) isPeak = false;
            }

            if (isPeak) {
                trimmed[k] = curr;
                continue;
            }

            let leftMin = curr;
            for (let j = Math.max(0, k - 4); j < k; j++) if (pts[j].sig < leftMin) leftMin = pts[j].sig;
            let rightMin = curr;
            for (let j = k + 1; j <= Math.min(n - 1, k + 4); j++) if (pts[j].sig < rightMin) rightMin = pts[j].sig;

            const keepFrac = isGrid ? cfg.gridKeep : cfg.halfKeep;
            if (prev > curr && next < prev) {
                trimmed[k] = rightMin + keepFrac * Math.max(0, curr - rightMin);
            } else if (next > curr && prev < next) {
                trimmed[k] = leftMin + keepFrac * Math.max(0, curr - leftMin);
            } else {
                const valleyFloor = Math.min(leftMin, rightMin);
                trimmed[k] = valleyFloor + cfg.valleyKeep * Math.max(0, curr - valleyFloor);
            }
        }

        const out = [];
        for (let k = 0; k < n; k++) {
            const f = pts[k].freq;
            const s = trimmed[k];
            const adjL = k > 0 ? trimmed[k - 1] : s;
            const adjR = k < n - 1 ? trimmed[k + 1] : s;
            const isGenuinePeak = (s >= adjL && s >= adjR && (s > adjL || s > adjR));
            const minAdj = Math.min(adjL, adjR);
            const prom = s - Math.max(adjL, adjR);

            if (isGenuinePeak && prom >= cfg.minProm && k > 0 && k < n - 1) {
                const dfL = Math.min(cfg.waistDf, (f - pts[k - 1].freq) * 0.46);
                const dfR = Math.min(cfg.waistDf, (pts[k + 1].freq - f) * 0.46);
                if (dfL > 0.004) {
                    out.push({ freq: Number((f - dfL).toFixed(3)), sig: Number((adjL + cfg.waistFrac * (s - adjL)).toFixed(1)), peak: false });
                }
                out.push({ freq: f, sig: Number(s.toFixed(1)), peak: (s - minAdj) >= cfg.peakMin, prom: Number((s - minAdj).toFixed(1)) });
                if (dfR > 0.004) {
                    out.push({ freq: Number((f + dfR).toFixed(3)), sig: Number((adjR + cfg.waistFrac * (s - adjR)).toFixed(1)), peak: false });
                }
            } else {
                out.push({ freq: f, sig: Number(s.toFixed(1)), peak: false });
            }
        }
        return out;
    }

    function sampleCurveAtFreq(pts, targetFreq) {
        if (!Array.isArray(pts) || pts.length < 2) return null;
        if (targetFreq <= pts[0].freq) return pts[0].sig;
        const last = pts[pts.length - 1];
        if (targetFreq >= last.freq) return last.sig;
        let lo = 0;
        let hi = pts.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (pts[mid].freq <= targetFreq) lo = mid;
            else hi = mid;
        }
        const a = pts[lo];
        const b = pts[hi];
        const span = b.freq - a.freq;
        if (span <= 0) return a.sig;
        const t = (targetFreq - a.freq) / span;
        return a.sig + (b.sig - a.sig) * t;
    }

    function thermalColor(amp) {
        const a = Math.max(0, Math.min(1, amp));
        if (a < 0.20) {
            const t = a / 0.20;
            return [Math.round(3 + t * 5), Math.round(14 + t * 44), Math.round(42 + t * 118)];
        }
        if (a < 0.45) {
            const t = (a - 0.20) / 0.25;
            return [Math.round(8 + t * 14), Math.round(58 + t * 142), Math.round(160 - t * 65)];
        }
        if (a < 0.72) {
            const t = (a - 0.45) / 0.27;
            return [Math.round(22 + t * 198), Math.round(200 + t * 30), Math.round(95 - t * 85)];
        }
        const t = (a - 0.72) / 0.28;
        return [Math.round(220 + t * 35), Math.round(230 - t * 198), Math.round(10 + t * 12)];
    }

    function syncCanvasDpr(canvas, ctx) {
        if (!canvas || !ctx) return null;
        const rect = canvas.getBoundingClientRect();
        const W = Math.floor(rect.width);
        const H = Math.floor(rect.height);
        if (W < 10 || H < 10) return null;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const physW = Math.round(W * dpr);
        const physH = Math.round(H * dpr);
        if (canvas.width !== physW || canvas.height !== physH) {
            canvas.width = physW;
            canvas.height = physH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { W, H, dpr, physW, physH };
    }

    function getSpectrumLayout(W, H) {
        const xOffset = 36;
        const rightPad = 10;
        const topPad = 14;
        const wfH = wfEnabled ? Math.max(46, Math.round(H * 0.28)) : 0;
        const specH = H - wfH;
        const baseY = specH - 18;
        const minFreq = state.minFreq;
        const maxFreq = state.maxFreq;
        const freqSpan = Math.max(1, maxFreq - minFreq);
        const plotW = Math.max(20, W - xOffset - rightPad);
        const plotH = Math.max(20, baseY - topPad);
        const xScale = plotW / freqSpan;
        return { xOffset, rightPad, topPad, specH, wfH, baseY, minFreq, maxFreq, freqSpan, plotW, plotH, xScale };
    }

    function computeSpectrumBounds(pts) {
        if (!Array.isArray(pts) || pts.length < 2) {
            return { floorDbf: 0, ceilDbf: 90 };
        }
        const sigs = pts.map((p) => p.sig).sort((a, b) => a - b);
        const p15 = sigs[Math.floor(sigs.length * 0.15)];
        const maxS = sigs[sigs.length - 1];

        let floorDbf = specAutoScale ? Math.max(-5, Math.floor((p15 - 3) / 5) * 5) : 0;
        let ceilDbf;
        if (specRangeMode === '80') {
            ceilDbf = floorDbf + 80;
        } else if (specRangeMode === 'dx') {
            ceilDbf = Math.max(floorDbf + 35, Math.min(floorDbf + 55, Math.ceil((maxS + 4) / 5) * 5));
        } else {
            ceilDbf = Math.max(floorDbf + 45, Math.min(115, Math.ceil((maxS + 8) / 10) * 10));
        }
        if (ceilDbf - floorDbf < 20) ceilDbf = floorDbf + 20;
        return { floorDbf, ceilDbf };
    }

    function findSpectrumHoverPoint(pts, snapFreq) {
        if (!Array.isArray(pts) || pts.length === 0) return null;
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < pts.length; i++) {
            const d = Math.abs(pts[i].freq - snapFreq);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return { freq: snapFreq, rawFreq: pts[bestIdx].freq, sigDbf: pts[bestIdx].sig };
    }

    // =========================================================================
    // HEADER TOOLBAR UPDATES
    // =========================================================================
    function updateToolbarUi() {
        const wrap = el('ng-spectrum-wrap');
        if (wrap) wrap.classList.toggle('with-wf', wfEnabled);

        const bandPill = el('ng-spectrum-status-text');
        if (bandPill) {
            bandPill.textContent = `${state.minFreq.toFixed(1)} - ${state.maxFreq.toFixed(1)} MHz`;
        }

        const rbwBtn = el('ng-spec-rbw-btn');
        if (rbwBtn) {
            rbwBtn.classList.toggle('active', specRbwMode === 'med');
            rbwBtn.classList.toggle('cyan', specRbwMode === 'narrow');
            rbwBtn.textContent = specRbwMode === 'med'
                ? '[ RBW 32k ]'
                : (specRbwMode === 'narrow' ? '[ NARROW ]' : '[ RBW 56k ]');
        }

        const autoBtn = el('ng-spec-autoscale-btn');
        if (autoBtn) autoBtn.classList.toggle('active', specAutoScale);

        const rangeLbl = el('ng-spec-range-lbl');
        if (rangeLbl) {
            rangeLbl.textContent = specRangeMode === '80' ? '80 dB' : (specRangeMode === 'dx' ? 'DX+' : 'DYN');
        }

        const holdBtn = el('ng-spec-hold-btn');
        if (holdBtn) holdBtn.classList.toggle('active', specHoldEnabled);

        const wfBtn = el('ng-spec-wf-btn');
        if (wfBtn) wfBtn.classList.toggle('active', wfEnabled);

        const pauseBtn = el('ng-spec-pause-btn');
        const pauseIco = el('ng-spec-pause-ico');
        if (pauseBtn) {
            pauseBtn.hidden = !wfEnabled;
            pauseBtn.classList.toggle('paused', wfPaused);
        }
        if (pauseIco) pauseIco.textContent = wfPaused ? '▶' : '||';

        const scanBtn = el('ng-spectrum-scan-btn');
        if (scanBtn) {
            scanBtn.classList.toggle('scanning', state.spectrumScanning);
            scanBtn.textContent = state.spectrumScanning ? `[ ${i18n().t('spec_scanning_lbl')} ]` : '[ SCAN ]';
        }
    }

    // =========================================================================
    // CANVAS 1: WIDEBAND RF SPECTRUM & WATERFALL
    // =========================================================================
    function drawRfSpectrumAndWaterfall(time) {
        const canvas = el('ng-rf-spectrum-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;

        const { W, H } = metrics;
        const layout = getSpectrumLayout(W, H);
        const { xOffset, topPad, specH, wfH, baseY, minFreq, maxFreq, freqSpan, plotW, plotH, xScale } = layout;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#030812';
        ctx.fillRect(0, 0, W, specH);

        const hasRealSpectrum = Array.isArray(state.spectrum) && state.spectrum.length >= 2;
        const pts = hasRealSpectrum ? state.spectrum : [];
        const { floorDbf, ceilDbf } = computeSpectrumBounds(pts);
        const sigSpan = Math.max(8, ceilDbf - floorDbf);
        const yScale = plotH / sigSpan;

        const freqToX = (f) => xOffset + (f - minFreq) * xScale;
        const sigToY = (s) => {
            const eff = (!specAutoScale && s < 0) ? 0 : s;
            const y = baseY - (eff - floorDbf) * yScale;
            return Math.max(topPad, Math.min(baseY, y));
        };

        // 1. Horizontal Y-Axis grid & labels
        const floorDisp = convertSignalFromDbf(floorDbf, state.signalUnit);
        const ceilDisp = convertSignalFromDbf(ceilDbf, state.signalUnit);
        const dispSpan = Math.max(8, ceilDisp - floorDisp);
        const tickStep = dispSpan > 85 ? 20 : (dispSpan > 32 ? 10 : 5);
        const firstTick = Math.ceil((floorDisp + 0.5) / tickStep) * tickStep;

        ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';

        const yTicks = [];
        for (let v = firstTick; v <= ceilDisp + 0.1; v += tickStep) {
            const frac = (v - floorDisp) / dispSpan;
            const sy = Math.round(baseY - frac * plotH) + 0.5;
            if (sy >= topPad - 2 && sy <= baseY - 2) {
                yTicks.push({ sy, label: String(Math.round(v)) });
            }
        }

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1;
        ctx.setLineDash([1, 2]);
        ctx.beginPath();
        for (const yt of yTicks) {
            ctx.moveTo(xOffset, yt.sy);
            ctx.lineTo(xOffset + plotW, yt.sy);
        }
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = '#b9eaf2';
        for (const yt of yTicks) {
            ctx.fillText(yt.label, xOffset - 6, yt.sy);
        }
        ctx.fillStyle = specAutoScale ? '#68e2d8' : '#85a9bd';
        ctx.fillText(String(Math.round(floorDisp)), xOffset - 6, baseY);

        // 2. Vertical Frequency Markers
        const freqStep = (1.0 * xScale >= 42) ? 1 : 2;
        const startFreq = Math.ceil(minFreq / freqStep) * freqStep;

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
        ctx.setLineDash([1, 2]);
        ctx.beginPath();
        for (let f = startFreq; f < maxFreq; f += freqStep) {
            if (f <= minFreq + 0.05) continue;
            const gx = Math.round(freqToX(f)) - 0.5;
            ctx.moveTo(gx, topPad);
            ctx.lineTo(gx, baseY);
        }
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#9fe2ee';
        for (let f = startFreq; f < maxFreq; f += freqStep) {
            if (f <= minFreq + 0.05) continue;
            const gx = Math.round(freqToX(f)) - 0.5;
            ctx.fillText(f.toFixed(1), gx, specH - 4);
        }
        ctx.textAlign = 'left';

        // 3. Shaped Spectrum Curve
        const isShaped = specRbwMode !== '56k';
        let drawPts = pts;
        if (hasRealSpectrum && isShaped) {
            if (!Array.isArray(spectrumDisplayCache) || spectrumDisplayCache.length < 2 || spectrumDisplayCacheMode !== specRbwMode) {
                spectrumDisplayCache = buildNarrowRbwSpectrum(pts, specRbwMode);
                spectrumDisplayCacheMode = specRbwMode;
            }
            drawPts = spectrumDisplayCache;
        }

        if (hasRealSpectrum && drawPts.length >= 2) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(xOffset, topPad - 1, plotW, plotH + 2);
            ctx.clip();

            const grad = ctx.createLinearGradient(0, baseY, 0, topPad);
            grad.addColorStop(0.00, '#0038e6');
            grad.addColorStop(0.26, '#18d442');
            grad.addColorStop(0.54, '#d4e200');
            grad.addColorStop(0.78, '#ff4800');
            grad.addColorStop(1.00, '#ff1828');

            ctx.beginPath();
            ctx.moveTo(freqToX(drawPts[0].freq), baseY);
            for (let i = 0; i < drawPts.length; i++) {
                ctx.lineTo(freqToX(drawPts[i].freq), sigToY(drawPts[i].sig));
            }
            ctx.lineTo(freqToX(drawPts[drawPts.length - 1].freq), baseY);
            ctx.closePath();
            ctx.fillStyle = grad;
            ctx.fill();

            ctx.beginPath();
            ctx.moveTo(freqToX(drawPts[0].freq), sigToY(drawPts[0].sig));
            for (let i = 1; i < drawPts.length; i++) {
                ctx.lineTo(freqToX(drawPts[i].freq), sigToY(drawPts[i].sig));
            }
            ctx.strokeStyle = grad;
            ctx.lineWidth = 1.8;
            ctx.lineJoin = 'round';
            ctx.stroke();
            ctx.restore();

            // Collision-free peak frequency labels
            if (isShaped) {
                const minLabelSig = floorDbf + Math.max(8, sigSpan * 0.22);
                const candidates = [];
                for (let i = 0; i < drawPts.length; i++) {
                    const p = drawPts[i];
                    if (p.peak && p.sig >= minLabelSig && p.freq >= minFreq + 0.05 && p.freq <= maxFreq - 0.05) {
                        candidates.push(p);
                    }
                }
                candidates.sort((a, b) => b.sig - a.sig);

                ctx.save();
                ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'alphabetic';
                const placed = [];

                for (let c = 0; c < candidates.length && placed.length < 36; c++) {
                    const pk = candidates[c];
                    const px = freqToX(pk.freq);
                    const py = sigToY(pk.sig);
                    const lbl = pk.freq.toFixed(1);
                    const tw = Math.ceil(ctx.measureText(lbl).width);
                    const lx = Math.max(xOffset + tw / 2 + 2, Math.min(xOffset + plotW - tw / 2 - 2, px));
                    const ly = Math.max(12, py - 5);
                    const x1 = lx - tw / 2 - 4;
                    const x2 = lx + tw / 2 + 4;
                    const y1 = ly - 10;
                    const y2 = ly + 2;

                    let overlap = false;
                    for (const bx of placed) {
                        if (Math.abs(px - bx.px) < 26) { overlap = true; break; }
                        if (!(bx.x2 + 2 < x1 || x2 + 2 < bx.x1 || bx.y2 + 2 < y1 || y2 + 2 < bx.y1)) {
                            overlap = true;
                            break;
                        }
                    }
                    if (overlap) continue;
                    placed.push({ x1, x2, y1, y2, px });

                    const rel = (pk.sig - floorDbf) / sigSpan;
                    ctx.lineWidth = 3;
                    ctx.strokeStyle = 'rgba(3, 8, 18, 0.92)';
                    ctx.strokeText(lbl, lx, ly);
                    ctx.fillStyle = rel >= 0.72 ? '#ff9c88' : (rel >= 0.45 ? '#eef888' : '#80f2d4');
                    ctx.fillText(lbl, lx, ly);
                }
                ctx.restore();
            }
        } else {
            ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = 'rgba(130, 210, 240, 0.75)';
            ctx.fillText(i18n().t('spec_idle_canvas'), xOffset + plotW / 2, topPad + plotH * 0.52);
            ctx.textAlign = 'left';
        }

        // 4. Right-click frequency markers
        if (specMarkedFreqs.length > 0) {
            ctx.strokeStyle = 'rgba(235, 235, 245, 0.6)';
            ctx.lineWidth = 1.4;
            for (const mf of specMarkedFreqs) {
                if (mf < minFreq || mf > maxFreq) continue;
                const mx = Math.round(freqToX(mf)) - 0.5;
                ctx.beginPath();
                ctx.moveTo(mx, topPad);
                ctx.lineTo(mx, baseY);
                ctx.stroke();
            }
        }

        // 5. Hold White Outline Reference Trace
        if (specHoldEnabled && specHoldOutline.length >= 2) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(xOffset, topPad - 1, plotW, plotH + 2);
            ctx.clip();
            ctx.strokeStyle = 'rgba(242, 248, 255, 0.92)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            for (let i = 0; i < specHoldOutline.length; i++) {
                const hx = freqToX(specHoldOutline[i].freq);
                const hy = sigToY(specHoldOutline[i].sig);
                if (i === 0) ctx.moveTo(hx, hy);
                else ctx.lineTo(hx, hy);
            }
            ctx.stroke();
            ctx.restore();
        }

        // 6. Scanning radar sweep beam
        if (state.spectrumScanning) {
            const sweepRel = (time * 0.42) % plotW;
            const sx = xOffset + sweepRel;
            const sGrad = ctx.createLinearGradient(sx - 56, 0, sx + 8, 0);
            sGrad.addColorStop(0, 'rgba(0, 240, 255, 0)');
            sGrad.addColorStop(1, 'rgba(0, 240, 255, 0.36)');
            ctx.fillStyle = sGrad;
            const rx = Math.max(xOffset, sx - 56);
            ctx.fillRect(rx, topPad, Math.min(xOffset + plotW, sx + 8) - rx, plotH);
        }

        // 7. Tuned channel ±0.1 MHz highlight strip
        if (state.freq >= minFreq - 0.1 && state.freq <= maxFreq + 0.1) {
            const leftX = Math.max(xOffset, freqToX(state.freq - 0.1));
            const rightX = Math.min(xOffset + plotW, freqToX(state.freq + 0.1));
            if (rightX > leftX) {
                ctx.fillStyle = 'rgba(220, 232, 250, 0.24)';
                ctx.fillRect(leftX, topPad, rightX - leftX, plotH);
                const cx = Math.round(freqToX(state.freq)) + 0.5;
                if (cx >= xOffset && cx <= xOffset + plotW) {
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(cx, topPad);
                    ctx.lineTo(cx, baseY);
                    ctx.stroke();
                }
            }
        }

        // 8. L-Shaped Axis Spine
        ctx.strokeStyle = 'rgba(190, 224, 236, 0.78)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(xOffset - 0.5, topPad);
        ctx.lineTo(xOffset - 0.5, baseY + 0.5);
        ctx.lineTo(xOffset + plotW + 0.5, baseY + 0.5);
        ctx.stroke();

        // 9. Thermal Waterfall Strip
        if (wfEnabled && wfH >= 24) {
            const wfBins = Math.min(1200, Math.max(400, Math.round(plotW)));
            const wfRows = Math.max(24, Math.round(wfH));
            if (wfCanvas.width !== wfBins || wfCanvas.height !== wfRows) {
                wfCanvas.width = wfBins;
                wfCanvas.height = wfRows;
                wfCtx.fillStyle = '#020814';
                wfCtx.fillRect(0, 0, wfBins, wfRows);
            }
            if (!wfPaused && hasRealSpectrum && (time - lastWfDrawMs >= 65)) {
                lastWfDrawMs = time;
                wfCtx.drawImage(wfCanvas, 0, 0, wfBins, wfRows - 1, 0, 1, wfBins, wfRows - 1);
                const rowImg = wfCtx.createImageData(wfBins, 1);
                for (let x = 0; x < wfBins; x++) {
                    const f = minFreq + (x / (wfBins - 1)) * freqSpan;
                    const sDbf = sampleCurveAtFreq(drawPts, f);
                    const amp = sDbf !== null ? Math.max(0.02, Math.min(0.98, (sDbf - floorDbf) / sigSpan)) : 0.02;
                    const [r, g, b] = thermalColor(amp);
                    const p = x * 4;
                    rowImg.data[p] = r;
                    rowImg.data[p + 1] = g;
                    rowImg.data[p + 2] = b;
                    rowImg.data[p + 3] = 255;
                }
                wfCtx.putImageData(rowImg, 0, 0);
            }

            ctx.fillStyle = '#020814';
            ctx.fillRect(0, specH, W, wfH);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(wfCanvas, xOffset, specH, plotW, wfH);
            ctx.imageSmoothingEnabled = true;

            ctx.strokeStyle = 'rgba(0, 235, 255, 0.55)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(xOffset, specH + 0.5);
            ctx.lineTo(xOffset + plotW, specH + 0.5);
            ctx.stroke();
        }

        // 10. Hover indicator & tooltip
        if (spectrumHoverPos && !state.spectrumScanning && hasRealSpectrum) {
            const mx = spectrumHoverPos.x;
            const my = spectrumHoverPos.y;
            if (mx >= xOffset && mx <= xOffset + plotW && my <= baseY) {
                const rawF = minFreq + (mx - xOffset) / xScale;
                const snapF = Math.round(rawF * 10) / 10;
                const hp = findSpectrumHoverPoint(pts, snapF);
                if (hp) {
                    const cx = freqToX(hp.freq);
                    const sampled = isShaped ? sampleCurveAtFreq(drawPts, hp.freq) : hp.sigDbf;
                    const cy = sigToY(sampled !== null ? sampled : hp.sigDbf);

                    ctx.beginPath();
                    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
                    ctx.fillStyle = 'rgba(0, 240, 255, 0.25)';
                    ctx.fill();
                    ctx.strokeStyle = '#ffffff';
                    ctx.lineWidth = 1.8;
                    ctx.stroke();

                    const dispSig = Math.round(convertSignalFromDbf(hp.sigDbf, state.signalUnit));
                    const tip = `${hp.freq.toFixed(1)} MHz · ${dispSig} ${getUnitLabel(state.signalUnit)}`;
                    ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
                    const tw = Math.ceil(ctx.measureText(tip).width) + 14;
                    const th = 22;
                    let tx = Math.round(cx + 10);
                    let ty = Math.round(cy - th - 8);
                    if (tx + tw > W - 6) tx = Math.round(mx - tw - 10);
                    if (tx < xOffset + 4) tx = xOffset + 4;
                    if (ty < 6) ty = Math.round(cy + 10);

                    ctx.fillStyle = 'rgba(6, 18, 36, 0.94)';
                    ctx.strokeStyle = 'rgba(0, 240, 255, 0.85)';
                    ctx.lineWidth = 1;
                    ctx.fillRect(tx + 0.5, ty + 0.5, tw, th);
                    ctx.strokeRect(tx + 0.5, ty + 0.5, tw, th);
                    ctx.fillStyle = '#e8faff';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(tip, tx + 7, ty + th / 2 + 0.5);
                    ctx.textBaseline = 'alphabetic';
                }
            }
        }
    }

    // =========================================================================
    // 100% REAL TEF6686 HARDWARE TELEMETRY & 48 kHz STEREO AUDIO ANALYZER
    // =========================================================================
    function setDxPanelMode(mode, persist = true) {
        if (!['rf', 'audio', 'split', 'lab'].includes(mode)) return;
        dxPanelMode = mode;
        if (persist) writeStorage('ng_dx_panel_mode', mode);

        const panel = el('ng-dx-panel');
        if (panel) panel.setAttribute('data-dx-mode', mode);

        const viewSplit = el('ng-dx-view-split');
        const viewRf = el('ng-dx-view-rf');
        const viewAudio = el('ng-dx-view-audio');
        const viewLab = el('ng-dx-view-lab');
        if (viewSplit) { viewSplit.hidden = (mode !== 'split'); viewSplit.classList.toggle('active', mode === 'split'); }
        if (viewRf) { viewRf.hidden = (mode !== 'rf'); viewRf.classList.toggle('active', mode === 'rf'); }
        if (viewAudio) { viewAudio.hidden = (mode !== 'audio'); viewAudio.classList.toggle('active', mode === 'audio'); }
        if (viewLab) { viewLab.hidden = (mode !== 'lab'); viewLab.classList.toggle('active', mode === 'lab'); }

        document.querySelectorAll('#ng-dx-mode-tabs .ng-dx-tab').forEach((btn) => {
            const active = btn.getAttribute('data-dx-tab') === mode;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });

        const titleEl = el('ng-dx-panel-title');
        if (titleEl) {
            if (mode === 'rf') titleEl.textContent = i18n().t('panel_dx_rf_title');
            else if (mode === 'audio') titleEl.textContent = i18n().t('panel_dx_audio_title');
            else if (mode === 'lab') titleEl.textContent = i18n().t('panel_dx_lab_title');
            else titleEl.textContent = i18n().t('panel_dx_title');
        }
        updateDxTelemetryDom();
        updateDspLabDom();
    }

    function pushDxHistorySample(nowMs) {
        if (nowMs - dxLastSampleMs < 250) return;
        dxLastSampleMs = nowMs;
        const bwVal = state.bwKhz >= 56 && state.bwKhz <= 311 ? state.bwKhz : (parseInt(state.bw, 10) >= 56000 ? Math.round(parseInt(state.bw, 10) / 1000) : 151);
        dxHistory.push({
            t: nowMs,
            wam: Math.max(0, Math.min(100, Number(state.wam) || 0)),
            usn: Math.max(0, Math.min(100, Number(state.usn) || 0)),
            bwKhz: bwVal,
            rdsErr: dxPendingRdsErr
        });
        dxPendingRdsErr = false;
        if (dxHistory.length > DX_HISTORY_MAX) {
            dxHistory.splice(0, dxHistory.length - DX_HISTORY_MAX);
        }
    }

    function formatHardwareChipBadge(hwInfo, hasHw) {
        if (hwInfo && hwInfo.detected && hwInfo.name) {
            const rawName = String(hwInfo.name).trim();
            const baseChip = rawName.split('/')[0] || 'TEF6686';
            const chipLabel = (baseChip === 'TEF6686' && hwInfo.hasV205) ? 'TEF6686A' : baseChip;
            const parts = [chipLabel];
            if (hwInfo.version > 0) parts.push(`V${hwInfo.version}`);
            if (hwInfo.patch) parts.push(hwInfo.patch);
            else if (hwInfo.hasFmsi) parts.push('FMSI');
            return {
                text: parts.join(' · '),
                title: `NXP ${rawName}${hwInfo.patch ? ' · ' + hwInfo.patch : ''} · ${(hwInfo.minKhz / 1000).toFixed(1)}–${(hwInfo.maxKhz / 1000).toFixed(1)} MHz${hwInfo.hasV205 ? ' · V205 DSP' : ' · V102'}${hwInfo.hasRawRds ? ' · 18-char RAW RDS' : ''}`,
                isLive: true
            };
        }
        if (hasHw) {
            return {
                text: 'TEF6686 · HW LIVE',
                title: 'NXP TEF6686 Live Hardware Register Telemetry',
                isLive: true
            };
        }
        return {
            text: 'TEF6686 · STD',
            title: 'Standard TEF6686 Tuner Interface',
            isLive: false
        };
    }

    function setRangeFillPercent(inputEl) {
        if (!inputEl) return;
        const min = Number(inputEl.min) || 0;
        const max = Number(inputEl.max) || 100;
        const val = Number(inputEl.value);
        const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
        inputEl.style.setProperty('--lab-pct', `${pct.toFixed(1)}%`);
    }

    function nearestPacsBwIdx(khz) {
        const target = Number(khz) || 236;
        let bestIdx = 12;
        let bestDiff = Infinity;
        for (let i = 0; i < PACS_BW_TABLE.length; i++) {
            const d = Math.abs(PACS_BW_TABLE[i] - target);
            if (d < bestDiff) {
                bestDiff = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    function updateDspLabDom() {
        const lab = state.dspLab || {};
        const hw = state.hwInfo || {};

        if (!labSliderDragging) {
            const adjEl = el('ng-lab-adj-range');
            const lowEl = el('ng-lab-low-range');
            const bwEl = el('ng-lab-nombw-range');
            const atkEl = el('ng-lab-atk-range');
            const modEl = el('ng-lab-mod-range');

            const adj = Math.max(500, Math.min(1500, Number(lab.pacsAdjSens) || 1000));
            const low = Math.max(500, Math.min(1500, Number(lab.pacsLowSens) || 1000));
            const bwIdx = nearestPacsBwIdx(lab.pacsNominalBw);
            const atk = Math.max(100, Math.min(400, Number(lab.pacsAttack) || 300));
            const mod = Math.max(400, Math.min(1330, Number(lab.pacsModBoost) || 950));

            if (adjEl) { adjEl.value = String(adj); setRangeFillPercent(adjEl); }
            if (lowEl) { lowEl.value = String(low); setRangeFillPercent(lowEl); }
            if (bwEl) { bwEl.value = String(bwIdx); setRangeFillPercent(bwEl); }
            if (atkEl) { atkEl.value = String(atk); setRangeFillPercent(atkEl); }
            if (modEl) { modEl.value = String(mod); setRangeFillPercent(modEl); }

            if (el('ng-lab-adj-val')) el('ng-lab-adj-val').textContent = String(adj);
            if (el('ng-lab-low-val')) el('ng-lab-low-val').textContent = String(low);
            if (el('ng-lab-nombw-val')) el('ng-lab-nombw-val').textContent = `${PACS_BW_TABLE[bwIdx]} kHz`;
            if (el('ng-lab-atk-val')) el('ng-lab-atk-val').textContent = String(atk);
            if (el('ng-lab-mod-val')) el('ng-lab-mod-val').textContent = String(mod);
        }

        const smMode = Math.max(0, Math.min(2, parseInt(lab.softMuteMode, 10) || 0));
        document.querySelectorAll('#ng-lab-sm-group .ng-lab-pill').forEach((b) => {
            b.classList.toggle('active', parseInt(b.getAttribute('data-sm'), 10) === smMode);
        });

        const hcMode = Math.max(0, Math.min(4, parseInt(lab.highCutMode, 10) || 0));
        document.querySelectorAll('#ng-lab-hc-group .ng-lab-pill').forEach((b) => {
            b.classList.toggle('active', parseInt(b.getAttribute('data-hc'), 10) === hcMode);
        });

        const sthbOn = lab.stHiBlend !== false;
        document.querySelectorAll('#ng-lab-sthb-group .ng-lab-pill').forEach((b) => {
            const want = b.getAttribute('data-sthb') === '1';
            b.classList.toggle('active', want === sthbOn);
        });

        const hasV205 = Boolean(hw.detected && hw.hasV205);
        const lockEl = el('ng-lab-v205-locked');
        const v205Box = el('ng-lab-v205-controls');
        if (lockEl) lockEl.hidden = hasV205;
        if (v205Box) v205Box.hidden = !hasV205;
        if (hasV205) {
            const hcOpt = Math.max(1, Math.min(3, parseInt(lab.highCutOptions, 10) || 1));
            document.querySelectorAll('#ng-lab-hcopt-group .ng-lab-pill').forEach((b) => {
                b.classList.toggle('active', parseInt(b.getAttribute('data-hcopt'), 10) === hcOpt);
            });
            const lcFix = parseInt(lab.lowCutFix, 10) || 0;
            const lcSnap = lcFix === 0 ? 0 : (lcFix >= 200 ? 250 : 150);
            document.querySelectorAll('#ng-lab-lcfix-group .ng-lab-pill').forEach((b) => {
                b.classList.toggle('active', parseInt(b.getAttribute('data-lcfix'), 10) === lcSnap);
            });
        }

        const agcIdx = Math.max(0, Math.min(3, parseInt(lab.rfAgcIdx, 10) || 0));
        document.querySelectorAll('#ng-lab-agc-group .ng-lab-pill').forEach((b) => {
            b.classList.toggle('active', parseInt(b.getAttribute('data-agc'), 10) === agcIdx);
        });

        const nbMode = Math.max(0, Math.min(3, parseInt(lab.nbMode, 10) || 0));
        document.querySelectorAll('#ng-lab-nb-group .ng-lab-pill').forEach((b) => {
            b.classList.toggle('active', parseInt(b.getAttribute('data-nb'), 10) === nbMode);
        });

        const fpBtn = el('ng-lab-firstpi-btn');
        if (fpBtn) {
            const on = Boolean(lab.rdsFirstPi);
            fpBtn.textContent = on ? 'ON' : 'OFF';
            fpBtn.classList.toggle('active', on);
        }

        const rawBadge = el('ng-lab-rds-raw-badge');
        if (rawBadge) {
            const rawOn = Boolean(hw.hasRawRds);
            rawBadge.textContent = rawOn ? '18-char RAW' : '16-char STD';
            rawBadge.classList.toggle('is-active', rawOn);
        }

        const prof = parseInt(lab.profile, 10);
        document.querySelectorAll('#ng-lab-preset-group .ng-lab-preset-btn').forEach((b) => {
            b.classList.toggle('active', parseInt(b.getAttribute('data-prof'), 10) === prof);
        });
    }

    function updateDxTelemetryDom() {
        const hasHw = Boolean(state.hwTelemetry || (state.hwInfo && state.hwInfo.detected));
        const badge = el('ng-dx-src-badge');
        const badgeText = el('ng-dx-src-text');
        const dot = el('ng-dx-live-dot');
        const chipInfo = formatHardwareChipBadge(state.hwInfo, state.hwTelemetry);
        if (badge) {
            if (badgeText) badgeText.textContent = chipInfo.text;
            else badge.textContent = chipInfo.text;
            badge.title = chipInfo.title;
            badge.classList.toggle('is-hw', chipInfo.isLive);
        }
        if (dot) dot.classList.toggle('is-hw', hasHw);

        const offAvail = state.ifOffset !== null && Number.isFinite(Number(state.ifOffset));
        const offVal = offAvail ? Number(state.ifOffset) : 0;
        const offStr = offAvail ? `${offVal > 0 ? '+' : ''}${offVal.toFixed(1)} kHz` : 'N/A';

        const devAvail = state.fmDevKhz !== null && Number.isFinite(Number(state.fmDevKhz));
        const devVal = devAvail ? Math.max(0, Number(state.fmDevKhz)) : 0;
        const devPk = Math.max(devVal, Number(state.fmDevPeakKhz) || 0);
        const modPct = state.mod !== null && Number.isFinite(Number(state.mod)) ? Math.round(Number(state.mod)) : Math.round((devVal / 75) * 100);
        const devStr = devAvail ? `${devVal.toFixed(1)} kHz` : 'N/A';
        const devFullStr = devAvail ? `${devVal.toFixed(1)} kHz (${modPct}%)` : 'N/A';

        const isAutoBw = String(state.bw) === '0';
        const bwNum = state.bwKhz >= 56 && state.bwKhz <= 311
            ? Math.round(state.bwKhz)
            : (parseInt(state.bw, 10) >= 56000 ? Math.round(parseInt(state.bw, 10) / 1000) : 0);
        const bwStr = bwNum > 0 ? `${bwNum} kHz` : '-- kHz';
        const bwTag = isAutoBw ? (state.bwReal ? 'AUTO' : 'EST') : 'FIX';

        const agcIn = Number(state.rfAgcIn) || 0;
        const agcFb = Number(state.rfAgcFeedback) || 0;
        const agcTot = Number(state.rfAgc) || (agcIn + agcFb);
        const agcOv = Boolean(state.rfOverload || agcTot >= 6.0);

        const stBlendAvail = state.dspStereoBlend !== null && Number.isFinite(Number(state.dspStereoBlend));
        const hcAvail = state.dspHighcut !== null && Number.isFinite(Number(state.dspHighcut));
        const smAvail = state.dspSoftmute !== null && Number.isFinite(Number(state.dspSoftmute));
        const stPct = stBlendAvail ? Math.round(Number(state.dspStereoBlend)) : null;
        const hcPct = hcAvail ? Math.round(Number(state.dspHighcut)) : null;
        const smPct = smAvail ? Math.round(Number(state.dspSoftmute)) : null;

        // SPLIT VIEW top hardware strip
        const spOffVal = el('ng-dx-sp-off-val');
        const spOffDot = el('ng-dx-sp-off-dot');
        if (spOffVal) spOffVal.textContent = offStr;
        if (spOffDot) {
            spOffDot.style.opacity = offAvail ? '1' : '0.25';
            const normOff = Math.max(-1, Math.min(1, offVal / 25));
            spOffDot.style.left = `${(50 + normOff * 46).toFixed(1)}%`;
            spOffDot.classList.toggle('is-warn', offAvail && Math.abs(offVal) >= 12);
        }

        const spDevVal = el('ng-dx-sp-dev-val');
        const spDevFill = el('ng-dx-sp-dev-fill');
        const spDevPk = el('ng-dx-sp-dev-pk');
        if (spDevVal) spDevVal.textContent = devStr;
        if (spDevFill) {
            spDevFill.style.width = `${devAvail ? Math.min(100, (devVal / 100) * 100).toFixed(1) : 0}%`;
            spDevFill.classList.toggle('is-over', devVal > 75);
        }
        if (spDevPk) {
            spDevPk.style.opacity = devAvail && devPk > 1 ? '1' : '0';
            spDevPk.style.left = `${Math.min(99, (devPk / 100) * 100).toFixed(1)}%`;
        }

        const spBwVal = el('ng-dx-sp-bw-val');
        const spBwTag = el('ng-dx-sp-bw-tag');
        if (spBwVal) spBwVal.textContent = bwStr;
        if (spBwTag) {
            spBwTag.textContent = bwTag;
            spBwTag.classList.toggle('is-manual', !isAutoBw);
        }

        const spAgcVal = el('ng-dx-sp-agc-val');
        const spAgcTag = el('ng-dx-sp-agc-tag');
        if (spAgcVal) spAgcVal.textContent = `IN ${agcIn.toFixed(1)} · FB ${agcFb.toFixed(1)} dB`;
        if (spAgcTag) {
            spAgcTag.textContent = agcOv ? 'OVLD' : 'OK';
            spAgcTag.classList.toggle('is-ovld', agcOv);
        }

        const setMiniVBar = (barId, lblId, prefix, pct) => {
            const b = el(barId);
            const l = el(lblId);
            if (b) b.style.height = `${pct !== null ? Math.max(4, Math.min(100, pct)) : 0}%`;
            if (l) l.textContent = pct !== null ? `${prefix} ${pct}%` : `${prefix} --`;
        };
        setMiniVBar('ng-dx-sp-st-bar', 'ng-dx-sp-st-lbl', 'ST', stPct);
        setMiniVBar('ng-dx-sp-hc-bar', 'ng-dx-sp-hc-lbl', 'HC', hcPct);
        setMiniVBar('ng-dx-sp-sm-bar', 'ng-dx-sp-sm-lbl', 'SM', smPct);

        const traceMeta = el('ng-dx-trace-meta');
        if (traceMeta) {
            traceMeta.textContent = `WAM ${Math.round(state.wam)}% · ${bwStr}`;
        }

        // RF DX VIEW telemetry cards
        const rfOffVal = el('ng-dx-rf-off-val');
        if (rfOffVal) rfOffVal.textContent = offStr;
        const rfDevVal = el('ng-dx-rf-dev-val');
        if (rfDevVal) {
            rfDevVal.textContent = devFullStr;
            rfDevVal.classList.toggle('is-over', devAvail && devVal > 75);
        }

        const rfAgcVal = el('ng-dx-rf-agc-val');
        const rfAgcSub = el('ng-dx-rf-agc-sub');
        const rfAgcPill = el('ng-dx-rf-agc-pill');
        const rfAgcBar = el('ng-dx-rf-agc-bar');
        if (rfAgcVal) rfAgcVal.textContent = `${agcTot.toFixed(1)} dB`;
        if (rfAgcSub) rfAgcSub.textContent = `IN ${agcIn.toFixed(1)} dB · FB ${agcFb.toFixed(1)} dB`;
        if (rfAgcPill) {
            rfAgcPill.textContent = agcOv ? 'ACTIVE' : 'LINEAR';
            rfAgcPill.classList.toggle('is-ovld', agcOv);
        }
        if (rfAgcBar) rfAgcBar.style.width = `${Math.min(100, (agcTot / 42) * 100).toFixed(1)}%`;

        const rfBwVal = el('ng-dx-rf-bw-val');
        const rfBwPill = el('ng-dx-rf-bw-pill');
        const rfBwBar = el('ng-dx-rf-bw-bar');
        const rfBwSub = el('ng-dx-rf-bw-sub');
        if (rfBwVal) rfBwVal.textContent = bwStr;
        if (rfBwPill) {
            rfBwPill.textContent = bwTag;
            rfBwPill.classList.toggle('is-manual', !isAutoBw);
        }
        if (rfBwSub) rfBwSub.textContent = state.aci !== null ? `ACI ${Math.round(state.aci)}% · 56–311 kHz` : '56 – 311 kHz';
        if (rfBwBar) {
            const bwPct = bwNum > 0 ? Math.max(4, Math.min(100, ((bwNum - 56) / (311 - 56)) * 100)) : 0;
            rfBwBar.style.width = `${bwPct.toFixed(1)}%`;
        }

        const rfStVal = el('ng-dx-rf-st-val');
        const rfStBar = el('ng-dx-rf-st-bar');
        if (rfStVal) rfStVal.textContent = stPct !== null ? `${stPct}%` : (state.st ? 'STEREO' : 'MONO');
        if (rfStBar) rfStBar.style.width = `${stPct !== null ? stPct : (state.st ? 100 : 0)}%`;

        const rfHcVal = el('ng-dx-rf-hc-val');
        const rfHcBar = el('ng-dx-rf-hc-bar');
        const rfHcBtn = el('ng-dx-rf-hc-pill-btn');
        if (rfHcVal) rfHcVal.textContent = hcPct !== null ? `${hcPct}%` : 'N/A';
        if (rfHcBar) rfHcBar.style.width = `${hcPct !== null ? hcPct : 0}%`;
        if (rfHcBtn) {
            const hcMode = Math.max(0, Math.min(4, parseInt(state.dspLab.highCutMode, 10) || 0));
            const estKhz = hcPct !== null ? (15.0 - (hcPct / 100) * 12.0).toFixed(1) : '15.0';
            const hcLabels = [
                `AUTO · ~${estKhz} kHz`,
                'OFF · 15.0 kHz',
                'DX · 4.0 kHz',
                'DX · 3.0 kHz',
                'VOICE · 2.2 kHz'
            ];
            rfHcBtn.textContent = hcLabels[hcMode];
            rfHcBtn.classList.toggle('is-amber', hcMode >= 2);
            rfHcBtn.classList.toggle('is-green', hcMode === 1);
            rfHcBtn.classList.toggle('is-cyan', hcMode === 0);
        }

        const rfSmVal = el('ng-dx-rf-sm-val');
        const rfSmBar = el('ng-dx-rf-sm-bar');
        const rfSmBtn = el('ng-dx-rf-sm-pill-btn');
        if (rfSmVal) rfSmVal.textContent = smPct !== null ? `${smPct}%` : 'N/A';
        if (rfSmBar) rfSmBar.style.width = `${smPct !== null ? smPct : 0}%`;
        if (rfSmBtn) {
            const smMode = Math.max(0, Math.min(2, parseInt(state.dspLab.softMuteMode, 10) || 0));
            const smLabels = ['OFF · 0 dB', 'DX · 6 dB', 'STD · 20 dB'];
            rfSmBtn.textContent = smLabels[smMode];
            rfSmBtn.classList.toggle('is-green', smMode === 0);
            rfSmBtn.classList.toggle('is-cyan', smMode === 1);
            rfSmBtn.classList.toggle('is-muted', smMode === 2);
        }

        // Real RDS 2-bit per-block hardware errors (FM cmd 131)
        const rdsSync = el('ng-dx-rf-rds-sync');
        if (rdsSync) {
            const q = Math.max(0, Math.min(100, Math.round(Number(state.rdsQuality) || 0)));
            rdsSync.textContent = state.rds ? `SYNC ${q}%` : 'IDLE';
            rdsSync.classList.toggle('is-ovld', !state.rds);
        }
        const blks = state.rdsBlocks || {};
        [['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']].forEach(([k, lbl]) => {
            const node = el(`ng-dx-rblk-${k}`);
            if (!node) return;
            const v = blks[k];
            node.classList.remove('err-0', 'err-1', 'err-2', 'err-3');
            if (v === null || v === undefined) {
                node.textContent = `${lbl}:-`;
            } else {
                const n = Math.max(0, Math.min(3, parseInt(v, 10) || 0));
                node.textContent = `${lbl}:${n}`;
                node.classList.add(`err-${n}`);
            }
        });
    }

    function updateAudioStyleHeader() {
        const spTitle = el('ng-dx-fft-title');
        const spBtn = el('ng-dx-fft-style-btn');
        const audTitle = el('ng-dx-aud-title');
        const audBtn = el('ng-dx-aud-style-btn');

        if (audioVisStyle === 'rta31') {
            if (spTitle) spTitle.textContent = 'AUDIO RTA 31-BAND';
            if (spBtn) spBtn.textContent = '1/3 · RTA LED';
            if (audTitle) audTitle.textContent = 'REAL AUDIO RTA (25 Hz – 16 kHz)';
            if (audBtn) audBtn.textContent = '1/3 · RTA 31-BAND LED';
        } else if (audioVisStyle === 'curve') {
            if (spTitle) spTitle.textContent = 'AUDIO SPECTRUM FFT';
            if (spBtn) spBtn.textContent = '2/3 · FFT CURVE';
            if (audTitle) audTitle.textContent = 'REAL AUDIO FFT (20 Hz – 16 kHz)';
            if (audBtn) audBtn.textContent = '2/3 · PRO FFT CURVE';
        } else {
            if (spTitle) spTitle.textContent = 'STEREO OSCILLOSCOPE';
            if (spBtn) spBtn.textContent = '3/3 · SCOPE L/R';
            if (audTitle) audTitle.textContent = 'REAL AUDIO OSCILLOSCOPE (48 kHz PCM)';
            if (audBtn) audBtn.textContent = '3/3 · STEREO SCOPE';
        }
    }

    function setAudioVisStyle(style, persist = true) {
        if (!AUDIO_VIS_STYLES.includes(style)) return;
        audioVisStyle = style;
        if (persist) writeStorage('ng_dx_audio_style', style);
        updateAudioStyleHeader();
    }

    function cycleAudioVisStyle() {
        const idx = AUDIO_VIS_STYLES.indexOf(audioVisStyle);
        const next = AUDIO_VIS_STYLES[(idx + 1) % AUDIO_VIS_STYLES.length];
        setAudioVisStyle(next, true);
    }

    function sampleStereoFftDb(freqL, freqR, nyquist, binCount, fLow, fHigh) {
        const raw0 = (fLow / nyquist) * binCount;
        const raw1 = (fHigh / nyquist) * binCount;
        if (raw1 - raw0 < 1.15) {
            const center = Math.max(1, Math.min(binCount - 1.001, (raw0 + raw1) * 0.5));
            const i0 = Math.floor(center);
            const i1 = Math.min(binCount - 1, i0 + 1);
            const frac = center - i0;
            const vL0 = Number.isFinite(freqL[i0]) ? freqL[i0] : -90;
            const vL1 = Number.isFinite(freqL[i1]) ? freqL[i1] : -90;
            const vR0 = Number.isFinite(freqR[i0]) ? freqR[i0] : -90;
            const vR1 = Number.isFinite(freqR[i1]) ? freqR[i1] : -90;
            const vL = vL0 + (vL1 - vL0) * frac;
            const vR = vR0 + (vR1 - vR0) * frac;
            return Math.max(vL, vR);
        }
        const b0 = Math.max(1, Math.min(binCount - 1, Math.floor(raw0)));
        const b1 = Math.max(b0, Math.min(binCount - 1, Math.ceil(raw1)));
        let maxDbVal = -90;
        for (let b = b0; b <= b1; b++) {
            const vL = Number.isFinite(freqL[b]) ? freqL[b] : -90;
            const vR = Number.isFinite(freqR[b]) ? freqR[b] : -90;
            const v = Math.max(vL, vR);
            if (v > maxDbVal) maxDbVal = v;
        }
        return maxDbVal;
    }

    function getRtaSegmentColor(frac) {
        if (frac < 0.16) return '#0d6b7c';
        if (frac < 0.36) return '#14b886';
        if (frac < 0.62) return '#1ef0ff';
        if (frac < 0.72) return '#8ee654';
        if (frac < 0.82) return '#facc15';
        if (frac < 0.90) return '#fb923c';
        return '#f43f5e';
    }

    function drawAudioRta31(ctx, W, H, stereoData, time, compact) {
        const padL = 26;
        const padR = 7;
        const padT = 8;
        const padB = 16;
        const plotW = Math.max(24, W - padL - padR);
        const plotH = Math.max(20, H - padT - padB);
        const baseY = padT + plotH;

        const minDb = -72;
        const maxDb = 0;
        const dbToY = (db) => padT + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * plotH;

        // Horizontal dB grid lines
        ctx.strokeStyle = 'rgba(70, 130, 180, 0.16)';
        ctx.lineWidth = 1;
        ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#6f96b8';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (const db of [0, -24, -48, -72]) {
            const y = Math.round(dbToY(db)) + 0.5;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(padL + plotW, y);
            ctx.stroke();
            ctx.fillText(String(db), padL - 4, y);
        }
        ctx.fillStyle = '#587fa1';
        ctx.fillText('dB', padL - 4, H - 5);

        const nBands = RTA_31_CENTERS.length;
        const stepX = plotW / nBands;
        const barGap = Math.max(1.5, Math.min(3.5, stepX * 0.24));
        const barW = Math.max(2, stepX - barGap);

        // X-axis labels aligned to exact band centers
        const labelMap = compact
            ? { 1: '25', 7: '100', 14: '500', 17: '1k', 23: '4k', 30: '16k' }
            : { 1: '25', 4: '50', 7: '100', 11: '250', 14: '500', 17: '1k', 20: '2k', 23: '4k', 26: '8k', 30: '16k' };
        ctx.fillStyle = '#6f96b8';
        ctx.textBaseline = 'alphabetic';
        for (const [idxStr, lbl] of Object.entries(labelMap)) {
            const idx = Number(idxStr);
            const cx = padL + idx * stepX + stepX * 0.5;
            if (idx >= nBands - 1) {
                ctx.textAlign = 'right';
                ctx.fillText(lbl, padL + plotW, H - 3);
            } else {
                ctx.textAlign = 'center';
                ctx.fillText(lbl, cx, H - 3);
            }
        }

        if (!stereoData || !stereoData.freqL || !stereoData.freqR) {
            for (let i = 0; i < nBands; i++) {
                rtaSmooth[i] = Math.max(-78, rtaSmooth[i] - 2.0);
                rtaPeak[i] = Math.max(-78, rtaPeak[i] - 1.5);
            }
            ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = 'rgba(126, 178, 218, 0.72)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(i18n().t('dx_audio_standby'), padL + plotW / 2, padT + plotH / 2);
            return;
        }

        const freqL = stereoData.freqL;
        const freqR = stereoData.freqR;
        const sr = stereoData.sampleRate || 48000;
        const nyquist = sr / 2;
        const binCount = freqL.length;

        const numSegs = Math.max(10, Math.min(18, Math.floor(plotH / 6.2)));
        const segGap = plotH < 105 ? 1.5 : 2.0;
        const segH = Math.max(2, (plotH - (numSegs - 1) * segGap) / numSegs);
        const octHalf = Math.pow(2, 1 / 6);

        for (let i = 0; i < nBands; i++) {
            const fc = RTA_31_CENTERS[i];
            const rawDb = sampleStereoFftDb(freqL, freqR, nyquist, binCount, fc / octHalf, fc * octHalf);
            const clamped = Math.max(minDb, Math.min(maxDb, rawDb));

            // Fast attack, smooth broadcast release
            if (clamped >= rtaSmooth[i]) {
                rtaSmooth[i] = rtaSmooth[i] + (clamped - rtaSmooth[i]) * 0.62;
            } else {
                rtaSmooth[i] = Math.max(clamped, rtaSmooth[i] - 1.85);
            }

            if (rtaSmooth[i] >= rtaPeak[i]) {
                rtaPeak[i] = rtaSmooth[i];
                rtaPeakUntil[i] = time + 850;
            } else if (time > rtaPeakUntil[i]) {
                rtaPeak[i] = Math.max(rtaSmooth[i], rtaPeak[i] - 0.65);
            }

            const norm = Math.max(0, Math.min(1, (rtaSmooth[i] - minDb) / (maxDb - minDb)));
            const litSegs = Math.round(norm * numSegs);
            const bx = padL + i * stepX + barGap * 0.5;

            for (let s = 0; s < litSegs; s++) {
                const sy = baseY - (s + 1) * segH - s * segGap;
                ctx.fillStyle = getRtaSegmentColor(s / Math.max(1, numSegs - 1));
                ctx.fillRect(bx, sy, barW, segH);
            }

            // Floating white peak-hold LED cap
            const peakNorm = Math.max(0, Math.min(1, (rtaPeak[i] - minDb) / (maxDb - minDb)));
            const peakSeg = Math.min(numSegs - 1, Math.floor(peakNorm * numSegs));
            if (peakNorm > 0.03) {
                const py = baseY - (peakSeg + 1) * segH - peakSeg * segGap;
                ctx.save();
                ctx.fillStyle = '#ffffff';
                ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
                ctx.shadowBlur = 4;
                ctx.fillRect(bx, py, barW, Math.max(1.8, segH * 0.65));
                ctx.restore();
            }
        }
    }

    function drawAudioProCurve(ctx, W, H, stereoData, time, compact) {
        const padL = 26;
        const padR = 8;
        const padT = 8;
        const padB = 16;
        const plotW = Math.max(24, W - padL - padR);
        const plotH = Math.max(20, H - padT - padB);
        const baseY = padT + plotH;

        const minDb = -72;
        const maxDb = 0;
        const fMin = 20;
        const fMax = 16500;
        const logMin = Math.log10(fMin);
        const logSpan = Math.log10(fMax) - logMin;
        const freqToX = (hz) => padL + ((Math.log10(Math.max(fMin, Math.min(fMax, hz))) - logMin) / logSpan) * plotW;
        const dbToY = (db) => padT + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * plotH;

        ctx.strokeStyle = 'rgba(70, 130, 180, 0.16)';
        ctx.lineWidth = 1;
        ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#6f96b8';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';

        for (const db of [0, -24, -48, -72]) {
            const y = Math.round(dbToY(db)) + 0.5;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(padL + plotW, y);
            ctx.stroke();
            ctx.fillText(String(db), padL - 4, y);
        }
        ctx.fillStyle = '#587fa1';
        ctx.fillText('dB', padL - 4, H - 5);

        const hzMarks = compact
            ? [{ f: 50, lbl: '50' }, { f: 200, lbl: '200' }, { f: 1000, lbl: '1k' }, { f: 4000, lbl: '4k' }, { f: 10000, lbl: '10k' }, { f: 16000, lbl: '16k' }]
            : [{ f: 20, lbl: '20' }, { f: 50, lbl: '50' }, { f: 100, lbl: '100' }, { f: 200, lbl: '200' }, { f: 500, lbl: '500' }, { f: 1000, lbl: '1k' }, { f: 2000, lbl: '2k' }, { f: 5000, lbl: '5k' }, { f: 10000, lbl: '10k' }, { f: 16000, lbl: '16k' }];
        ctx.fillStyle = '#6f96b8';
        ctx.textBaseline = 'alphabetic';
        for (const m of hzMarks) {
            const x = Math.round(freqToX(m.f)) + 0.5;
            ctx.beginPath();
            ctx.moveTo(x, padT);
            ctx.lineTo(x, baseY);
            ctx.stroke();
            if (m.f <= fMin + 1) {
                ctx.textAlign = 'left';
                ctx.fillText(m.lbl, padL + 2, H - 3);
            } else if (m.f >= 15500) {
                ctx.textAlign = 'right';
                ctx.fillText(m.lbl, padL + plotW, H - 3);
            } else {
                ctx.textAlign = 'center';
                ctx.fillText(m.lbl, x, H - 3);
            }
        }

        // 15 kHz FM broadcast cutoff reference line
        const x15k = Math.round(freqToX(15000)) + 0.5;
        ctx.save();
        ctx.strokeStyle = 'rgba(200, 232, 255, 0.45)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x15k, padT);
        ctx.lineTo(x15k, baseY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '700 8px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = 'rgba(200, 232, 255, 0.72)';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillText('FM 15k', x15k - 3, padT + 2);
        ctx.restore();

        if (!stereoData || !stereoData.freqL || !stereoData.freqR) {
            lastAudioPeakText = '';
            for (let i = 0; i < FFT_PEAK_BINS; i++) {
                fftPeakHold[i] = Math.max(-78, fftPeakHold[i] - 1.2);
            }
            ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = 'rgba(126, 178, 218, 0.72)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(i18n().t('dx_audio_standby'), padL + plotW / 2, padT + plotH / 2);
            return;
        }

        const freqL = stereoData.freqL;
        const freqR = stereoData.freqR;
        const sr = stereoData.sampleRate || 48000;
        const nyquist = sr / 2;
        const binCount = freqL.length;

        const pts = new Array(FFT_PEAK_BINS);
        let domDb = -90;
        let domHz = 0;

        for (let i = 0; i < FFT_PEAK_BINS; i++) {
            const frac0 = i / (FFT_PEAK_BINS - 1);
            const frac1 = Math.min(1, (i + 1) / (FFT_PEAK_BINS - 1));
            const f0 = Math.pow(10, logMin + frac0 * logSpan);
            const f1 = Math.pow(10, logMin + frac1 * logSpan);
            const maxDbVal = sampleStereoFftDb(freqL, freqR, nyquist, binCount, f0, f1);
            const clamped = Math.max(minDb, Math.min(maxDb, maxDbVal));

            if (f0 >= 35 && clamped > domDb) {
                domDb = clamped;
                domHz = (f0 + f1) * 0.5;
            }

            if (clamped >= fftPeakHold[i]) {
                fftPeakHold[i] = clamped;
                fftPeakHoldUntil[i] = time + 1100;
            } else if (time > fftPeakHoldUntil[i]) {
                fftPeakHold[i] = Math.max(clamped, fftPeakHold[i] - 0.35);
            }
            pts[i] = {
                x: padL + frac0 * plotW,
                y: dbToY(clamped),
                yp: dbToY(fftPeakHold[i])
            };
        }

        if (domHz > 0 && domDb > -68) {
            const hzStr = domHz >= 1000 ? `${(domHz / 1000).toFixed(2)} kHz` : `${Math.round(domHz)} Hz`;
            lastAudioPeakText = `PK ${hzStr} (${Math.round(domDb)} dB)`;
        } else {
            lastAudioPeakText = '';
        }

        // Glowing cyan-to-emerald vertical gradient fill
        const grad = ctx.createLinearGradient(0, padT, 0, baseY);
        grad.addColorStop(0.0, 'rgba(56, 245, 255, 0.72)');
        grad.addColorStop(0.50, 'rgba(20, 210, 195, 0.34)');
        grad.addColorStop(1.0, 'rgba(10, 95, 85, 0.06)');

        ctx.beginPath();
        ctx.moveTo(pts[0].x, baseY);
        for (let i = 0; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[pts.length - 1].x, baseY);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        // Crisp electric cyan live curve
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
            if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
            else ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.strokeStyle = '#38f5ff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // White dotted peak-hold envelope
        ctx.save();
        ctx.setLineDash([2, 2.5]);
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
            if (i === 0) ctx.moveTo(pts[i].x, pts[i].yp);
            else ctx.lineTo(pts[i].x, pts[i].yp);
        }
        ctx.strokeStyle = 'rgba(240, 250, 255, 0.85)';
        ctx.lineWidth = 1.15;
        ctx.stroke();
        ctx.restore();
    }

    function drawAudioStereoScope(ctx, W, H, stereoData, compact) {
        const padL = 28;
        const padR = 8;
        const padT = 8;
        const padB = 10;
        const plotW = Math.max(24, W - padL - padR);
        const plotH = Math.max(20, H - padT - padB);
        const midY = padT + plotH * 0.5;
        const ampScale = (plotH * 0.44);
        const clipTopY = Math.round(midY - ampScale) + 0.5;
        const clipBotY = Math.round(midY + ampScale) + 0.5;

        // Vertical time-base graticule
        ctx.strokeStyle = 'rgba(70, 130, 180, 0.14)';
        ctx.lineWidth = 1;
        const vDivs = compact ? 8 : 12;
        for (let i = 0; i <= vDivs; i++) {
            const x = Math.round(padL + (i / vDivs) * plotW) + 0.5;
            ctx.beginPath();
            ctx.moveTo(x, padT);
            ctx.lineTo(x, padT + plotH);
            ctx.stroke();
        }
        // Subtle 0.5 horizontal divisions
        for (const frac of [-0.5, 0.5]) {
            const y = Math.round(midY - frac * ampScale) + 0.5;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(padL + plotW, y);
            ctx.stroke();
        }

        // Center 0.0 axis
        ctx.strokeStyle = 'rgba(110, 175, 225, 0.34)';
        ctx.beginPath();
        ctx.moveTo(padL, Math.round(midY) + 0.5);
        ctx.lineTo(padL + plotW, Math.round(midY) + 0.5);
        ctx.stroke();

        // Dashed +1.0 / -1.0 CLIP reference lines
        ctx.save();
        ctx.strokeStyle = 'rgba(130, 180, 220, 0.32)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, clipTopY);
        ctx.lineTo(padL + plotW, clipTopY);
        ctx.moveTo(padL, clipBotY);
        ctx.lineTo(padL + plotW, clipBotY);
        ctx.stroke();
        ctx.restore();

        // Left scale labels
        ctx.font = '600 8px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#6f96b8';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText('+1.0', padL - 3, clipTopY);
        ctx.fillText('0.0', padL - 3, midY);
        ctx.fillText('-1.0', padL - 3, clipBotY);

        if (!compact) {
            ctx.textAlign = 'left';
            ctx.fillStyle = 'rgba(130, 180, 220, 0.58)';
            ctx.fillText('CLIP', padL + 4, clipTopY);
            ctx.fillText('CLIP', padL + 4, clipBotY);
        }

        // L / R color legend pill in top-right of canvas
        ctx.font = '700 8px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#28f78d';
        ctx.fillText('R', padL + plotW - 3, padT + 1);
        ctx.fillStyle = '#38f5ff';
        ctx.fillText('L', padL + plotW - 14, padT + 1);

        if (!stereoData || !stereoData.waveL || !stereoData.waveR) {
            ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = 'rgba(126, 178, 218, 0.72)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(i18n().t('dx_audio_standby'), padL + plotW / 2, midY);
            return;
        }

        const wL = stereoData.waveL;
        const wR = stereoData.waveR;
        const len = Math.min(wL.length, wR.length);
        const winSamples = Math.min(len - 2, compact ? 560 : 760);
        const maxTriggerSearch = Math.max(2, len - winSamples - 2);

        // Rising zero-crossing trigger on mono sum with hysteresis for steady lock
        let trigIdx = 0;
        let seenNeg = false;
        let bestSlope = -1;
        for (let i = 1; i < maxTriggerSearch; i++) {
            const prev = 0.5 * (wL[i - 1] + wR[i - 1]);
            const curr = 0.5 * (wL[i] + wR[i]);
            if (prev < -0.008) seenNeg = true;
            if (seenNeg && prev <= 0 && curr > 0) {
                const slope = curr - prev;
                if (slope > bestSlope) {
                    bestSlope = slope;
                    trigIdx = i;
                    if (slope > 0.04) break;
                }
            }
        }

        const drawWave = (arr, color, glow) => {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = compact ? 1.45 : 1.7;
            ctx.lineJoin = 'round';
            ctx.shadowColor = glow;
            ctx.shadowBlur = 6;
            ctx.beginPath();
            const step = Math.max(1, Math.floor(winSamples / Math.max(120, plotW)));
            let first = true;
            for (let k = 0; k < winSamples; k += step) {
                const s = Math.max(-1.08, Math.min(1.08, arr[trigIdx + k] || 0));
                const x = padL + (k / (winSamples - 1)) * plotW;
                const y = midY - s * ampScale;
                if (first) {
                    ctx.moveTo(x, y);
                    first = false;
                } else {
                    ctx.lineTo(x, y);
                }
            }
            ctx.stroke();
            ctx.restore();
        };

        // Draw R (emerald green) then L (electric cyan) on top
        drawWave(wR, '#28f78d', 'rgba(40, 247, 141, 0.55)');
        drawWave(wL, '#38f5ff', 'rgba(56, 245, 255, 0.65)');
    }

    function drawAudioFftCanvas(canvasId, stereoData, time, compact = false) {
        const canvas = el(canvasId);
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H } = metrics;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#030914';
        ctx.fillRect(0, 0, W, H);

        if (audioVisStyle === 'rta31') {
            drawAudioRta31(ctx, W, H, stereoData, time, compact);
        } else if (audioVisStyle === 'curve') {
            drawAudioProCurve(ctx, W, H, stereoData, time, compact);
        } else {
            drawAudioStereoScope(ctx, W, H, stereoData, compact);
        }
    }

    function drawMultipathBwTrace(canvasId, compact = false) {
        const canvas = el(canvasId);
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H } = metrics;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#040a14';
        ctx.fillRect(0, 0, W, H);

        const padL = compact ? 24 : 30;
        const padR = compact ? 28 : 38;
        const padT = 8;
        const padB = 16;
        const plotW = Math.max(20, W - padL - padR);
        const plotH = Math.max(20, H - padT - padB);
        const baseY = padT + plotH;

        // Grid
        ctx.strokeStyle = 'rgba(70, 130, 180, 0.15)';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
            const y = Math.round(padT + (i / 4) * plotH) + 0.5;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(padL + plotW, y);
            ctx.stroke();
        }
        for (let i = 0; i <= 4; i++) {
            const x = Math.round(padL + (i / 4) * plotW) + 0.5;
            ctx.beginPath();
            ctx.moveTo(x, padT);
            ctx.lineTo(x, baseY);
            ctx.stroke();
        }

        ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
        // Left axis: WAM %
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#d8a642';
        ctx.fillText('100', padL - 3, padT + 2);
        ctx.fillText('50', padL - 3, padT + plotH * 0.5);
        ctx.fillText('0%', padL - 3, baseY);

        // Right axis: IF BW kHz
        ctx.textAlign = 'left';
        ctx.fillStyle = '#6ceeff';
        ctx.fillText(compact ? '236' : '236k', padL + plotW + 3, padT + 2);
        ctx.fillText(compact ? '133' : '133k', padL + plotW + 3, padT + plotH * 0.5);
        ctx.fillText(compact ? '56' : '56k', padL + plotW + 3, baseY);

        // Time axis
        ctx.fillStyle = '#6f96b8';
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.fillText('-60s', padL, H - 3);
        ctx.textAlign = 'center';
        if (!compact) {
            ctx.fillText('-45s', padL + plotW * 0.25, H - 3);
            ctx.fillText('-30s', padL + plotW * 0.50, H - 3);
            ctx.fillText('-15s', padL + plotW * 0.75, H - 3);
        } else {
            ctx.fillText('-30s', padL + plotW * 0.50, H - 3);
        }
        ctx.textAlign = 'right';
        ctx.fillText('NOW', padL + plotW, H - 3);

        if (dxHistory.length < 2) return;

        const xForIdx = (idx) => {
            const offset = DX_HISTORY_MAX - dxHistory.length;
            return padL + ((offset + idx) / (DX_HISTORY_MAX - 1)) * plotW;
        };
        const wamToY = (w) => baseY - (Math.max(0, Math.min(100, w)) / 100) * plotH;
        const bwToY = (bw) => {
            const norm = Math.max(0, Math.min(1, (bw - 56) / (236 - 56)));
            return baseY - norm * plotH;
        };

        // 1. WAM Multipath amber area + curve
        const wGrad = ctx.createLinearGradient(0, padT, 0, baseY);
        wGrad.addColorStop(0.0, 'rgba(255, 183, 3, 0.45)');
        wGrad.addColorStop(1.0, 'rgba(255, 183, 3, 0.04)');

        ctx.beginPath();
        ctx.moveTo(xForIdx(0), baseY);
        for (let i = 0; i < dxHistory.length; i++) {
            ctx.lineTo(xForIdx(i), wamToY(dxHistory[i].wam));
        }
        ctx.lineTo(xForIdx(dxHistory.length - 1), baseY);
        ctx.closePath();
        ctx.fillStyle = wGrad;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < dxHistory.length; i++) {
            const x = xForIdx(i);
            const y = wamToY(dxHistory[i].wam);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#ffb703';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // 2. Dynamic IF Bandwidth cyan stepped trace
        ctx.beginPath();
        for (let i = 0; i < dxHistory.length; i++) {
            const x = xForIdx(i);
            const y = bwToY(dxHistory[i].bwKhz);
            if (i === 0) {
                ctx.moveTo(x, y);
            } else {
                const prevY = bwToY(dxHistory[i - 1].bwKhz);
                ctx.lineTo(x, prevY);
                ctx.lineTo(x, y);
            }
        }
        ctx.strokeStyle = '#38f5ff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // 3. Hardware RDS block error ticks along bottom baseline
        let hasErrTick = false;
        ctx.strokeStyle = '#f43f5e';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < dxHistory.length; i++) {
            if (!dxHistory[i].rdsErr) continue;
            hasErrTick = true;
            const x = Math.round(xForIdx(i)) + 0.5;
            ctx.beginPath();
            ctx.moveTo(x, baseY);
            ctx.lineTo(x, baseY - 6);
            ctx.stroke();
        }
        if (hasErrTick) {
            ctx.font = '700 8px "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = '#f43f5e';
            ctx.textAlign = 'right';
            ctx.fillText('RDS ERR', padL + plotW - 3, baseY - 8);
        }
    }

    function drawStereoGoniometer(canvasId, corrValId, corrMarkerId, stereoData) {
        const canvas = el(canvasId);
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H } = metrics;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#040a14';
        ctx.fillRect(0, 0, W, H);

        const cx = W * 0.5;
        const cy = H * 0.5;
        const radius = Math.max(18, Math.min(W, H) * 0.43);

        // Concentric reticle rings & diagonal L/R + M/S axes
        ctx.strokeStyle = 'rgba(70, 145, 195, 0.22)';
        ctx.lineWidth = 1;
        for (const rFrac of [1.0, 0.66, 0.33]) {
            ctx.beginPath();
            ctx.arc(cx, cy, radius * rFrac, 0, Math.PI * 2);
            ctx.stroke();
        }
        // +M vertical & -S horizontal axes
        ctx.beginPath();
        ctx.moveTo(cx, cy - radius);
        ctx.lineTo(cx, cy + radius);
        ctx.moveTo(cx - radius, cy);
        ctx.lineTo(cx + radius, cy);
        ctx.stroke();

        // Diagonal L (-45°) and R (+45°) axes
        const diag = radius * 0.7071;
        ctx.strokeStyle = 'rgba(56, 245, 255, 0.16)';
        ctx.beginPath();
        ctx.moveTo(cx - diag, cy - diag);
        ctx.lineTo(cx + diag, cy + diag);
        ctx.moveTo(cx + diag, cy - diag);
        ctx.lineTo(cx - diag, cy + diag);
        ctx.stroke();

        // Axis labels
        ctx.font = '700 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#7ea8c8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('+M', cx, Math.max(7, cy - radius - 6));
        ctx.fillText('-S', Math.max(9, cx - radius - 8), cy);
        ctx.fillText('L', cx - diag - 6, cy - diag - 4);
        ctx.fillText('R', cx + diag + 6, cy - diag - 4);

        let corr = 0;
        if (stereoData && stereoData.waveL && stereoData.waveR) {
            const wL = stereoData.waveL;
            const wR = stereoData.waveR;
            const len = Math.min(wL.length, wR.length);
            let sumLR = 0;
            let sumL2 = 0;
            let sumR2 = 0;
            const framePts = [];
            const stride = Math.max(1, Math.floor(len / 240));

            for (let i = 0; i < len; i += stride) {
                const l = wL[i];
                const r = wR[i];
                sumLR += l * r;
                sumL2 += l * l;
                sumR2 += r * r;
                // 45° broadcast goniometer projection: X = (R - L)/sqrt(2), Y = (L + R)/sqrt(2)
                const gx = (r - l) * 0.7071;
                const gy = (l + r) * 0.7071;
                framePts.push(gx, gy);
            }
            const denom = Math.sqrt(sumL2 * sumR2);
            if (denom > 1e-6) {
                corr = Math.max(-1, Math.min(1, sumLR / denom));
            }
            smoothCorr = smoothCorr * 0.80 + corr * 0.20;

            gonioHistory.push(framePts);
            if (gonioHistory.length > 4) gonioHistory.shift();

            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            ctx.clip();

            const gain = radius * 1.65;
            for (let f = 0; f < gonioHistory.length; f++) {
                const pts = gonioHistory[f];
                const alpha = ((f + 1) / gonioHistory.length) * 0.65;
                ctx.fillStyle = f === gonioHistory.length - 1
                    ? `rgba(56, 245, 255, ${alpha.toFixed(2)})`
                    : `rgba(40, 247, 141, ${(alpha * 0.55).toFixed(2)})`;
                for (let k = 0; k < pts.length; k += 2) {
                    const px = cx + pts[k] * gain;
                    const py = cy - pts[k + 1] * gain;
                    ctx.fillRect(px - 0.8, py - 0.8, 1.8, 1.8);
                }
            }
            ctx.restore();
        } else {
            gonioHistory = [];
            smoothCorr = smoothCorr * 0.85;
            ctx.font = '700 8.5px "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = 'rgba(126, 178, 218, 0.55)';
            ctx.fillText('STANDBY', cx, cy);
        }

        const cValEl = el(corrValId);
        if (cValEl) {
            cValEl.textContent = `${smoothCorr >= 0 ? '+' : ''}${smoothCorr.toFixed(2)}`;
            cValEl.style.color = smoothCorr >= 0.2 ? '#28f78d' : (smoothCorr >= -0.2 ? '#ffb703' : '#f43f5e');
        }
        const cMarkEl = el(corrMarkerId);
        if (cMarkEl) {
            const pct = Math.max(2, Math.min(98, ((smoothCorr + 1) / 2) * 100));
            cMarkEl.style.left = `${pct.toFixed(1)}%`;
        }
    }

    function drawRfOffsetGauge() {
        const canvas = el('ng-dx-rf-offset-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H } = metrics;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#040a14';
        ctx.fillRect(0, 0, W, H);

        const padL = 18;
        const padR = 18;
        const usableW = Math.max(40, W - padL - padR);
        const midY = Math.round(H * 0.44);
        const offAvail = state.ifOffset !== null && Number.isFinite(Number(state.ifOffset));
        const targetOff = offAvail ? Math.max(-50, Math.min(50, Number(state.ifOffset))) : 0;
        smoothOffKhz = smoothOffKhz * 0.72 + targetOff * 0.28;

        // Tick scale -50..+50 kHz
        for (let k = -50; k <= 50; k += 5) {
            const x = Math.round(padL + ((k + 50) / 100) * usableW) + 0.5;
            const isZero = k === 0;
            const isMajor = k % 25 === 0;
            const isLockZone = Math.abs(k) <= 15;
            const hTick = isZero ? 11 : (isMajor ? 9 : 5);
            ctx.strokeStyle = isZero ? '#28f78d' : (isLockZone ? 'rgba(40, 247, 141, 0.55)' : 'rgba(126, 162, 199, 0.35)');
            ctx.lineWidth = isZero ? 1.8 : 1;
            ctx.beginPath();
            ctx.moveTo(x, midY - hTick * 0.5);
            ctx.lineTo(x, midY + hTick * 0.5);
            ctx.stroke();
        }

        ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#7ea2c7';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        for (const k of [-50, -25, 0, 25, 50]) {
            const x = padL + ((k + 50) / 100) * usableW;
            const txt = k === 0 ? '0' : (k > 0 ? `+${k}` : String(k));
            ctx.fillText(txt, x, H - 2);
        }

        // Glowing cyan tuning needle
        const nx = padL + ((smoothOffKhz + 50) / 100) * usableW;
        ctx.save();
        ctx.globalAlpha = offAvail ? 1 : 0.28;
        ctx.shadowColor = Math.abs(smoothOffKhz) > 15 ? 'rgba(255, 183, 3, 0.85)' : 'rgba(56, 245, 255, 0.9)';
        ctx.shadowBlur = 8;
        ctx.fillStyle = Math.abs(smoothOffKhz) > 15 ? '#ffb703' : '#38f5ff';
        ctx.fillRect(Math.round(nx) - 2.5, midY - 9, 5, 18);
        ctx.restore();
    }

    function drawRfDeviationGauge() {
        const canvas = el('ng-dx-rf-dev-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const metrics = syncCanvasDpr(canvas, ctx);
        if (!metrics) return;
        const { W, H } = metrics;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#040a14';
        ctx.fillRect(0, 0, W, H);

        const padL = 10;
        const padR = 10;
        const usableW = Math.max(40, W - padL - padR);
        const barTop = 5;
        const barH = Math.max(10, H - 20);

        const devAvail = state.fmDevKhz !== null && Number.isFinite(Number(state.fmDevKhz));
        const targetDev = devAvail ? Math.max(0, Math.min(100, Number(state.fmDevKhz))) : 0;
        smoothDevKhz = smoothDevKhz * 0.55 + targetDev * 0.45;
        const peakDev = devAvail ? Math.max(smoothDevKhz, Math.min(100, Number(state.fmDevPeakKhz) || 0)) : 0;

        const segs = 44;
        const gap = 2;
        const step = (usableW + gap) / segs;

        for (let i = 0; i < segs; i++) {
            const khzPos = ((i + 0.5) / segs) * 100;
            const x = padL + i * step;
            const w = Math.max(2, step - gap);
            const lit = devAvail && khzPos <= smoothDevKhz;
            if (lit) {
                if (khzPos <= 55) ctx.fillStyle = '#2de2e6';
                else if (khzPos <= 75) ctx.fillStyle = '#28f78d';
                else ctx.fillStyle = '#f43f5e';
            } else {
                ctx.fillStyle = khzPos > 75 ? 'rgba(244, 63, 94, 0.16)' : 'rgba(126, 162, 199, 0.12)';
            }
            ctx.fillRect(x, barTop, w, barH);
        }

        // 75 kHz (100% broadcast limit) vertical marker
        const x75 = Math.round(padL + 0.75 * usableW) + 0.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x75, barTop - 2);
        ctx.lineTo(x75, barTop + barH + 2);
        ctx.stroke();

        // White peak-hold marker
        if (devAvail && peakDev > 1) {
            const px = padL + (peakDev / 100) * usableW;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(Math.round(px) - 1, barTop - 1, 2, barH + 2);
        }

        // Scale labels
        ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#7ea2c7';
        ctx.textAlign = 'left';
        ctx.fillText('0', padL, H - 2);
        ctx.textAlign = 'center';
        ctx.fillText('25', padL + usableW * 0.25, H - 2);
        ctx.fillText('50', padL + usableW * 0.50, H - 2);
        ctx.fillStyle = '#dff6ff';
        ctx.fillText('75 kHz', x75, H - 2);
        ctx.fillStyle = '#f43f5e';
        ctx.textAlign = 'right';
        ctx.fillText('100', padL + usableW, H - 2);
    }

    function drawDxAnalyzerFrame(time) {
        pushDxHistorySample(time);
        const audioBus = window.NextGenAudioBus;
        const stereoData = (audioBus && typeof audioBus.getFmStereoData === 'function') ? audioBus.getFmStereoData() : null;

        if (dxPanelMode === 'split') {
            drawAudioFftCanvas('ng-dx-fft-canvas', stereoData, time, true);
            drawMultipathBwTrace('ng-dx-trace-canvas', true);
            drawStereoGoniometer('ng-dx-gonio-canvas', 'ng-dx-corr-val', 'ng-dx-corr-marker', stereoData);
        } else if (dxPanelMode === 'rf') {
            drawRfOffsetGauge();
            drawRfDeviationGauge();
            drawMultipathBwTrace('ng-dx-rf-trace-canvas', false);
        } else if (dxPanelMode === 'audio') {
            drawAudioFftCanvas('ng-dx-aud-fft-canvas', stereoData, time, false);
            drawStereoGoniometer('ng-dx-aud-gonio-canvas', 'ng-dx-aud-corr-val', 'ng-dx-aud-corr-marker', stereoData);
            const audMeta = el('ng-dx-aud-meta');
            if (audMeta) {
                if (audioVisStyle === 'scope') {
                    audMeta.textContent = stereoData ? 'L: CYAN · R: GREEN' : 'STANDBY';
                } else if (audioVisStyle === 'curve' && lastAudioPeakText) {
                    audMeta.textContent = lastAudioPeakText;
                } else {
                    audMeta.textContent = stereoData
                        ? `${Math.round((stereoData.sampleRate || 48000) / 1000)} kHz ${String(stereoData.mode || '').toUpperCase()} · LIVE`
                        : 'STANDBY';
                }
            }
        }
    }

    // =========================================================================
    // RDS AF / EON MATRIX + EXTENDED RDS (PTYN / ECC / LIC / PIN) + DI LEDs
    // =========================================================================
    function setRdsMetaField(id, value) {
        const node = el(id);
        if (!node) return;
        const clean = (value !== undefined && value !== null && String(value).trim() !== '') ? String(value).trim() : '';
        node.textContent = clean || 'N/A';
        node.classList.toggle('is-na', !clean);
    }

    function setDiLed(id, flagVal) {
        const node = el(id);
        if (!node) return;
        node.classList.remove('is-on', 'is-off');
        if (flagVal === true) node.classList.add('is-on');
        else if (flagVal === false) node.classList.add('is-off');
    }

    function renderAfAndEon(d) {
        if (!d || typeof d !== 'object') return;

        // Extended RDS fields
        setRdsMetaField('ng-ptyn', d.ptyn);
        const eccHex = (d.ecc !== null && d.ecc !== undefined)
            ? `0x${Number(d.ecc).toString(16).toUpperCase().padStart(2, '0')}`
            : '';
        setRdsMetaField('ng-ecc', eccHex ? (d.countryIso ? `${eccHex} (${d.countryIso})` : eccHex) : '');
        const licHex = (d.lic !== null && d.lic !== undefined)
            ? `0x${Number(d.lic).toString(16).toUpperCase().padStart(2, '0')}`
            : '';
        setRdsMetaField('ng-lic', licHex);
        setRdsMetaField('ng-pin', d.pin);

        // DI flags
        setDiLed('ng-di-dynpty', d.diDynamicPty);
        setDiLed('ng-di-artif', d.diArtifHead);
        setDiLed('ng-di-comp', d.diCompressed);
        setDiLed('ng-di-stereo', d.diStereo);

        // AF chips
        const afList = Array.isArray(d.af) ? d.af : [];
        const afFlags = (d.afFlags && typeof d.afFlags === 'object') ? d.afFlags : {};
        const afMethod = d.afMethod ? `0A · M/${d.afMethod}` : '0A';
        const methodEl = el('ng-af-method');
        if (methodEl) {
            methodEl.textContent = afMethod;
            methodEl.classList.toggle('is-live', afList.length > 0);
        }
        const countEl = el('ng-af-count');
        if (countEl) {
            countEl.textContent = afList.length > 0 ? `${afList.length} FREQ` : 'STANDBY';
            countEl.classList.toggle('is-live', afList.length > 0);
        }

        const afDigest = JSON.stringify({ af: afList, flg: afFlags, cur: state.freq.toFixed(1) });
        if (afDigest !== lastAfDigest) {
            lastAfDigest = afDigest;
            const slotsEl = el('ng-af-slots');
            if (slotsEl) {
                while (slotsEl.firstChild) slotsEl.removeChild(slotsEl.firstChild);
                if (afList.length === 0) {
                    for (let i = 0; i < 4; i++) {
                        const sp = document.createElement('span');
                        sp.className = 'ng-af-slot-empty';
                        sp.textContent = '--.-';
                        slotsEl.appendChild(sp);
                    }
                } else {
                    for (const khz of afList) {
                        const mhzStr = (Number(khz) / 1000).toFixed(1);
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.className = 'ng-af-chip' + (Math.abs(Number(mhzStr) - state.freq) < 0.06 ? ' is-current' : '');
                        btn.title = `Tune to AF ${mhzStr} MHz`;
                        btn.appendChild(document.createTextNode(mhzStr));
                        const unitSm = document.createElement('small');
                        unitSm.textContent = 'MHz';
                        btn.appendChild(unitSm);
                        if (afFlags[mhzStr]) {
                            const fSpan = document.createElement('span');
                            fSpan.className = 'ng-af-rs';
                            fSpan.textContent = afFlags[mhzStr];
                            btn.appendChild(fSpan);
                        }
                        btn.addEventListener('click', () => {
                            if (typeof tuneCb === 'function') tuneCb(mhzStr);
                        });
                        slotsEl.appendChild(btn);
                    }
                }
            }
        }

        // EON table
        const eonList = Array.isArray(d.eon) ? d.eon : [];
        const metaEl = el('ng-eon-meta');
        if (metaEl) {
            metaEl.textContent = `AF: ${afList.length > 0 ? afList.length : 'STANDBY'} | EON: ${eonList.length > 0 ? eonList.length : 'STANDBY'}`;
        }

        const eonDigest = JSON.stringify(eonList);
        if (eonDigest !== lastEonDigest) {
            lastEonDigest = eonDigest;
            const tbody = el('ng-eon-tbody');
            if (tbody) {
                while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
                if (eonList.length === 0) {
                    const tr = document.createElement('tr');
                    const td = document.createElement('td');
                    td.colSpan = 5;
                    td.className = 'ng-eon-standby';
                    td.textContent = i18n().t('eon_standby');
                    tr.appendChild(td);
                    tbody.appendChild(tr);
                } else {
                    for (const row of eonList) {
                        const tr = document.createElement('tr');
                        const tdPi = document.createElement('td');
                        tdPi.className = 'ng-eon-pi';
                        tdPi.textContent = row.pi || '----';
                        const tdPs = document.createElement('td');
                        tdPs.className = 'ng-eon-ps';
                        tdPs.textContent = row.ps || '-';
                        const tdFreq = document.createElement('td');
                        const freqs = Array.isArray(row.mappedFreqs) ? row.mappedFreqs : (row.freq ? [row.freq] : []);
                        if (freqs.length === 0) {
                            tdFreq.textContent = '-';
                        } else {
                            for (const fStr of freqs) {
                                const fb = document.createElement('button');
                                fb.type = 'button';
                                fb.className = 'ng-eon-freq-btn';
                                fb.textContent = fStr;
                                fb.addEventListener('click', () => {
                                    if (typeof tuneCb === 'function') tuneCb(fStr);
                                });
                                tdFreq.appendChild(fb);
                            }
                        }
                        const tdPty = document.createElement('td');
                        tdPty.textContent = (row.pty !== null && row.pty !== undefined && PTY_NAMES[row.pty]) ? PTY_NAMES[row.pty] : '-';
                        const tdFlags = document.createElement('td');
                        if (row.tp) {
                            const spTp = document.createElement('span');
                            spTp.className = 'ng-eon-flg-tp';
                            spTp.textContent = 'TP';
                            tdFlags.appendChild(spTp);
                        }
                        if (row.ta) {
                            const spTa = document.createElement('span');
                            spTa.className = 'ng-eon-flg-ta';
                            spTa.textContent = 'TA';
                            tdFlags.appendChild(spTa);
                        }
                        if (!row.tp && !row.ta) tdFlags.textContent = '-';

                        tr.appendChild(tdPi);
                        tr.appendChild(tdPs);
                        tr.appendChild(tdFreq);
                        tr.appendChild(tdPty);
                        tr.appendChild(tdFlags);
                        tbody.appendChild(tr);
                    }
                }
            }
        }
    }

    // =========================================================================
    // DATA INGESTION & INTERACTION BINDINGS
    // =========================================================================
    function setSpectrumData(rawPoints, meta = {}) {
        if (!Array.isArray(rawPoints)) return;
        const clean = [];
        for (const pt of rawPoints) {
            if (!pt || typeof pt !== 'object') continue;
            const f = parseFloat(pt.freq);
            const s = parseFloat(pt.sig !== undefined ? pt.sig : pt.y);
            if (Number.isFinite(f) && Number.isFinite(s) && f >= 64.0 && f <= 108.5) {
                clean.push({ freq: Number(f.toFixed(3)), sig: Number(s.toFixed(1)) });
            }
        }
        clean.sort((a, b) => a.freq - b.freq);
        if (clean.length >= 2) {
            state.spectrum = clean;
            spectrumDisplayCache = (specRbwMode === '56k') ? clean : buildNarrowRbwSpectrum(clean, specRbwMode);
            spectrumDisplayCacheMode = specRbwMode;
        }
        if (meta.timestamp) state.spectrumTimestamp = meta.timestamp;
        if (meta.scanning !== undefined) state.spectrumScanning = Boolean(meta.scanning);
        updateToolbarUi();
    }

    function setScanningStatus(scanning) {
        state.spectrumScanning = Boolean(scanning);
        updateToolbarUi();
    }

    function updateTuner(d) {
        if (!d || typeof d !== 'object') return;
        const f = parseFloat(d.freq);
        if (Number.isFinite(f)) {
            if (Math.abs(f - state.freq) > 0.005) {
                dxHistory = [];
                dxPendingRdsErr = false;
                fftPeakHold.fill(-85);
            }
            state.freq = f;
        }
        if (d.ant !== undefined) state.ant = Number(d.ant) || 0;
        if (d.sig !== undefined) state.sig = Number(d.sig) || 0;
        if (d.snr !== undefined) state.snr = Number(d.snr) || 0;
        if (d.usn !== undefined) state.usn = Number(d.usn) || 0;
        if (d.wam !== undefined) state.wam = Number(d.wam) || 0;
        if (d.aci !== undefined) state.aci = d.aci === null ? null : Number(d.aci);
        if (d.bw !== undefined) state.bw = String(d.bw);
        if (d.bwKhz !== undefined) state.bwKhz = Number(d.bwKhz) || 0;
        if (d.bwReal !== undefined) state.bwReal = Boolean(d.bwReal);
        if (d.hwTelemetry !== undefined) state.hwTelemetry = Boolean(d.hwTelemetry);
        if (d.ifOffset !== undefined) state.ifOffset = d.ifOffset === null ? null : Number(d.ifOffset);
        if (d.mod !== undefined) state.mod = d.mod === null ? null : Number(d.mod);
        if (d.fmDevKhz !== undefined) state.fmDevKhz = d.fmDevKhz === null ? null : Number(d.fmDevKhz);
        if (d.fmDevPeakKhz !== undefined) state.fmDevPeakKhz = Number(d.fmDevPeakKhz) || 0;
        if (d.rfAgc !== undefined) state.rfAgc = parseFloat(d.rfAgc) || 0;
        if (d.rfAgcIn !== undefined) state.rfAgcIn = parseFloat(d.rfAgcIn) || 0;
        if (d.rfAgcFeedback !== undefined) state.rfAgcFeedback = parseFloat(d.rfAgcFeedback) || 0;
        if (d.rfOverload !== undefined) state.rfOverload = Boolean(d.rfOverload);
        if (d.dspSoftmute !== undefined) state.dspSoftmute = d.dspSoftmute === null ? null : Number(d.dspSoftmute);
        if (d.dspHighcut !== undefined) state.dspHighcut = d.dspHighcut === null ? null : Number(d.dspHighcut);
        if (d.dspStereoBlend !== undefined) state.dspStereoBlend = d.dspStereoBlend === null ? null : Number(d.dspStereoBlend);
        if (d.dspStHiBlend !== undefined) state.dspStHiBlend = d.dspStHiBlend === null ? null : Number(d.dspStHiBlend);
        state.st = Boolean(d.st);
        state.stForced = Boolean(d.stForced);
        state.rds = Boolean(d.rds);
        state.rdsQuality = Number(d.rdsQuality) || 0;
        if (d.rdsBlocks && typeof d.rdsBlocks === 'object') {
            state.rdsBlocks = { ...d.rdsBlocks };
        }
        if (d.rdsErrSeq !== undefined) {
            const seq = Number(d.rdsErrSeq) || 0;
            if (seq > dxLastRdsErrSeq) {
                dxPendingRdsErr = true;
            }
            dxLastRdsErrSeq = seq;
            state.rdsErrSeq = seq;
        }
        state.pi = String(d.pi || '');
        if (d.hwInfo && typeof d.hwInfo === 'object') {
            state.hwInfo = { ...state.hwInfo, ...d.hwInfo };
        }
        if (d.dspLab && typeof d.dspLab === 'object') {
            state.dspLab = { ...state.dspLab, ...d.dspLab };
        }
        if (d.spectrumScanning !== undefined) {
            state.spectrumScanning = Boolean(d.spectrumScanning);
            updateToolbarUi();
        }
        updateDxTelemetryDom();
        updateDspLabDom();
        renderAfAndEon(d);
    }

    function updateVu(vu) {
        if (!vu || typeof vu !== 'object') return;
        state.vuL = Math.max(0, Math.min(1, Number(vu.vuL) || 0));
        state.vuR = Math.max(0, Math.min(1, Number(vu.vuR) || 0));
        state.stereoDiff = Math.max(0, Math.min(1, Number(vu.stereoDiff) || 0));
        state.mpxDev = Math.max(0, Number(vu.mpxDev) || 0);
        state.mpxPeak = Math.max(0, Number(vu.mpxPeak) || 0);
        if (vu.mpxDbr !== undefined && Number.isFinite(Number(vu.mpxDbr))) {
            state.mpxDbr = Number(vu.mpxDbr);
        }
    }

    function setBounds(minKhz, maxKhz) {
        if (Number.isFinite(minKhz) && Number.isFinite(maxKhz) && maxKhz > minKhz) {
            state.minFreq = Number((minKhz / 1000).toFixed(1));
            state.maxFreq = Number((maxKhz / 1000).toFixed(1));
            updateToolbarUi();
        }
    }

    function setSignalUnit(unit) {
        if (['dbf', 'dbuv', 'dbm'].includes(unit)) state.signalUnit = unit;
    }

    function fetchInitialSpectrum() {
        fetch('/api/spectrum', { cache: 'no-store' })
            .then((r) => r.json())
            .then((res) => {
                if (res && res.ok) {
                    if (Array.isArray(res.spectrum) && res.spectrum.length >= 2) {
                        setSpectrumData(res.spectrum, { timestamp: res.timestamp, scanning: res.scanning });
                    } else if (res.scanning !== undefined) {
                        setScanningStatus(res.scanning);
                    }
                }
            })
            .catch(() => {});
    }

    function init({ onTune, onScan, onCmd, signalUnit = 'dbf' } = {}) {
        tuneCb = onTune || null;
        scanCb = onScan || null;
        cmdCb = onCmd || null;
        setSignalUnit(signalUnit);

        const rbwBtn = el('ng-spec-rbw-btn');
        if (rbwBtn) {
            rbwBtn.addEventListener('click', () => {
                specRbwMode = SPEC_RBW_MODES[(SPEC_RBW_MODES.indexOf(specRbwMode) + 1) % SPEC_RBW_MODES.length];
                writeStorage('ng_spec_rbw_mode', specRbwMode);
                spectrumDisplayCache = null;
                updateToolbarUi();
            });
        }

        const autoBtn = el('ng-spec-autoscale-btn');
        if (autoBtn) {
            autoBtn.addEventListener('click', () => {
                specAutoScale = !specAutoScale;
                writeStorage('ng_spec_autoscale', specAutoScale ? '1' : '0');
                updateToolbarUi();
            });
        }

        const rangeBtn = el('ng-spec-range-btn');
        if (rangeBtn) {
            rangeBtn.addEventListener('click', () => {
                specRangeMode = SPEC_RANGE_MODES[(SPEC_RANGE_MODES.indexOf(specRangeMode) + 1) % SPEC_RANGE_MODES.length];
                writeStorage('ng_spec_range', specRangeMode);
                updateToolbarUi();
            });
        }

        const holdBtn = el('ng-spec-hold-btn');
        if (holdBtn) {
            holdBtn.addEventListener('click', () => {
                specHoldEnabled = !specHoldEnabled;
                if (specHoldEnabled && state.spectrum.length >= 2) {
                    specHoldOutline = (specRbwMode !== '56k' && spectrumDisplayCache)
                        ? spectrumDisplayCache.map((p) => ({ freq: p.freq, sig: p.sig }))
                        : state.spectrum.map((p) => ({ freq: p.freq, sig: p.sig }));
                } else {
                    specHoldOutline = [];
                }
                updateToolbarUi();
            });
        }

        const wfBtn = el('ng-spec-wf-btn');
        if (wfBtn) {
            wfBtn.addEventListener('click', () => {
                wfEnabled = !wfEnabled;
                writeStorage('ng_spec_wf', wfEnabled ? '1' : '0');
                updateToolbarUi();
            });
        }

        const pauseBtn = el('ng-spec-pause-btn');
        if (pauseBtn) {
            pauseBtn.addEventListener('click', () => {
                wfPaused = !wfPaused;
                updateToolbarUi();
            });
        }

        const scanBtn = el('ng-spectrum-scan-btn');
        if (scanBtn) {
            scanBtn.addEventListener('click', () => {
                if (typeof scanCb === 'function') scanCb();
            });
        }

        const canvas = el('ng-rf-spectrum-canvas');
        if (canvas) {
            canvas.addEventListener('mousemove', (e) => {
                const rect = canvas.getBoundingClientRect();
                spectrumHoverPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            });
            canvas.addEventListener('mouseleave', () => {
                spectrumHoverPos = null;
            });
            canvas.addEventListener('click', (e) => {
                if (state.spectrumScanning) return;
                const rect = canvas.getBoundingClientRect();
                const layout = getSpectrumLayout(rect.width, rect.height);
                const mx = e.clientX - rect.left;
                if (mx < layout.xOffset || mx > layout.xOffset + layout.plotW) return;
                const rawF = layout.minFreq + (mx - layout.xOffset) / layout.xScale;
                const snapF = (Math.round(rawF * 10) / 10).toFixed(1);
                if (typeof tuneCb === 'function') tuneCb(snapF);
            });
            canvas.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                const rect = canvas.getBoundingClientRect();
                const layout = getSpectrumLayout(rect.width, rect.height);
                const mx = e.clientX - rect.left;
                if (mx < layout.xOffset || mx > layout.xOffset + layout.plotW) return;
                const snapF = Number((Math.round((layout.minFreq + (mx - layout.xOffset) / layout.xScale) * 10) / 10).toFixed(1));
                const idx = specMarkedFreqs.indexOf(snapF);
                if (idx >= 0) specMarkedFreqs.splice(idx, 1);
                else if (specMarkedFreqs.length < 12) specMarkedFreqs.push(snapF);
            });
        }

        document.querySelectorAll('#ng-dx-mode-tabs .ng-dx-tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                setDxPanelMode(btn.getAttribute('data-dx-tab'), true);
            });
        });

        const spDspCard = el('ng-dx-sp-dsp-card');
        if (spDspCard) {
            spDspCard.addEventListener('click', () => setDxPanelMode('lab', true));
        }

        const sendLabCmd = (c) => {
            if (typeof cmdCb === 'function' && c) cmdCb(c);
        };

        // RF DX interactive SoftMute & HighCut cards
        const cycleHighCut = () => {
            const next = ((parseInt(state.dspLab.highCutMode, 10) || 0) + 1) % 5;
            state.dspLab.highCutMode = next;
            state.dspLab.profile = 3;
            updateDxTelemetryDom();
            updateDspLabDom();
            sendLabCmd(`Jh${next}`);
        };
        const cycleSoftMute = () => {
            const next = ((parseInt(state.dspLab.softMuteMode, 10) || 0) + 1) % 3;
            state.dspLab.softMuteMode = next;
            state.dspLab.profile = 3;
            updateDxTelemetryDom();
            updateDspLabDom();
            sendLabCmd(`Js${next}`);
        };
        if (el('ng-dx-rf-hc-pill-btn')) {
            el('ng-dx-rf-hc-pill-btn').addEventListener('click', (e) => { e.stopPropagation(); cycleHighCut(); });
        }
        if (el('ng-dx-rf-hc-card')) {
            el('ng-dx-rf-hc-card').addEventListener('click', () => cycleHighCut());
        }
        if (el('ng-dx-rf-sm-pill-btn')) {
            el('ng-dx-rf-sm-pill-btn').addEventListener('click', (e) => { e.stopPropagation(); cycleSoftMute(); });
        }
        if (el('ng-dx-rf-sm-card')) {
            el('ng-dx-rf-sm-card').addEventListener('click', () => cycleSoftMute());
        }

        // DSP LAB PACS sliders (live readout + debounced command send)
        const emitPacsCmd = () => {
            const adj = parseInt(el('ng-lab-adj-range')?.value, 10) || 1000;
            const low = parseInt(el('ng-lab-low-range')?.value, 10) || 1000;
            const bwIdx = Math.max(0, Math.min(PACS_BW_TABLE.length - 1, parseInt(el('ng-lab-nombw-range')?.value, 10) || 12));
            const nom = PACS_BW_TABLE[bwIdx];
            const atk = parseInt(el('ng-lab-atk-range')?.value, 10) || 300;
            state.dspLab.pacsAdjSens = adj;
            state.dspLab.pacsLowSens = low;
            state.dspLab.pacsNominalBw = nom;
            state.dspLab.pacsAttack = atk;
            state.dspLab.profile = 3;
            if (pacsDebounceTimer) clearTimeout(pacsDebounceTimer);
            pacsDebounceTimer = setTimeout(() => {
                pacsDebounceTimer = null;
                sendLabCmd(`Jp${adj},${low},${nom},${atk}`);
            }, 130);
        };

        const bindLabSlider = (rangeId, valId, fmtFn, onChangeFn) => {
            const inp = el(rangeId);
            if (!inp) return;
            setRangeFillPercent(inp);
            inp.addEventListener('pointerdown', () => { labSliderDragging = true; });
            inp.addEventListener('pointerup', () => { labSliderDragging = false; });
            inp.addEventListener('pointercancel', () => { labSliderDragging = false; });
            inp.addEventListener('blur', () => { labSliderDragging = false; });
            inp.addEventListener('input', () => {
                setRangeFillPercent(inp);
                const valNode = el(valId);
                if (valNode) valNode.textContent = fmtFn(inp.value);
                onChangeFn(inp.value);
            });
            inp.addEventListener('change', () => {
                labSliderDragging = false;
                setRangeFillPercent(inp);
                const valNode = el(valId);
                if (valNode) valNode.textContent = fmtFn(inp.value);
                onChangeFn(inp.value);
            });
        };

        bindLabSlider('ng-lab-adj-range', 'ng-lab-adj-val', (v) => String(v), emitPacsCmd);
        bindLabSlider('ng-lab-low-range', 'ng-lab-low-val', (v) => String(v), emitPacsCmd);
        bindLabSlider('ng-lab-nombw-range', 'ng-lab-nombw-val', (v) => {
            const idx = Math.max(0, Math.min(PACS_BW_TABLE.length - 1, parseInt(v, 10) || 0));
            return `${PACS_BW_TABLE[idx]} kHz`;
        }, emitPacsCmd);
        bindLabSlider('ng-lab-atk-range', 'ng-lab-atk-val', (v) => String(v), emitPacsCmd);
        bindLabSlider('ng-lab-mod-range', 'ng-lab-mod-val', (v) => String(v), (v) => {
            const mod = parseInt(v, 10) || 950;
            state.dspLab.pacsModBoost = mod;
            state.dspLab.profile = 3;
            if (modDebounceTimer) clearTimeout(modDebounceTimer);
            modDebounceTimer = setTimeout(() => {
                modDebounceTimer = null;
                sendLabCmd(`Jm${mod}`);
            }, 130);
        });

        // DSP LAB pill button groups
        document.querySelectorAll('#ng-lab-sm-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = parseInt(btn.getAttribute('data-sm'), 10) || 0;
                state.dspLab.softMuteMode = v;
                state.dspLab.profile = 3;
                updateDxTelemetryDom();
                updateDspLabDom();
                sendLabCmd(`Js${v}`);
            });
        });
        document.querySelectorAll('#ng-lab-hc-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = parseInt(btn.getAttribute('data-hc'), 10) || 0;
                state.dspLab.highCutMode = v;
                state.dspLab.profile = 3;
                updateDxTelemetryDom();
                updateDspLabDom();
                sendLabCmd(`Jh${v}`);
            });
        });
        document.querySelectorAll('#ng-lab-sthb-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = btn.getAttribute('data-sthb') === '1' ? 1 : 0;
                state.dspLab.stHiBlend = v === 1;
                state.dspLab.profile = 3;
                updateDspLabDom();
                sendLabCmd(`Jb${v}`);
            });
        });
        document.querySelectorAll('#ng-lab-hcopt-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = parseInt(btn.getAttribute('data-hcopt'), 10) || 1;
                state.dspLab.highCutOptions = v;
                state.dspLab.profile = 3;
                updateDspLabDom();
                sendLabCmd(`Jf${v}`);
            });
        });
        document.querySelectorAll('#ng-lab-lcfix-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = parseInt(btn.getAttribute('data-lcfix'), 10) || 0;
                state.dspLab.lowCutFix = v;
                state.dspLab.profile = 3;
                updateDspLabDom();
                sendLabCmd(`Jl${v}`);
            });
        });
        document.querySelectorAll('#ng-lab-agc-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = parseInt(btn.getAttribute('data-agc'), 10) || 0;
                state.dspLab.rfAgcIdx = v;
                state.dspLab.profile = 3;
                updateDspLabDom();
                sendLabCmd(`A${v}`);
            });
        });
        document.querySelectorAll('#ng-lab-nb-group .ng-lab-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = parseInt(btn.getAttribute('data-nb'), 10) || 0;
                state.dspLab.nbMode = v;
                state.dspLab.profile = 3;
                updateDspLabDom();
                sendLabCmd(`N${v}`);
            });
        });
        if (el('ng-lab-firstpi-btn')) {
            el('ng-lab-firstpi-btn').addEventListener('click', () => {
                const next = state.dspLab.rdsFirstPi ? 0 : 1;
                state.dspLab.rdsFirstPi = next === 1;
                state.dspLab.profile = 3;
                updateDspLabDom();
                sendLabCmd(`Jr${next}`);
            });
        }
        document.querySelectorAll('#ng-lab-preset-group .ng-lab-preset-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const prof = parseInt(btn.getAttribute('data-prof'), 10) || 0;
                state.dspLab.profile = prof;
                updateDspLabDom();
                sendLabCmd(`L${prof}`);
            });
        });

        ['ng-dx-fft-canvas', 'ng-dx-fft-style-btn', 'ng-dx-aud-fft-canvas', 'ng-dx-aud-style-btn'].forEach((id) => {
            const node = el(id);
            if (node) {
                node.addEventListener('click', () => cycleAudioVisStyle());
            }
        });

        window.addEventListener('ng:langchange', () => {
            setDxPanelMode(dxPanelMode, false);
            updateAudioStyleHeader();
            updateToolbarUi();
        });

        setDxPanelMode(dxPanelMode, false);
        updateAudioStyleHeader();
        updateToolbarUi();
        fetchInitialSpectrum();
    }

    function drawFrame(time) {
        drawRfSpectrumAndWaterfall(time);
        drawDxAnalyzerFrame(time);
    }

    window.NextGenSpectrum = {
        init,
        updateTuner,
        updateVu,
        setSpectrumData,
        setScanningStatus,
        setBounds,
        setSignalUnit,
        drawFrame,
        updateToolbarUi
    };
})();
