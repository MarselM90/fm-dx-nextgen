/**
 * FM-DX // NEXTGEN — Client-Side Audio DSP Noise Mitigation Engine (Step 5a)
 * Tuned for 48 kHz Stereo FM-DX (100% client-side, 0% server CPU, zero external libs):
 *   - NRF  (Noise Reduction Filter)      : Stereo-linked 1024-pt STFT Decision-Directed Wiener
 *   - NRL  (Noise Reduction Leaky)       : Per-channel Time-Domain Leaky NLMS Adaptive Filter
 *   - ANFT (Adaptive Notch Filter - FFT) : Multi-tone FFT Spectral Auto-Notch (up to 5 tones)
 */
(function () {
    'use strict';

    const FFT_SIZE = 1024;
    const HOP_SIZE = 512;
    const HALF_BINS = (FFT_SIZE >> 1) + 1;

    const bitRev = new Uint16Array(FFT_SIZE);
    const cosTbl = new Float32Array(FFT_SIZE >> 1);
    const sinTbl = new Float32Array(FFT_SIZE >> 1);
    const win = new Float32Array(FFT_SIZE);

    (function initFftTables() {
        const bits = Math.round(Math.log2(FFT_SIZE));
        for (let i = 0; i < FFT_SIZE; i++) {
            let x = i;
            let r = 0;
            for (let b = 0; b < bits; b++) {
                r = (r << 1) | (x & 1);
                x >>= 1;
            }
            bitRev[i] = r;
        }
        for (let i = 0; i < (FFT_SIZE >> 1); i++) {
            const ang = (-2.0 * Math.PI * i) / FFT_SIZE;
            cosTbl[i] = Math.cos(ang);
            sinTbl[i] = Math.sin(ang);
        }
        for (let i = 0; i < FFT_SIZE; i++) {
            win[i] = Math.sin((Math.PI * (i + 0.5)) / FFT_SIZE);
        }
    })();

    function fftInPlace(re, im, inverse) {
        const N = FFT_SIZE;
        for (let i = 0; i < N; i++) {
            const j = bitRev[i];
            if (j > i) {
                const tr = re[i]; re[i] = re[j]; re[j] = tr;
                const ti = im[i]; im[i] = im[j]; im[j] = ti;
            }
        }
        for (let size = 2; size <= N; size <<= 1) {
            const half = size >> 1;
            const step = N / size;
            for (let i = 0; i < N; i += size) {
                let tblIdx = 0;
                for (let j = i; j < i + half; j++) {
                    const wr = cosTbl[tblIdx];
                    const wi = inverse ? -sinTbl[tblIdx] : sinTbl[tblIdx];
                    tblIdx += step;
                    const k = j + half;
                    const xr = re[k];
                    const xi = im[k];
                    const tr = wr * xr - wi * xi;
                    const ti = wr * xi + wi * xr;
                    re[k] = re[j] - tr;
                    im[k] = im[j] - ti;
                    re[j] += tr;
                    im[j] += ti;
                }
            }
        }
        if (inverse) {
            const invN = 1.0 / N;
            for (let i = 0; i < N; i++) {
                re[i] *= invN;
                im[i] *= invN;
            }
        }
    }

    const NRF_PROFILES = {
        low: { key: 'low', label: 'LOW', overSub: 1.05, gMin: 0.24, desc: 'Gentle (Music-Safe, -12 dB)' },
        med: { key: 'med', label: 'MED', overSub: 1.50, gMin: 0.13, desc: 'Balanced FM-DX (-18 dB)' },
        max: { key: 'max', label: 'MAX', overSub: 2.20, gMin: 0.055, desc: 'Strong DX Voice (-25 dB)' }
    };
    const NRF_ORDER = ['med', 'max', 'low'];

    function readBoolStorage(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            if (v === '1' || v === 'true') return true;
            if (v === '0' || v === 'false') return false;
        } catch (e) {}
        return fallback;
    }

    function readStrStorage(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            if (v) return v;
        } catch (e) {}
        return fallback;
    }

    function saveStorage(key, val) {
        try { localStorage.setItem(key, String(val)); } catch (e) {}
    }

    const state = {
        nrf: readBoolStorage('ng_dsp_nrf', false),
        nrl: readBoolStorage('ng_dsp_nrl', false),
        anft: readBoolStorage('ng_dsp_anft', false),
        nrfProfile: NRF_PROFILES[readStrStorage('ng_dsp_nrf_profile', 'med')] ? readStrStorage('ng_dsp_nrf_profile', 'med') : 'med',
        sampleRate: 48000,
        activeNotchesHz: [],
        lastUiUpdate: 0
    };

    let fftWet = (state.nrf || state.anft) ? 1.0 : 0.0;
    let nrlWet = state.nrl ? 1.0 : 0.0;
    let fftPrimed = false;

    const inFrameL = new Float32Array(FFT_SIZE);
    const inFrameR = new Float32Array(FFT_SIZE);
    const olaL = new Float32Array(FFT_SIZE);
    const olaR = new Float32Array(FFT_SIZE);
    const reL = new Float32Array(FFT_SIZE);
    const imL = new Float32Array(FFT_SIZE);
    const reR = new Float32Array(FFT_SIZE);
    const imR = new Float32Array(FFT_SIZE);

    const FIFO_CAP = 8192;
    const FIFO_MASK = FIFO_CAP - 1;
    const inFifoL = new Float32Array(FIFO_CAP);
    const inFifoR = new Float32Array(FIFO_CAP);
    let inRd = 0;
    let inWr = 0;
    let inCount = 0;

    const outFifoL = new Float32Array(FIFO_CAP);
    const outFifoR = new Float32Array(FIFO_CAP);
    let outRd = 0;
    let outWr = 0;
    let outCount = 0;

    let dryCopyL = new Float32Array(2048);
    let dryCopyR = new Float32Array(2048);

    const noisePow = new Float32Array(HALF_BINS);
    const minPow = new Float32Array(HALF_BINS);
    const pSmooth = new Float32Array(HALF_BINS);
    const prevGain = new Float32Array(HALF_BINS);
    const prevGamma = new Float32Array(HALF_BINS);
    const nrfGain = new Float32Array(HALF_BINS);
    const nrfGainTmp = new Float32Array(HALF_BINS);
    let nrfWarmupFrames = 0;
    let minWinCounter = 0;

    const pInstBuf = new Float32Array(HALF_BINS);
    const toneScore = new Float32Array(HALF_BINS);
    const anftGain = new Float32Array(HALF_BINS);
    const anftTarget = new Float32Array(HALF_BINS);
    const MAX_NOTCHES = 5;

    const NRL_TAPS = 40;
    const NRL_DELAY = 20;
    const NRL_BUF = 64;
    const NRL_MASK = NRL_BUF - 1;
    const NRL_MU = 0.085;
    const NRL_LEAK = 0.99935;
    const NRL_EPS = 0.008;

    function createNrlChannel() {
        return {
            buf: new Float32Array(NRL_BUF),
            w: new Float32Array(NRL_TAPS),
            idx: 0,
            power: 0.0,
            recalcCounter: 0
        };
    }
    const nrlL = createNrlChannel();
    const nrlR = createNrlChannel();

    function resetFftBuffers() {
        inFrameL.fill(0);
        inFrameR.fill(0);
        olaL.fill(0);
        olaR.fill(0);
        inRd = inWr = inCount = 0;
        outRd = outWr = outCount = 0;
        fftPrimed = false;
    }

    function resetAdaptiveState() {
        noisePow.fill(0);
        minPow.fill(0);
        pSmooth.fill(0);
        prevGain.fill(1.0);
        prevGamma.fill(1.0);
        nrfGain.fill(1.0);
        nrfWarmupFrames = 0;
        minWinCounter = 0;
        toneScore.fill(0);
        anftGain.fill(1.0);
        anftTarget.fill(1.0);
        state.activeNotchesHz = [];
        nrlL.w.fill(0);
        nrlL.power = 0;
        nrlR.w.fill(0);
        nrlR.power = 0;
        updateUiButtons();
    }

    resetAdaptiveState();

    function processSingleHop(sr) {
        inFrameL.copyWithin(0, HOP_SIZE);
        inFrameR.copyWithin(0, HOP_SIZE);
        for (let i = 0; i < HOP_SIZE; i++) {
            inFrameL[HOP_SIZE + i] = inFifoL[inRd];
            inFrameR[HOP_SIZE + i] = inFifoR[inRd];
            inRd = (inRd + 1) & FIFO_MASK;
        }
        inCount -= HOP_SIZE;

        for (let i = 0; i < FFT_SIZE; i++) {
            const w = win[i];
            reL[i] = inFrameL[i] * w;
            imL[i] = 0.0;
            reR[i] = inFrameR[i] * w;
            imR[i] = 0.0;
        }

        fftInPlace(reL, imL, false);
        fftInPlace(reR, imR, false);

        for (let k = 0; k < HALF_BINS; k++) {
            const pL = reL[k] * reL[k] + imL[k] * imL[k];
            const pR = reR[k] * reR[k] + imR[k] * imR[k];
            pInstBuf[k] = 0.5 * (pL + pR);
        }

        if (state.anft) {
            anftTarget.fill(1.0);
            const maxBin = Math.min(HALF_BINS - 6, Math.round((19500 * FFT_SIZE) / sr));
            const candidates = [];

            for (let k = 1; k <= maxBin; k++) {
                const p = pInstBuf[k];
                const arr6 = [
                    pInstBuf[Math.max(0, k - 5)],
                    pInstBuf[Math.max(0, k - 4)],
                    pInstBuf[Math.max(0, k - 3)],
                    pInstBuf[Math.min(HALF_BINS - 1, k + 3)],
                    pInstBuf[Math.min(HALF_BINS - 1, k + 4)],
                    pInstBuf[Math.min(HALF_BINS - 1, k + 5)]
                ];
                let sum = 0;
                let max1 = -1.0;
                let max2 = -1.0;
                for (let m = 0; m < 6; m++) {
                    const v = arr6[m];
                    sum += v;
                    if (v > max1) { max2 = max1; max1 = v; }
                    else if (v > max2) { max2 = v; }
                }
                const flankFloor = Math.max(1e-11, (sum - max1 - max2) * 0.25);
                const isLocalPeak = (p >= pInstBuf[k - 1] && p >= pInstBuf[k + 1]);
                const ratio = p / flankFloor;

                if (isLocalPeak && p > 1e-6 && ratio > 12.5) {
                    toneScore[k] = Math.min(3.5, toneScore[k] + 0.16);
                } else {
                    toneScore[k] *= 0.91;
                }
                if (toneScore[k] >= 0.85) candidates.push(k);
            }

            candidates.sort((a, b) => (toneScore[b] * pInstBuf[b]) - (toneScore[a] * pInstBuf[a]));

            const selected = [];
            for (let c = 0; c < candidates.length && selected.length < MAX_NOTCHES; c++) {
                const k0 = candidates[c];
                if (selected.some((s) => Math.abs(s - k0) < 4)) continue;
                selected.push(k0);
                anftTarget[k0] = 0.0005;
                if (k0 - 1 >= 1) anftTarget[k0 - 1] = Math.min(anftTarget[k0 - 1], 0.03);
                if (k0 + 1 < HALF_BINS) anftTarget[k0 + 1] = Math.min(anftTarget[k0 + 1], 0.03);
                if (k0 - 2 >= 1) anftTarget[k0 - 2] = Math.min(anftTarget[k0 - 2], 0.30);
                if (k0 + 2 < HALF_BINS) anftTarget[k0 + 2] = Math.min(anftTarget[k0 + 2], 0.30);
            }

            for (let k = 0; k < HALF_BINS; k++) {
                const tgt = anftTarget[k];
                const cur = anftGain[k];
                const alpha = (tgt < cur) ? 0.45 : 0.14;
                anftGain[k] = cur + alpha * (tgt - cur);
            }

            const hzList = selected.map((k) => Math.round((k * sr) / FFT_SIZE)).sort((a, b) => a - b);
            const changed = hzList.length !== state.activeNotchesHz.length ||
                hzList.some((v, idx) => Math.abs(v - state.activeNotchesHz[idx]) > 60);
            state.activeNotchesHz = hzList;
            if (changed && typeof performance !== 'undefined') {
                const now = performance.now();
                if (now - state.lastUiUpdate > 250) {
                    state.lastUiUpdate = now;
                    updateUiButtons();
                }
            }
        } else {
            for (let k = 0; k < HALF_BINS; k++) anftGain[k] += 0.25 * (1.0 - anftGain[k]);
            if (state.activeNotchesHz.length) {
                state.activeNotchesHz = [];
                updateUiButtons();
            }
        }

        if (state.nrf) {
            const prof = NRF_PROFILES[state.nrfProfile] || NRF_PROFILES.med;
            const overSub = prof.overSub;
            const gMin = prof.gMin;
            const alphaDD = 0.93;
            const hfBinStart = Math.round((3200 * FFT_SIZE) / sr);

            nrfWarmupFrames++;
            minWinCounter++;
            const resetMinWindow = (minWinCounter >= 140);
            if (resetMinWindow) minWinCounter = 0;

            for (let k = 0; k < HALF_BINS; k++) {
                const gA = anftGain[k];
                const p = pInstBuf[k] * gA * gA;

                if (nrfWarmupFrames <= 1) {
                    pSmooth[k] = p;
                    noisePow[k] = p + 1e-12;
                    minPow[k] = p + 1e-12;
                } else {
                    pSmooth[k] = 0.68 * pSmooth[k] + 0.32 * p;
                    if (resetMinWindow) {
                        if (minPow[k] > 0 && noisePow[k] > minPow[k] * 1.25) {
                            noisePow[k] = 0.7 * noisePow[k] + 0.3 * (minPow[k] * 1.15);
                        }
                        minPow[k] = pSmooth[k] + 1e-12;
                    } else if (pSmooth[k] < minPow[k]) {
                        minPow[k] = pSmooth[k];
                    }

                    if (nrfWarmupFrames <= 14) {
                        noisePow[k] = (pSmooth[k] < noisePow[k])
                            ? (0.65 * noisePow[k] + 0.35 * pSmooth[k])
                            : (0.94 * noisePow[k] + 0.06 * pSmooth[k]);
                    } else if (pSmooth[k] < noisePow[k]) {
                        noisePow[k] = 0.85 * noisePow[k] + 0.15 * pSmooth[k];
                    } else if (pSmooth[k] < 2.6 * noisePow[k]) {
                        noisePow[k] = 0.9955 * noisePow[k] + 0.0045 * pSmooth[k];
                    } else {
                        noisePow[k] = 0.9996 * noisePow[k] + 0.0004 * pSmooth[k];
                    }
                }

                const nFloor = noisePow[k] + 1e-12;
                const gamma = Math.min(1000.0, p / nFloor);
                const xi = alphaDD * (prevGain[k] * prevGain[k] * prevGamma[k]) + (1.0 - alphaDD) * Math.max(gamma - 1.0, 0.0);
                const hfBoost = (k > hfBinStart) ? 1.18 : 1.0;
                nrfGainTmp[k] = Math.max(gMin, Math.min(1.0, xi / (xi + overSub * hfBoost)));
                prevGamma[k] = gamma;
            }

            nrfGain[0] = nrfGainTmp[0];
            nrfGain[HALF_BINS - 1] = nrfGainTmp[HALF_BINS - 1];
            for (let k = 1; k < HALF_BINS - 1; k++) {
                const sm = 0.16 * nrfGainTmp[k - 1] + 0.68 * nrfGainTmp[k] + 0.16 * nrfGainTmp[k + 1];
                nrfGain[k] = 0.72 * sm + 0.28 * prevGain[k];
                prevGain[k] = nrfGain[k];
            }
        } else {
            nrfGain.fill(1.0);
        }

        for (let k = 0; k < HALF_BINS; k++) {
            const g = anftGain[k] * nrfGain[k];
            reL[k] *= g; imL[k] *= g;
            reR[k] *= g; imR[k] *= g;
            if (k > 0 && k < (FFT_SIZE >> 1)) {
                const mk = FFT_SIZE - k;
                reL[mk] = reL[k]; imL[mk] = -imL[k];
                reR[mk] = reR[k]; imR[mk] = -imR[k];
            }
        }

        fftInPlace(reL, imL, true);
        fftInPlace(reR, imR, true);

        for (let i = 0; i < FFT_SIZE; i++) {
            const w = win[i];
            olaL[i] += reL[i] * w;
            olaR[i] += reR[i] * w;
        }

        for (let i = 0; i < HOP_SIZE; i++) {
            outFifoL[outWr] = olaL[i];
            outFifoR[outWr] = olaR[i];
            outWr = (outWr + 1) & FIFO_MASK;
        }
        outCount += HOP_SIZE;

        olaL.copyWithin(0, HOP_SIZE);
        olaR.copyWithin(0, HOP_SIZE);
        olaL.fill(0, HOP_SIZE);
        olaR.fill(0, HOP_SIZE);
    }

    function processNrlChannel(ch, data, len, wetStart, wetStep) {
        const buf = ch.buf;
        const w = ch.w;
        let idx = ch.idx;
        let pwr = ch.power;
        let wet = wetStart;

        for (let n = 0; n < len; n++) {
            const x = data[n];
            buf[idx] = x;

            const newestTap = buf[(idx - NRL_DELAY) & NRL_MASK];
            const droppedTap = buf[(idx - NRL_DELAY - NRL_TAPS) & NRL_MASK];
            pwr += newestTap * newestTap - droppedTap * droppedTap;
            if (pwr < 0.0 || ++ch.recalcCounter >= 4096) {
                ch.recalcCounter = 0;
                pwr = 0.0;
                for (let i = 0; i < NRL_TAPS; i++) {
                    const v = buf[(idx - NRL_DELAY - i) & NRL_MASK];
                    pwr += v * v;
                }
            }

            let y = 0.0;
            for (let i = 0; i < NRL_TAPS; i++) {
                y += w[i] * buf[(idx - NRL_DELAY - i) & NRL_MASK];
            }

            const err = x - y;
            const step = (NRL_MU * err) / (pwr + NRL_EPS);
            for (let i = 0; i < NRL_TAPS; i++) {
                let wi = NRL_LEAK * w[i] + step * buf[(idx - NRL_DELAY - i) & NRL_MASK];
                if (wi > 1.5) wi = 1.5;
                else if (wi < -1.5) wi = -1.5;
                w[i] = wi;
            }

            const processed = 0.86 * y + 0.14 * x;
            wet = Math.max(0.0, Math.min(1.0, wet + wetStep));
            data[n] = x + wet * (processed - x);
            idx = (idx + 1) & NRL_MASK;
        }

        ch.idx = idx;
        ch.power = pwr;
    }

    function processStereo(chL, chR, sampleRate) {
        if (!chL || !chR) return;
        const len = chL.length;
        if (len <= 0) return;
        const sr = sampleRate || 48000;
        state.sampleRate = sr;

        const wantFft = state.nrf || state.anft;
        const wantNrl = state.nrl;

        if (!wantFft && fftWet <= 0.0001 && !wantNrl && nrlWet <= 0.0001) {
            if (fftPrimed) resetFftBuffers();
            return;
        }

        if (dryCopyL.length < len) {
            dryCopyL = new Float32Array(len);
            dryCopyR = new Float32Array(len);
        }

        if (wantFft || fftWet > 0.0001) {
            dryCopyL.set(chL);
            dryCopyR.set(chR);

            if (!fftPrimed) {
                resetFftBuffers();
                for (let i = 0; i < HOP_SIZE; i++) {
                    const sIdx = Math.min(i, len - 1);
                    outFifoL[outWr] = dryCopyL[sIdx];
                    outFifoR[outWr] = dryCopyR[sIdx];
                    outWr = (outWr + 1) & FIFO_MASK;
                }
                outCount = HOP_SIZE;
                fftPrimed = true;
            }

            for (let i = 0; i < len; i++) {
                inFifoL[inWr] = dryCopyL[i];
                inFifoR[inWr] = dryCopyR[i];
                inWr = (inWr + 1) & FIFO_MASK;
            }
            inCount += len;

            while (inCount >= HOP_SIZE) processSingleHop(sr);

            const targetWet = wantFft ? 1.0 : 0.0;
            const fadeRate = 1.0 / 720.0;
            for (let i = 0; i < len; i++) {
                if (fftWet < targetWet) fftWet = Math.min(targetWet, fftWet + fadeRate);
                else if (fftWet > targetWet) fftWet = Math.max(targetWet, fftWet - fadeRate);

                let fL = dryCopyL[i];
                let fR = dryCopyR[i];
                if (outCount > 0) {
                    fL = outFifoL[outRd];
                    fR = outFifoR[outRd];
                    outRd = (outRd + 1) & FIFO_MASK;
                    outCount--;
                }
                chL[i] = dryCopyL[i] + fftWet * (fL - dryCopyL[i]);
                chR[i] = dryCopyR[i] + fftWet * (fR - dryCopyR[i]);
            }

            if (!wantFft && fftWet <= 0.0001) resetFftBuffers();
        }

        if (wantNrl || nrlWet > 0.0001) {
            const targetNrl = wantNrl ? 1.0 : 0.0;
            const rampSamples = 720.0;
            const delta = targetNrl - nrlWet;
            const step = Math.abs(delta) < 1e-6 ? 0.0 : (delta > 0 ? Math.min(delta / len, 1.0 / rampSamples) : Math.max(delta / len, -1.0 / rampSamples));
            const startWet = nrlWet;
            processNrlChannel(nrlL, chL, len, startWet, step);
            processNrlChannel(nrlR, chR, len, startWet, step);
            nrlWet = Math.max(0.0, Math.min(1.0, startWet + step * len));
        }

        let badSample = false;
        for (let i = 0; i < len; i++) {
            let l = chL[i];
            let r = chR[i];
            if (!Number.isFinite(l) || !Number.isFinite(r)) {
                badSample = true;
                chL[i] = 0.0;
                chR[i] = 0.0;
                continue;
            }
            if (l > 0.98) l = 0.98 + 0.02 * Math.tanh((l - 0.98) * 5.0);
            else if (l < -0.98) l = -0.98 + 0.02 * Math.tanh((l + 0.98) * 5.0);
            if (r > 0.98) r = 0.98 + 0.02 * Math.tanh((r - 0.98) * 5.0);
            else if (r < -0.98) r = -0.98 + 0.02 * Math.tanh((r + 0.98) * 5.0);
            chL[i] = l;
            chR[i] = r;
        }
        if (badSample) {
            resetFftBuffers();
            resetAdaptiveState();
        }
    }

    function showDspToast(msg) {
        if (typeof window !== 'undefined' && window.NextGenUI && typeof window.NextGenUI.showToast === 'function') {
            window.NextGenUI.showToast(msg, 'info', 2200);
        }
    }

    function updateUiButtons() {
        if (typeof document === 'undefined') return;
        const nrfBtn = document.getElementById('ng-dsp-nrf-btn');
        const nrlBtn = document.getElementById('ng-dsp-nrl-btn');
        const anftBtn = document.getElementById('ng-dsp-anft-btn');
        const bar = document.getElementById('ng-audio-dsp-bar');
        const prof = NRF_PROFILES[state.nrfProfile] || NRF_PROFILES.med;

        if (nrfBtn) {
            nrfBtn.classList.toggle('active', state.nrf);
            nrfBtn.textContent = state.nrf && state.nrfProfile !== 'med' ? `NRF·${prof.label[0]}` : 'NRF';
            nrfBtn.title = `NRF — Spectral Noise Reduction (${prof.desc})\nClick: ON/OFF · Right-Click: LOW / MED / MAX`;
        }
        if (nrlBtn) {
            nrlBtn.classList.toggle('active', state.nrl);
            nrlBtn.title = 'NRL — Noise Reduction Leaky (Adaptive Time-Domain LMS)\nClick: ON/OFF';
        }
        if (anftBtn) {
            anftBtn.classList.toggle('active', state.anft);
            const cnt = state.anft ? state.activeNotchesHz.length : 0;
            anftBtn.textContent = cnt > 0 ? `ANFT·${cnt}` : 'ANFT';
            anftBtn.title = cnt > 0
                ? `ANFT — Adaptive FFT Multi-Notch (${cnt} active: ${state.activeNotchesHz.map((h) => `${h} Hz`).join(', ')})`
                : 'ANFT — Adaptive FFT Multi-Notch (up to 5 tones)';
        }
        if (bar) bar.classList.toggle('has-active', state.nrf || state.nrl || state.anft);
    }

    function setFilter(name, enabled) {
        const val = Boolean(enabled);
        if (name === 'nrf') {
            state.nrf = val;
            saveStorage('ng_dsp_nrf', val ? '1' : '0');
            if (val) { nrfWarmupFrames = 0; minWinCounter = 0; }
        } else if (name === 'nrl') {
            state.nrl = val;
            saveStorage('ng_dsp_nrl', val ? '1' : '0');
            if (val) { nrlL.w.fill(0); nrlR.w.fill(0); }
        } else if (name === 'anft') {
            state.anft = val;
            saveStorage('ng_dsp_anft', val ? '1' : '0');
            if (!val) { toneScore.fill(0); state.activeNotchesHz = []; }
        }
        updateUiButtons();
    }

    function cycleNrfProfile() {
        const idx = NRF_ORDER.indexOf(state.nrfProfile);
        state.nrfProfile = NRF_ORDER[(idx + 1) % NRF_ORDER.length];
        saveStorage('ng_dsp_nrf_profile', state.nrfProfile);
        const prof = NRF_PROFILES[state.nrfProfile];
        updateUiButtons();
        showDspToast(`NRF Mode: ${prof.label} — ${prof.desc}`);
    }

    function bindUi() {
        if (typeof document === 'undefined') return;
        const nrfBtn = document.getElementById('ng-dsp-nrf-btn');
        const nrlBtn = document.getElementById('ng-dsp-nrl-btn');
        const anftBtn = document.getElementById('ng-dsp-anft-btn');

        if (nrfBtn && !nrfBtn.dataset.dspBound) {
            nrfBtn.dataset.dspBound = '1';
            nrfBtn.addEventListener('click', () => {
                setFilter('nrf', !state.nrf);
                const prof = NRF_PROFILES[state.nrfProfile];
                showDspToast(state.nrf ? `NRF ON (${prof.label})` : 'NRF OFF');
            });
            nrfBtn.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                if (!state.nrf) setFilter('nrf', true);
                cycleNrfProfile();
            });
        }
        if (nrlBtn && !nrlBtn.dataset.dspBound) {
            nrlBtn.dataset.dspBound = '1';
            nrlBtn.addEventListener('click', () => {
                setFilter('nrl', !state.nrl);
                showDspToast(state.nrl ? 'NRL ON (Leaky LMS)' : 'NRL OFF');
            });
        }
        if (anftBtn && !anftBtn.dataset.dspBound) {
            anftBtn.dataset.dspBound = '1';
            anftBtn.addEventListener('click', () => {
                setFilter('anft', !state.anft);
                showDspToast(state.anft ? 'ANFT ON (FFT Multi-Notch)' : 'ANFT OFF');
            });
        }

        updateUiButtons();
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindUi);
        else bindUi();
    }

    const api = {
        processStereo,
        resetAdaptiveState,
        setFilter,
        cycleNrfProfile,
        getState: () => ({
            nrf: state.nrf,
            nrl: state.nrl,
            anft: state.anft,
            nrfProfile: state.nrfProfile,
            activeNotchesHz: state.activeNotchesHz.slice()
        })
    };

    if (typeof window !== 'undefined') window.FMNoiseDSP = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
