(function () {
    'use strict';

    /**
     * FM-DX NextGen (beta1 / Step 5b) — DAB+ Band III V2 Cockpit Controller.
     * Integrates with AbracaDABra --cli backend routes (/api/dab/* and /api/admin/dab/*).
     * Strictly DOM-safe API, offline-first, mutually exclusive audio with FM player.
     */

    const el = (id) => document.getElementById(id);
    const i18n = () => window.NextGenI18n || { t: (k) => k };
    const toast = (msg, type = 'info') => {
        if (window.NextGenUI && typeof window.NextGenUI.showToast === 'function') {
            window.NextGenUI.showToast(msg, type, 2800);
        }
    };

    const BAND_III_DEFAULT = [
        { block: '5A', freqKHz: 174928 }, { block: '5B', freqKHz: 176640 }, { block: '5C', freqKHz: 178352 }, { block: '5D', freqKHz: 180064 },
        { block: '6A', freqKHz: 181936 }, { block: '6B', freqKHz: 183648 }, { block: '6C', freqKHz: 185360 }, { block: '6D', freqKHz: 187072 },
        { block: '7A', freqKHz: 188928 }, { block: '7B', freqKHz: 190640 }, { block: '7C', freqKHz: 192352 }, { block: '7D', freqKHz: 194064 },
        { block: '8A', freqKHz: 195936 }, { block: '8B', freqKHz: 197648 }, { block: '8C', freqKHz: 199360 }, { block: '8D', freqKHz: 201072 },
        { block: '9A', freqKHz: 202928 }, { block: '9B', freqKHz: 204640 }, { block: '9C', freqKHz: 206352 }, { block: '9D', freqKHz: 208064 },
        { block: '10A', freqKHz: 209936 }, { block: '10B', freqKHz: 211648 }, { block: '10C', freqKHz: 213360 }, { block: '10D', freqKHz: 215072 },
        { block: '11A', freqKHz: 216928 }, { block: '11B', freqKHz: 218640 }, { block: '11C', freqKHz: 220352 }, { block: '11D', freqKHz: 222064 },
        { block: '12A', freqKHz: 223936 }, { block: '12B', freqKHz: 225648 }, { block: '12C', freqKHz: 227360 }, { block: '12D', freqKHz: 229072 },
        { block: '13A', freqKHz: 230784 }, { block: '13B', freqKHz: 232496 }, { block: '13C', freqKHz: 234208 }, { block: '13D', freqKHz: 235776 },
        { block: '13E', freqKHz: 237488 }, { block: '13F', freqKHz: 239200 }
    ];

    let channels = BAND_III_DEFAULT.slice();
    let lastStatus = null;
    let lastStatusRxMs = 0;
    let dabPollTimer = null;
    let lastSlideVer = 0;
    let lastSvcDigest = '';
    let lastMuxDigest = '';
    let lastMatrixDigest = '';
    let dabPlaying = false;
    let isAdmin = false;

    // WebAudio VU analyzer for DAB+ <audio>
    let dabAudioCtx = null;
    let dabSourceNode = null;
    let dabAnalyserL = null;
    let dabAnalyserR = null;
    let dabFreqDataL = null;
    let dabFreqDataR = null;
    let dabVuL = 0;
    let dabVuR = 0;
    let dabPeakL = 0;
    let dabPeakR = 0;
    let dabPeakTsL = 0;
    let dabPeakTsR = 0;

    // Band III waterfall scratch buffer, peak hold & hover state
    let dabWfScratch = null;
    let lastDabWfMs = 0;
    let dabHoverBlock = '';
    let dabHoverPos = null;
    let dabSnrPeak = 0;
    let dabSnrPeakTs = 0;

    // Classic FM-DX NextGen Cyber-SDR thermal waterfall palette (obsidian -> navy -> amber -> gold)
    function dabWaterfallColor(norm) {
        const n = Math.max(0, Math.min(1, norm));
        if (n < 0.16) {
            const p = n / 0.16;
            return `rgb(${Math.round(5 + p * 8)},${Math.round(12 + p * 18)},${Math.round(32 + p * 44)})`;
        }
        if (n < 0.38) {
            const p = (n - 0.16) / 0.22;
            return `rgb(${Math.round(13 + p * 52)},${Math.round(30 + p * 38)},${Math.round(76 + p * 60)})`;
        }
        if (n < 0.64) {
            const p = (n - 0.38) / 0.26;
            return `rgb(${Math.round(65 + p * 155)},${Math.round(68 + p * 65)},${Math.round(136 - p * 98)})`;
        }
        if (n < 0.84) {
            const p = (n - 0.64) / 0.20;
            return `rgb(${Math.round(220 + p * 35)},${Math.round(133 + p * 75)},${Math.round(38 + p * 22)})`;
        }
        const p = (n - 0.84) / 0.16;
        return `rgb(255,${Math.round(208 + p * 42)},${Math.round(60 + p * 125)})`;
    }

    function setText(id, val) {
        const node = el(id);
        if (node) node.textContent = String(val === undefined || val === null ? '' : val);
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
        return { W, H, physW, physH, dpr };
    }

    function getDabVolume() {
        const v = Number(el('ng-dab-vol-slider') ? el('ng-dab-vol-slider').value : 85);
        return Math.max(0, Math.min(1, Number.isFinite(v) ? v / 100 : 0.85));
    }

    // =========================================================================
    // AUDIO PLAYBACK (MUTUALLY EXCLUSIVE WITH FM PLAYER)
    // =========================================================================
    function updateDabAudioUi() {
        const btn = el('ng-dab-play-btn');
        if (btn) btn.classList.toggle('playing', dabPlaying);
        setText('ng-dab-play-icon', dabPlaying ? '■' : '▶');
        setText('ng-dab-play-txt', dabPlaying ? i18n().t('audio_stop') : i18n().t('audio_live'));
        if (window.NextGenAudioBus && typeof window.NextGenAudioBus.onAudioStateChanged === 'function') {
            window.NextGenAudioBus.onAudioStateChanged();
        }
    }

    function ensureDabVuPipeline(audioEl) {
        if (dabAudioCtx || !audioEl) return;
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        try {
            dabAudioCtx = new AudioCtx();
            dabSourceNode = dabAudioCtx.createMediaElementSource(audioEl);
            const splitter = dabAudioCtx.createChannelSplitter(2);
            dabAnalyserL = dabAudioCtx.createAnalyser();
            dabAnalyserR = dabAudioCtx.createAnalyser();
            dabAnalyserL.fftSize = 256;
            dabAnalyserR.fftSize = 256;
            dabFreqDataL = new Uint8Array(dabAnalyserL.frequencyBinCount);
            dabFreqDataR = new Uint8Array(dabAnalyserR.frequencyBinCount);

            dabSourceNode.connect(splitter);
            splitter.connect(dabAnalyserL, 0);
            splitter.connect(dabAnalyserR, 1);
            dabSourceNode.connect(dabAudioCtx.destination);
        } catch (e) {
            dabAudioCtx = null;
        }
    }

    async function startDabAudio(skipAutoSelect = false) {
        if (!lastStatus || !lastStatus.online) {
            toast(i18n().t('dab_ens_inactive'), 'warn');
            return;
        }

        const curSid = (lastStatus.current && lastStatus.current.sid) ? String(lastStatus.current.sid) : '';
        const svcs = Array.isArray(lastStatus.services) ? lastStatus.services : [];
        if (!skipAutoSelect && (!curSid || curSid === '0x0')) {
            if (svcs.length > 0 && svcs[0].sid) {
                const pick = await postJson('/api/dab/service', {
                    sid: svcs[0].sid,
                    scids: Number(svcs[0].scids) || 0
                });
                if (!pick.ok) {
                    toast(pick.data.error || `HTTP ${pick.status}`, 'warn');
                    return;
                }
                await new Promise((r) => setTimeout(r, 250));
            } else {
                toast(i18n().t('dab_ens_no_mux'), 'warn');
                return;
            }
        }

        if (window.NextGenAudioBus && typeof window.NextGenAudioBus.stopFm === 'function') {
            window.NextGenAudioBus.stopFm(true);
        }
        const audioEl = el('ng-dab-audio');
        if (!audioEl) return;

        ensureDabVuPipeline(audioEl);
        if (dabAudioCtx && dabAudioCtx.state === 'suspended') {
            try { await dabAudioCtx.resume(); } catch (e) {}
        }

        try {
            audioEl.pause();
            audioEl.removeAttribute('src');
        } catch (e) {}

        audioEl.volume = getDabVolume();
        audioEl.src = `/api/dab/stream?_t=${Date.now()}`;
        dabPlaying = true;
        updateDabAudioUi();

        try {
            await audioEl.play();
            toast(i18n().t('dab_audio_playing'), 'info');
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            dabPlaying = false;
            updateDabAudioUi();
            toast(`DAB+ stream error: ${err.message}`, 'error');
        }
    }

    function stopDabAudio(silent = false) {
        const audioEl = el('ng-dab-audio');
        if (audioEl) {
            try {
                audioEl.pause();
                audioEl.removeAttribute('src');
                audioEl.load();
            } catch (e) {}
        }
        const wasPlaying = dabPlaying;
        dabPlaying = false;
        dabVuL = 0;
        dabVuR = 0;
        updateDabAudioUi();
        if (wasPlaying && !silent) toast(i18n().t('dab_audio_stopped'), 'info');
    }

    // =========================================================================
    // BACKEND API CALLS (TUNE / SERVICE / SCAN / ADMIN HARDWARE)
    // =========================================================================
    async function postJson(url, payload = {}) {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        let data = {};
        try { data = await res.json(); } catch (e) {}
        return { ok: res.ok && data.ok !== false, status: res.status, data };
    }

    async function tuneBlock(block) {
        const ch = String(block || '').trim().toUpperCase();
        if (!ch) return;
        if (dabPlaying) stopDabAudio(true);
        const r = await postJson('/api/dab/tune', { channel: ch });
        if (!r.ok) {
            toast(r.data.error || `HTTP ${r.status}`, r.status === 429 ? 'warn' : 'error');
        } else {
            refreshStatus();
        }
    }

    async function selectService(sid, scids = 0) {
        const r = await postJson('/api/dab/service', { sid, scids });
        if (!r.ok) {
            toast(r.data.error || `HTTP ${r.status}`, 'warn');
            return;
        }
        startDabAudio(true);
        setTimeout(() => { refreshStatus(); }, 450);
    }

    async function toggleBandScan() {
        const isScanning = Boolean(lastStatus && lastStatus.scan && lastStatus.scan.scanning);
        const url = isScanning ? '/api/dab/scan-stop' : '/api/dab/scan';
        const r = await postJson(url, {});
        if (!r.ok) {
            toast(r.data.error || `HTTP ${r.status}`, r.status === 429 ? 'warn' : 'error');
        } else {
            refreshStatus();
        }
    }

    async function runAdminEngineAction(action) {
        if (!isAdmin) {
            toast(i18n().t('dab_admin_required'), 'warn');
            return;
        }
        setText('ng-dab-hw-msg', `${action}...`);
        const r = await postJson('/api/admin/dab/engine', { action });
        if (!r.ok) {
            setText('ng-dab-hw-msg', r.data.error || `HTTP ${r.status}`);
            toast(r.data.error || `HTTP ${r.status}`, 'error');
            return;
        }
        setText('ng-dab-hw-msg', `OK (${action})`);
        if (r.data && r.data.status) renderStatus(r.data.status);
        else refreshStatus();
    }

    async function updateAdminDabConfig(patch) {
        if (!isAdmin) {
            toast(i18n().t('dab_admin_required'), 'warn');
            return;
        }
        setText('ng-dab-hw-msg', 'Saving...');
        const r = await postJson('/api/admin/dab/config', patch);
        if (!r.ok) {
            setText('ng-dab-hw-msg', r.data.error || `HTTP ${r.status}`);
            toast(r.data.error || `HTTP ${r.status}`, 'error');
            return;
        }
        setText('ng-dab-hw-msg', 'Saved');
        if (r.data && r.data.status) renderStatus(r.data.status);
        else refreshStatus();
    }

    async function refreshAdminDevices() {
        if (!isAdmin) return;
        try {
            const res = await fetch('/api/admin/dab/devices', { cache: 'no-store' });
            const d = await res.json();
            if (!res.ok || !d.ok) return;
            const sel = el('ng-dab-device-select');
            if (!sel) return;
            const curVal = (d.current && d.current.deviceSerial) || '';
            while (sel.firstChild) sel.removeChild(sel.firstChild);
            const autoOpt = document.createElement('option');
            autoOpt.value = '';
            autoOpt.textContent = i18n().t('dab_usb_auto_opt');
            sel.appendChild(autoOpt);
            for (const dev of (d.devices || [])) {
                const opt = document.createElement('option');
                opt.value = dev.abracaId || dev.serial || '';
                opt.textContent = dev.label || dev.abracaId || `RTL-SDR #${dev.index}`;
                sel.appendChild(opt);
            }
            sel.value = curVal;
        } catch (e) {}
    }

    // =========================================================================
    // RENDER STATUS (DOM-SAFE)
    // =========================================================================
    function populateBlockSelect() {
        const sel = el('ng-dab-block-select');
        if (!sel) return;
        const cur = sel.value || '11B';
        while (sel.firstChild) sel.removeChild(sel.firstChild);
        for (const c of channels) {
            const opt = document.createElement('option');
            opt.value = c.block;
            opt.textContent = `${c.block} (${(c.freqKHz / 1000).toFixed(3)})`;
            sel.appendChild(opt);
        }
        sel.value = channels.some((c) => c.block === cur) ? cur : '11B';
    }

    function renderBlockMatrix(activeBlock, discoveredMuxes) {
        const muxSet = new Set((discoveredMuxes || []).map((m) => m.channel));
        const digest = `${activeBlock}|${Array.from(muxSet).sort().join(',')}`;
        if (digest === lastMatrixDigest) return;
        lastMatrixDigest = digest;

        const box = el('ng-dab-block-matrix');
        if (!box) return;
        while (box.firstChild) box.removeChild(box.firstChild);
        const euBlocks = channels.filter((c) => !c.block.startsWith('16') && !c.block.startsWith('17'));
        for (const c of euBlocks) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ng-dab-blk-btn'
                + (muxSet.has(c.block) ? ' has-mux' : '')
                + (c.block === activeBlock ? ' is-active' : '');
            btn.textContent = c.block;
            btn.title = `${c.block} — ${(c.freqKHz / 1000).toFixed(3)} MHz`;
            btn.addEventListener('click', () => tuneBlock(c.block));
            box.appendChild(btn);
        }
    }

    function renderServicesAndMuxes(data, activeCh) {
        const curSid = (data.current && data.current.sid) ? String(data.current.sid).toLowerCase() : '';
        const rawServices = Array.isArray(data.services) ? data.services : [];
        const muxes = Array.isArray(data.discoveredMuxes) ? data.discoveredMuxes : [];

        setText('ng-dab-svc-count', rawServices.length);
        setText('ng-dab-mux-count', muxes.length);

        const svcDigest = JSON.stringify({ curSid, s: rawServices });
        if (svcDigest !== lastSvcDigest) {
            lastSvcDigest = svcDigest;
            const listEl = el('ng-dab-services');
            if (listEl) {
                while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
                if (rawServices.length === 0) {
                    const empty = document.createElement('div');
                    empty.className = 'ng-service-item is-empty';
                    empty.textContent = i18n().t('dab_svc_empty_wait');
                    listEl.appendChild(empty);
                } else {
                    rawServices.forEach((sv, idx) => {
                        const sidStr = String(sv.sid || '');
                        const isAct = curSid && curSid !== '0x0' && sidStr.toLowerCase() === curSid;
                        const row = document.createElement('button');
                        row.type = 'button';
                        row.className = 'ng-service-item' + (isAct ? ' active' : '');

                        const cIdx = document.createElement('span');
                        cIdx.textContent = String(idx + 1);
                        const cLbl = document.createElement('span');
                        cLbl.textContent = sv.label || sidStr || 'Service';
                        const cCodec = document.createElement('span');
                        cCodec.textContent = sv.dabPlus === false ? 'MP2' : 'DAB+';
                        const cRate = document.createElement('span');
                        cRate.textContent = sv.bitRate ? `${sv.bitRate}k` : '--';
                        const cSub = document.createElement('span');
                        cSub.textContent = sv.subChId !== undefined ? `Ch ${sv.subChId}` : '--';
                        const cSid = document.createElement('span');
                        cSid.style.textAlign = 'right';
                        cSid.textContent = sidStr;

                        row.appendChild(cIdx);
                        row.appendChild(cLbl);
                        row.appendChild(cCodec);
                        row.appendChild(cRate);
                        row.appendChild(cSub);
                        row.appendChild(cSid);
                        row.addEventListener('click', () => selectService(sidStr, Number(sv.scids) || 0));
                        listEl.appendChild(row);
                    });
                }
            }
        }

        const muxDigest = JSON.stringify({ activeCh, m: muxes });
        if (muxDigest !== lastMuxDigest) {
            lastMuxDigest = muxDigest;
            const muxEl = el('ng-dab-muxes');
            if (muxEl) {
                while (muxEl.firstChild) muxEl.removeChild(muxEl.firstChild);
                if (muxes.length === 0) {
                    const empty = document.createElement('div');
                    empty.className = 'ng-service-item is-empty';
                    empty.textContent = i18n().t('dab_mux_none');
                    muxEl.appendChild(empty);
                } else {
                    for (const m of muxes) {
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.className = 'ng-mux-item';
                        const left = document.createElement('span');
                        left.textContent = `${m.channel} · ${m.ensembleLabel || 'MUX'}`;
                        const right = document.createElement('span');
                        right.textContent = `${(m.services || []).length} svc · ${Number(m.snr || 0).toFixed(1)} dB`;
                        btn.appendChild(left);
                        btn.appendChild(right);
                        btn.addEventListener('click', () => tuneBlock(m.channel));
                        muxEl.appendChild(btn);
                    }
                }
            }
        }
    }

    function renderStatus(data) {
        if (!data || typeof data !== 'object') return;
        lastStatus = data;
        lastStatusRxMs = Date.now();

        // USB & Engine status pills
        const usbPill = el('ng-dab-usb-pill');
        if (usbPill) {
            const cnt = Number(data.devicesCount || 0);
            if (cnt > 0 || data.devicePresent) {
                usbPill.textContent = cnt > 1 ? `${i18n().t('dab_usb_many')} (${cnt})` : i18n().t('dab_usb_one');
                usbPill.className = 'ng-dab-pill ok';
            } else {
                usbPill.textContent = i18n().t('dab_usb_none');
                usbPill.className = 'ng-dab-pill err';
            }
        }

        const engPill = el('ng-dab-engine-pill');
        if (engPill) {
            const st = String(data.engineState || 'stopped');
            const clsMap = { running: 'ok', starting: 'warn', no_device: 'warn', no_binary: 'err', error: 'err', stopped: '' };
            engPill.textContent = `ENG: ${st.toUpperCase()}`;
            engPill.className = `ng-dab-pill ${clsMap[st] || ''}`;
        }

        const syncLvl = Number(data.syncLevel || 0);
        const syncPill = el('ng-dab-sync-pill');
        if (syncPill) {
            const map = [['NO SYNC', ''], ['SYNC TIME', 'warn'], ['DAB+ FIC LOCK', 'cyan'], ['DAB+ SYNC LOCK', 'ok']];
            const [lbl, cls] = map[Math.max(0, Math.min(3, syncLvl))];
            syncPill.textContent = lbl;
            syncPill.className = `ng-dab-pill ${cls}`;
        }

        // Channel, frequency, ensemble
        const ch = data.channel || '11B';
        setText('ng-dab-block', ch);
        const sel = el('ng-dab-block-select');
        if (sel && sel.value !== ch && channels.some((c) => c.block === ch)) sel.value = ch;

        const freqKhz = Number(data.frequencyKHz) || (channels.find((c) => c.block === ch)?.freqKHz || 0);
        setText('ng-dab-freq', freqKhz ? `${(freqKhz / 1000).toFixed(3)} MHz` : '---.--- MHz');

        const ens = data.ensemble || {};
        setText('ng-dab-radar-mux', ens.valid && ens.label ? ens.label : (data.online ? 'SEARCHING' : 'STANDBY'));
        setText('ng-dab-eid', ens.eidHex || '0x----');
        setText('ng-dab-ecc', ens.eccHex || '--');
        setText('ng-dab-ens', ens.valid && ens.label ? ens.label : (data.online ? i18n().t('dab_ens_no_mux') : (data.engineError || i18n().t('dab_ens_inactive'))));

        // Current service & 6-pill Codec strip
        const cur = data.current || {};
        const adv = data.advanced || {};
        const svcList = Array.isArray(data.services) ? data.services : [];
        const curSidLower = cur.sid ? String(cur.sid).toLowerCase() : '';
        const matchedSvc = (curSidLower && curSidLower !== '0x0')
            ? svcList.find((sv) => String(sv.sid || '').toLowerCase() === curSidLower)
            : null;
        setText('ng-dab-svc-name', cur.label || (matchedSvc && matchedSvc.label) || (ens.valid ? i18n().t('dab_svc_select') : i18n().t('dab_svc_wait')));

        const activeBr = Number(adv.bitRate || (matchedSvc && matchedSvc.bitRate) || 0);
        const activeSubCh = (adv.subChId !== undefined && adv.subChId !== null)
            ? adv.subChId
            : ((matchedSvc && matchedSvc.subChId !== undefined && matchedSvc.subChId !== null) ? matchedSvc.subChId : null);
        let codecTxt = (matchedSvc && matchedSvc.dabPlus === false) ? 'MPEG-1 L2' : 'DAB+';
        let srTxt = '-- kHz';
        let modeTxt = '--';
        if (cur.audio) {
            if (cur.audio.coding && String(cur.audio.coding).toUpperCase().includes('MP2')) codecTxt = 'MPEG-1 L2';
            else if (cur.audio.parametricStereo) codecTxt = 'HE-AAC v2';
            else if (cur.audio.sbr) codecTxt = 'HE-AAC v1';
            else codecTxt = 'AAC-LC';
            if (cur.audio.sampleRate) srTxt = `${Math.round(Number(cur.audio.sampleRate) / 1000)} kHz`;
            modeTxt = cur.audio.parametricStereo ? 'PS STEREO' : (cur.audio.stereo ? 'STEREO' : 'MONO');
        }
        setText('ng-dab-c-codec', codecTxt);
        setText('ng-dab-c-kbps', activeBr ? `${activeBr} kbps` : '-- kbps');
        setText('ng-dab-c-khz', srTxt);
        setText('ng-dab-c-mode', modeTxt);
        setText('ng-dab-c-eep', adv.protectionLevel ? String(adv.protectionLevel) : 'EEP --');
        setText('ng-dab-c-subch', activeSubCh !== null ? `SubCh ${String(activeSubCh).padStart(2, '0')}` : 'SubCh --');

        // DLS / DL+ text & tags (pure DOM API)
        let dlsText = '';
        if (cur.dlPlusTitle || cur.dlPlusArtist) {
            dlsText = cur.dlPlusArtist ? `${cur.dlPlusArtist} — ${cur.dlPlusTitle}` : cur.dlPlusTitle;
        } else if (cur.dls) {
            dlsText = cur.dls;
        }
        setText('ng-dab-dls', dlsText || (cur.label ? i18n().t('dab_dls_waiting') : i18n().t('dab_dls_pick')));

        const dlTagsEl = el('ng-dab-dlplus-tags');
        if (dlTagsEl) {
            while (dlTagsEl.firstChild) dlTagsEl.removeChild(dlTagsEl.firstChild);
            const tags = Array.isArray(cur.dlPlusTags) ? cur.dlPlusTags.slice(0, 4) : [];
            for (const tg of tags) {
                const sp = document.createElement('span');
                sp.className = 'ng-dab-dltag';
                sp.textContent = `${tg.label || 'DL+'}: ${tg.text || ''}`;
                dlTagsEl.appendChild(sp);
            }
        }

        // MOT Slideshow (strictly frameless: invisible when empty, artwork only when received)
        const slideBox = el('ng-dab-slide-box');
        const slideImg = el('ng-dab-slide-img');
        const slVer = Number(cur.slideVersion || 0);
        const setSlideEmpty = () => {
            if (slideImg) {
                slideImg.hidden = true;
                slideImg.removeAttribute('src');
            }
            if (slideBox) {
                slideBox.classList.add('is-empty');
                slideBox.classList.remove('has-slide');
                slideBox.setAttribute('aria-hidden', 'true');
            }
        };
        if (slideImg && slideBox) {
            if (slVer > 0 && typeof cur.slUrl === 'string' && cur.slUrl.startsWith('/api/dab/slideshow')) {
                if (slVer !== lastSlideVer) {
                    lastSlideVer = slVer;
                    slideImg.onload = () => {
                        if (slideImg.naturalWidth > 0) {
                            slideImg.hidden = false;
                            slideBox.classList.remove('is-empty');
                            slideBox.classList.add('has-slide');
                            slideBox.setAttribute('aria-hidden', 'false');
                        } else {
                            setSlideEmpty();
                        }
                    };
                    slideImg.onerror = () => setSlideEmpty();
                    slideImg.src = cur.slUrl;
                }
            } else {
                lastSlideVer = 0;
                setSlideEmpty();
            }
        }

        // Radar dial & RF/FEC metrics
        const snrVal = Number(data.snr || 0);
        setText('ng-dab-snr', data.online ? `${snrVal.toFixed(1)} dB` : '-- dB');
        setText('ng-dab-dial-snr', data.online && snrVal > 0 ? snrVal.toFixed(1) : '--');
        const dialArc = el('ng-dab-dial-arc');
        if (dialArc) {
            const ratio = data.online ? Math.max(0, Math.min(1, snrVal / 24)) : 0;
            dialArc.setAttribute('stroke-dashoffset', (515.22 * (1 - ratio)).toFixed(1));
        }
        const dialNeedle = el('ng-dab-dial-needle');
        if (dialNeedle) {
            const ang = data.online && syncLvl >= 1 ? Math.round(-60 + Math.min(1, snrVal / 24) * 240) : 0;
            dialNeedle.setAttribute('transform', `rotate(${ang} 90 90)`);
        }

        setText('ng-dab-rf-level', Number.isFinite(Number(adv.rfLevel)) ? `${Number(adv.rfLevel).toFixed(1)} dBm` : '-- dBm');
        setText('ng-dab-offset', Number.isFinite(Number(adv.freqOffsetHz)) ? `${Math.round(Number(adv.freqOffsetHz))} Hz` : '-- Hz');
        setText('ng-dab-live-gain', Number.isFinite(Number(adv.gain)) ? `${Number(adv.gain).toFixed(1)} dB` : '-- dB');

        const ds = adv.decodingStats || null;
        const fibFill = el('ng-dab-fib-fill');
        if (fibFill) {
            if (ds && Number(ds.fibCntr || 0) > 0) {
                const pct = Math.max(0, Math.min(100, Math.round(((ds.fibCntr - (ds.fibErrorCntr || 0)) / ds.fibCntr) * 100)));
                fibFill.style.width = `${pct}%`;
                fibFill.className = `ng-dab-a-ffill ${pct >= 85 ? 'ok' : (pct >= 45 ? 'warn' : 'err')}`;
            } else {
                fibFill.style.width = syncLvl >= 2 ? '100%' : '0%';
                fibFill.className = 'ng-dab-a-ffill ok';
            }
        }
        const mscFill = el('ng-dab-msc-fill');
        if (mscFill) {
            if (ds) {
                const okC = Number(ds.mscCrcOkCntr || 0);
                const errC = Number(ds.mscCrcErrorCntr || 0);
                const pct = okC + errC > 0 ? Math.round((okC / (okC + errC)) * 100) : (syncLvl >= 2 ? 90 : 0);
                mscFill.style.width = `${pct}%`;
                mscFill.className = `ng-dab-a-ffill ${pct >= 90 ? 'ok' : (pct >= 50 ? 'warn' : 'err')}`;
            } else {
                mscFill.style.width = '0%';
            }
        }

        setText('ng-dab-tii-badge', ens.valid ? `EID: ${ens.eidHex || '--'} · ECC: ${ens.eccHex || '--'}` : 'EID: -- · ECC: --');
        const rsBadge = el('ng-dab-rs-badge');
        if (rsBadge) {
            const rsCnt = ds ? Number(ds.rsUncorrectableCntr || 0) : null;
            rsBadge.textContent = rsCnt !== null ? `RS ERR: ${rsCnt}` : 'RS ERR: --';
            rsBadge.className = `ng-dab-v2-fec-chip ${rsCnt === null ? '' : (rsCnt === 0 ? 'ok' : (rsCnt < 20 ? 'warn' : 'err'))}`;
        }
        const mscBadge = el('ng-dab-msc-badge');
        if (mscBadge) {
            const mscErr = ds ? Number(ds.mscCrcErrorCntr || 0) : null;
            mscBadge.textContent = mscErr === null ? 'MSC: --' : (mscErr === 0 ? 'MSC: OK' : `MSC: ${mscErr} ERR`);
            mscBadge.className = `ng-dab-v2-fec-chip ${mscErr === null ? '' : (mscErr === 0 ? 'ok' : 'warn')}`;
        }
        const fibBadge = el('ng-dab-fec-fib');
        if (fibBadge) {
            const fibErr = ds ? Number(ds.fibErrorCntr || 0) : null;
            fibBadge.textContent = fibErr !== null ? `FIB: ${fibErr}` : 'FIB: --';
            fibBadge.className = `ng-dab-v2-fec-chip ${fibErr === null ? '' : (fibErr === 0 ? 'ok' : 'warn')}`;
        }

        // Config controls sync
        const cfg = data.config || {};
        const agcMode = cfg.agcMode || 'software';
        setText('ng-dab-agc-badge', agcMode === 'hardware' ? 'DEVICE' : (agcMode === 'manual' ? 'MANUAL' : 'SW AGC'));
        setText('ng-dab-agc-desc', agcMode === 'hardware' ? i18n().t('dab_agc_hw_desc') : (agcMode === 'manual' ? i18n().t('dab_agc_man_desc') : i18n().t('dab_agc_sw_desc')));
        document.querySelectorAll('.ng-dab-agc-btn').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-agc') === agcMode);
        });
        const gainSlider = el('ng-dab-gain-slider');
        if (gainSlider) {
            const maxGainIdx = Math.max(15, Math.min(28, (Number(data.supportedGainsCount) || 16) - 1));
            if (Number(gainSlider.max) !== maxGainIdx) gainSlider.max = String(maxGainIdx);
            if (cfg.gainIndex !== undefined) {
                gainSlider.value = String(Math.min(maxGainIdx, Math.max(0, Number(cfg.gainIndex) || 0)));
                setText('ng-dab-gain-idx-lbl', `Idx ${gainSlider.value}`);
            }
        }
        const devSel = el('ng-dab-device-select');
        if (devSel && document.activeElement !== devSel) {
            if (isAdmin) {
                if (Array.from(devSel.options).some((o) => o.value === (cfg.deviceSerial || ''))) {
                    devSel.value = cfg.deviceSerial || '';
                }
            } else if (data.deviceName) {
                if (devSel.options.length !== 1 || devSel.options[0].textContent !== data.deviceName) {
                    while (devSel.firstChild) devSel.removeChild(devSel.firstChild);
                    const opt = document.createElement('option');
                    opt.value = '';
                    opt.textContent = data.deviceName;
                    devSel.appendChild(opt);
                }
            }
        }
        if (el('ng-dab-biast-btn')) el('ng-dab-biast-btn').classList.toggle('active', Boolean(cfg.biasT));
        setText('ng-dab-tuner-info', data.tunerType ? `Tuner: ${data.tunerType} (${data.binarySource})` : `Binary: ${data.binaryFound ? data.binarySource : 'missing'}`);

        const logBox = el('ng-dab-log-box');
        if (logBox && Array.isArray(data.logs)) {
            logBox.textContent = data.logs.join('\n') || '(no logs yet)';
        }

        // Band III scan progress
        const scan = data.scan || {};
        const scanWrap = el('ng-dab-scan-progress-wrap');
        const scanBtn = el('ng-dab-scan-btn');
        if (scanWrap) scanWrap.hidden = !scan.scanning;
        if (scan.scanning) {
            const pct = scan.total > 0 ? Math.round((scan.index / scan.total) * 100) : 0;
            setText('ng-dab-scan-label', `Scanning Band III — Block ${scan.currentChannel || ''}`);
            setText('ng-dab-scan-stats', `${scan.index}/${scan.total} · ${scan.foundMuxes || 0} mux · ${scan.foundServices || 0} svc`);
            if (el('ng-dab-scan-progress-fill')) el('ng-dab-scan-progress-fill').style.width = `${pct}%`;
            if (scanBtn) scanBtn.textContent = i18n().t('dab_scan_stop');
            setText('ng-dab-status', `SCAN ${scan.currentChannel || ''}`);
        } else {
            if (scanBtn) scanBtn.textContent = i18n().t('dab_scan_band');
            const stText = !data.online
                ? (data.engineState || 'STOPPED').toUpperCase()
                : (cur.playing && cur.label
                    ? `LIVE ▶ ${cur.label}`
                    : (ens.valid && svcList.length > 0
                        ? `${svcList.length} SVC`
                        : (syncLvl >= 1 ? 'SYNCING...' : 'SEARCHING')));
            setText('ng-dab-status', stText);
        }

        renderBlockMatrix(ch, data.discoveredMuxes || []);
        renderServicesAndMuxes(data, ch);
    }

    // =========================================================================
    // DAB+ CANVASES (CLASSIC FM-DX NEXTGEN SNR BAR, TWIN VU, SINGLE-LINE BAND III + WF, IQ, TRACE)
    // =========================================================================
    function drawDabSnrBar() {
        const canvas = el('ng-dab-snr-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const m = syncCanvasDpr(canvas, ctx);
        if (!m) return;
        ctx.clearRect(0, 0, m.W, m.H);

        const st = lastStatus || {};
        const snr = st.online ? Math.max(0, Number(st.snr || 0)) : 0;
        const now = Date.now();
        if (snr >= dabSnrPeak || now - dabSnrPeakTs > 1500) {
            dabSnrPeak = snr;
            dabSnrPeakTs = now;
        } else {
            dabSnrPeak = Math.max(snr, dabSnrPeak - 0.25);
        }

        const norm = Math.min(1, snr / 26);
        const peakNorm = Math.min(1, dabSnrPeak / 26);
        const segs = 28;
        const gap = 2;
        const segW = Math.max(2, (m.W - gap * (segs - 1)) / segs);
        const segH = Math.max(6, m.H - 4);
        const lit = Math.round(norm * segs);
        const peakIdx = dabSnrPeak > 0.3 ? Math.min(segs - 1, Math.max(0, Math.round(peakNorm * segs) - 1)) : -1;

        for (let i = 0; i < segs; i++) {
            const x = i * (segW + gap);
            const frac = i / (segs - 1);
            const isLit = i < lit;
            const isPeak = st.online && peakIdx >= 0 && i === peakIdx && peakIdx >= lit;
            if (isPeak) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(x, 2, segW, segH);
            } else if (isLit) {
                ctx.fillStyle = frac < 0.28 ? '#ffb830' : (frac < 0.65 ? '#28f78d' : '#00f0ff');
                ctx.fillRect(x, 2, segW, segH);
                ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
                ctx.fillRect(x, 2, segW, 2);
            } else {
                ctx.fillStyle = 'rgba(30, 56, 86, 0.38)';
                ctx.fillRect(x, 2, segW, segH);
            }
        }
    }

    function drawDabVu() {
        const canvas = el('ng-dab-vu-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const m = syncCanvasDpr(canvas, ctx);
        if (!m) return;
        ctx.clearRect(0, 0, m.W, m.H);

        if (dabPlaying && dabAnalyserL && dabAnalyserR && dabFreqDataL && dabFreqDataR) {
            dabAnalyserL.getByteFrequencyData(dabFreqDataL);
            dabAnalyserR.getByteFrequencyData(dabFreqDataR);
            let sL = 0;
            let sR = 0;
            for (let i = 0; i < dabFreqDataL.length; i++) {
                sL += dabFreqDataL[i];
                sR += dabFreqDataR[i];
            }
            const instL = Math.min(1, (sL / dabFreqDataL.length) / 145);
            const instR = Math.min(1, (sR / dabFreqDataR.length) / 145);
            dabVuL = dabVuL * 0.55 + instL * 0.45;
            dabVuR = dabVuR * 0.55 + instR * 0.45;
        } else {
            dabVuL *= 0.85;
            dabVuR *= 0.85;
        }

        const now = Date.now();
        if (dabVuL >= dabPeakL || now - dabPeakTsL > 1300) { dabPeakL = dabVuL; dabPeakTsL = now; }
        else { dabPeakL = Math.max(dabVuL, dabPeakL - 0.015); }
        if (dabVuR >= dabPeakR || now - dabPeakTsR > 1300) { dabPeakR = dabVuR; dabPeakTsR = now; }
        else { dabPeakR = Math.max(dabVuR, dabPeakR - 0.015); }

        const segs = 24;
        const padY = 4;
        const gap = 2;
        const segH = Math.max(2, (m.H - padY * 2 - gap * (segs - 1)) / segs);
        const colW = Math.floor((m.W - 34) / 2);

        const drawCol = (x, lvl, pk) => {
            const lit = Math.round(lvl * segs);
            const pkIdx = Math.min(segs - 1, Math.max(0, Math.round(pk * segs) - 1));
            for (let i = 0; i < segs; i++) {
                const frac = i / segs;
                let col = '#28f78d';
                if (frac >= 0.82) col = '#ff3860';
                else if (frac >= 0.64) col = '#ffb830';
                else if (frac < 0.25) col = '#00f0ff';
                const y = m.H - padY - (i + 1) * segH - i * gap;
                ctx.fillStyle = (i < lit || (i === pkIdx && pk > 0.02)) ? col : 'rgba(126, 162, 199, 0.13)';
                ctx.fillRect(x, y, colW, segH);
            }
        };

        drawCol(3, dabVuL, dabPeakL);
        drawCol(m.W - colW - 3, dabVuR, dabPeakR);

        ctx.font = 'bold 8.5px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'center';
        for (const [frac, txt] of [[0.95, '+3'], [0.82, '0'], [0.66, '-6'], [0.50, '-12'], [0.30, '-24'], [0.12, '-40']]) {
            const y = m.H - padY - frac * (m.H - padY * 2) + 3;
            ctx.fillStyle = frac >= 0.82 ? '#ff6d89' : (frac >= 0.66 ? '#ffb830' : '#7ea2c7');
            ctx.fillText(txt, m.W / 2, y);
        }
    }

    function drawBandIIISpectrum(time) {
        const specC = el('ng-dab-spec-canvas');
        const wfC = el('ng-dab-wf-canvas');
        if (!specC) return;
        const ctx = specC.getContext('2d');
        const m = syncCanvasDpr(specC, ctx);
        if (!m) return;

        const { W, H } = m;
        const F_MIN = 174.0;
        const F_MAX = 240.0;
        const padL = 36;
        const padR = 10;
        const padT = 16;
        const baseY = H - 20;
        const plotW = Math.max(40, W - padL - padR);
        const plotH = Math.max(30, baseY - padT);
        const dbMin = -105;
        const dbMax = -20;
        const dbSpan = dbMax - dbMin;
        const freqToX = (f) => padL + ((f - F_MIN) / (F_MAX - F_MIN)) * plotW;
        const dbToY = (db) => padT + ((dbMax - Math.max(dbMin, Math.min(dbMax, db))) / dbSpan) * plotH;

        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#040a16';
        ctx.fillRect(0, 0, W, H);

        const euBlocks = (channels.length ? channels : BAND_III_DEFAULT)
            .filter((c) => !c.block.startsWith('16') && !c.block.startsWith('17'));
        const st = lastStatus || {};
        const activeCh = st.channel || '';
        const activeSnr = Number(st.snr || 0);
        const syncLvl = Number(st.syncLevel || 0);
        const adv = st.advanced || {};
        const liveRf = (adv.rfLevel !== undefined && adv.rfLevel !== null && Number.isFinite(Number(adv.rfLevel)))
            ? Number(adv.rfLevel)
            : null;
        // Keep clean baseline noise floor (-95.5 dBm) so real RF presence on active block stands out clearly
        const floorDb = -95.5;

        // 1. Clean Cyber-SDR dBm & Band III block grid
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.09)';
        ctx.lineWidth = 1;
        ctx.font = '600 9px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#6285ab';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        [-30, -50, -70, -90].forEach((db) => {
            const y = Math.round(dbToY(db)) + 0.5;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(padL + plotW, y);
            ctx.stroke();
            ctx.fillText(String(db), padL - 5, y);
        });

        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        const axisBlocks = ['5A', '6A', '7A', '8A', '9A', '10A', '11A', '11B', '11D', '12A', '12D', '13A', '13F'];
        axisBlocks.forEach((blk) => {
            const chObj = euBlocks.find((c) => c.block === blk);
            if (!chObj) return;
            const gx = Math.round(freqToX(chObj.freqKHz / 1000)) + 0.5;
            ctx.strokeStyle = 'rgba(0, 240, 255, 0.08)';
            ctx.beginPath();
            ctx.moveTo(gx, padT);
            ctx.lineTo(gx, baseY);
            ctx.stroke();
            ctx.fillStyle = (activeCh === blk) ? '#ffb830' : '#7398bf';
            ctx.fillText(blk, gx, H - 5);
        });
        ctx.textAlign = 'left';

        // 2. Map discovered muxes + active tuned block (including borderline RF energy even when syncLevel === 0)
        const muxMap = new Map();
        if (Array.isArray(st.discoveredMuxes)) {
            st.discoveredMuxes.forEach((mx) => {
                if (mx && mx.channel) muxMap.set(mx.channel, mx);
            });
        }

        const plateauBlocks = [];
        euBlocks.forEach((c) => {
            const fMhz = c.freqKHz / 1000;
            const mx = muxMap.get(c.block);
            const isCur = c.block === activeCh;
            let snr = 0;
            let topDb = null;

            if (isCur && st.online && (syncLvl >= 1 || activeSnr > 0.5)) {
                snr = activeSnr;
                topDb = Math.max(floorDb + 8, Math.min(-26, floorDb + 8 + snr * 2.25));
                if (liveRf !== null && liveRf > topDb) topDb = Math.min(-26, liveRf);
            } else if (isCur && st.online && liveRf !== null && liveRf > floorDb + 3.5) {
                // Real borderline RF energy on the active block (e.g. -80.5 dBm on 11D before OFDM sync lock)
                topDb = Math.min(-26, liveRf);
                snr = mx && Number(mx.snr || 0) > 0 ? Number(mx.snr) : 0;
            } else if (mx && Number(mx.snr || 0) > 0) {
                snr = Number(mx.snr || 0);
                topDb = Math.max(floorDb + 8, Math.min(-26, floorDb + 8 + snr * 2.25));
            }

            if (topDb !== null) {
                plateauBlocks.push({
                    block: c.block,
                    freq: fMhz,
                    topDb,
                    snr,
                    isCur,
                    rfOnly: isCur && syncLvl === 0 && activeSnr <= 0.5,
                    label: (mx && mx.ensembleLabel) ? mx.ensembleLabel : ''
                });
            }
        });

        // 3. Build single-line Band III OFDM spectral trace (classic fm-dx-nextgen style)
        const bins = Math.min(340, Math.max(140, Math.floor(plotW / 2.2)));
        const ampDb = new Float32Array(bins);
        for (let i = 0; i < bins; i++) {
            const f = F_MIN + (i / (bins - 1)) * (F_MAX - F_MIN);
            let val = floorDb + Math.sin(i * 0.73 + time * 0.008) * 1.1 + Math.cos(i * 1.9 - time * 0.011) * 0.9;
            for (let b = 0; b < plateauBlocks.length; b++) {
                const pb = plateauBlocks[b];
                const df = Math.abs(f - pb.freq);
                if (df <= 0.92) {
                    const flat = df <= 0.68 ? 1.0 : Math.max(0, 1 - (df - 0.68) / 0.24);
                    const pwr = floorDb + (pb.topDb - floorDb) * Math.pow(flat, 0.55);
                    if (pwr > val) {
                        val = pwr + Math.sin(i * 1.4 + time * 0.012) * 0.55;
                    }
                }
            }
            ampDb[i] = val;
        }

        // 4. Fill individual glowing OFDM plateaus under the trace
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, padT - 1, plotW, plotH + 2);
        ctx.clip();

        plateauBlocks.forEach((pb) => {
            const x0 = freqToX(pb.freq - 0.90);
            const x1 = freqToX(pb.freq + 0.90);
            const yTop = dbToY(pb.topDb);
            const grad = ctx.createLinearGradient(0, yTop, 0, baseY);
            if (pb.isCur) {
                grad.addColorStop(0, pb.rfOnly ? 'rgba(255, 184, 48, 0.34)' : 'rgba(255, 184, 48, 0.45)');
                grad.addColorStop(0.55, 'rgba(0, 240, 255, 0.26)');
                grad.addColorStop(1, 'rgba(0, 240, 255, 0.03)');
            } else {
                grad.addColorStop(0, 'rgba(0, 240, 255, 0.40)');
                grad.addColorStop(1, 'rgba(40, 247, 141, 0.03)');
            }
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(x0, baseY);
            ctx.lineTo(freqToX(pb.freq - 0.68), yTop);
            ctx.lineTo(freqToX(pb.freq + 0.68), yTop);
            ctx.lineTo(x1, baseY);
            ctx.closePath();
            ctx.fill();
        });

        // 5. Crisp single cyan spectral line trace (#38f5ff)
        ctx.beginPath();
        for (let i = 0; i < bins; i++) {
            const x = padL + (i / (bins - 1)) * plotW;
            const y = dbToY(ampDb[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#38f5ff';
        ctx.lineWidth = 1.45;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();

        // 6. Floating block tags above detected / active plateaus
        if (plateauBlocks.length > 0) {
            ctx.save();
            ctx.font = '700 9.5px "JetBrains Mono", Consolas, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'alphabetic';
            const placed = [];
            const sorted = plateauBlocks.slice().sort((a, b) => (b.isCur ? 1 : 0) - (a.isCur ? 1 : 0) || b.topDb - a.topDb);
            for (const pb of sorted) {
                const px = freqToX(pb.freq);
                const py = dbToY(pb.topDb);
                const lbl = pb.block;
                const tw = Math.ceil(ctx.measureText(lbl).width);
                const lx = Math.max(padL + tw / 2 + 2, Math.min(padL + plotW - tw / 2 - 2, px));
                const ly = Math.max(12, py - 5);
                if (placed.some((xPrev) => Math.abs(lx - xPrev) < 22)) continue;
                placed.push(lx);

                ctx.lineWidth = 3;
                ctx.strokeStyle = 'rgba(4, 10, 22, 0.92)';
                ctx.strokeText(lbl, lx, ly);
                ctx.fillStyle = pb.isCur ? '#ffb830' : '#80f2d4';
                ctx.fillText(lbl, lx, ly);
            }
            ctx.restore();
        }

        // 7. Scanning radar sweep beam
        if (st.scan && st.scan.scanning) {
            const sweepRel = (time * 0.42) % plotW;
            const sx = padL + sweepRel;
            const sGrad = ctx.createLinearGradient(sx - 56, 0, sx + 8, 0);
            sGrad.addColorStop(0, 'rgba(0, 240, 255, 0)');
            sGrad.addColorStop(1, 'rgba(0, 240, 255, 0.36)');
            ctx.fillStyle = sGrad;
            const rx = Math.max(padL, sx - 56);
            ctx.fillRect(rx, padT, Math.min(padL + plotW, sx + 8) - rx, plotH);
        }

        // 8. Active tuned block translucent window highlight (1.536 MHz OFDM width)
        if (activeCh) {
            const actObj = euBlocks.find((c) => c.block === activeCh);
            if (actObj) {
                const fAct = actObj.freqKHz / 1000;
                const leftX = Math.max(padL, freqToX(fAct - 0.768));
                const rightX = Math.min(padL + plotW, freqToX(fAct + 0.768));
                if (rightX > leftX) {
                    ctx.fillStyle = 'rgba(255, 184, 48, 0.10)';
                    ctx.fillRect(leftX, padT, rightX - leftX, plotH);
                    const cx = Math.round(freqToX(fAct)) + 0.5;
                    ctx.strokeStyle = 'rgba(255, 184, 48, 0.55)';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(cx, padT);
                    ctx.lineTo(cx, baseY);
                    ctx.stroke();
                }
            }
        }

        // 9. L-Shaped Axis Spine
        ctx.strokeStyle = 'rgba(130, 180, 215, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL - 0.5, padT);
        ctx.lineTo(padL - 0.5, baseY + 0.5);
        ctx.lineTo(padL + plotW + 0.5, baseY + 0.5);
        ctx.stroke();

        // 10. Hover Circle & Tooltip Box
        if (dabHoverBlock && dabHoverPos) {
            const hc = euBlocks.find((c) => c.block === dabHoverBlock);
            if (hc) {
                const hf = hc.freqKHz / 1000;
                const cx = freqToX(hf);
                const binIdx = Math.max(0, Math.min(bins - 1, Math.round(((hf - F_MIN) / (F_MAX - F_MIN)) * (bins - 1))));
                const cy = dbToY(ampDb[binIdx]);

                ctx.beginPath();
                ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(0, 240, 255, 0.25)';
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1.8;
                ctx.stroke();

                const pb = plateauBlocks.find((p) => p.block === hc.block);
                const tip = pb
                    ? (pb.rfOnly
                        ? `${hc.block} · ${hf.toFixed(2)} MHz · ${pb.topDb.toFixed(1)} dBm (RF)`
                        : `${hc.block} · ${hf.toFixed(2)} MHz · ${pb.snr.toFixed(1)} dB${pb.label ? ' · ' + pb.label : ''}`)
                    : `${hc.block} · ${hf.toFixed(2)} MHz`;
                ctx.font = '700 10.5px "JetBrains Mono", Consolas, monospace';
                const tw = Math.ceil(ctx.measureText(tip).width) + 14;
                const th = 21;
                let tx = Math.round(cx + 10);
                let ty = Math.round(cy - th - 8);
                if (tx + tw > W - 6) tx = Math.round(dabHoverPos.x - tw - 10);
                if (tx < padL + 4) tx = padL + 4;
                if (ty < 4) ty = Math.round(cy + 10);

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

        // 11. Classic Cyber-SDR Waterfall Row (~65ms)
        if (wfC && time - lastDabWfMs >= 65) {
            lastDabWfMs = time;
            const wfCtx = wfC.getContext('2d');
            const wm = syncCanvasDpr(wfC, wfCtx);
            if (wm) {
                const { physW, physH, dpr: wDpr } = wm;
                if (!dabWfScratch) dabWfScratch = document.createElement('canvas');
                if (dabWfScratch.width !== physW || dabWfScratch.height !== physH) {
                    dabWfScratch.width = physW;
                    dabWfScratch.height = physH;
                    const initCtx = dabWfScratch.getContext('2d');
                    initCtx.fillStyle = '#040a16';
                    initCtx.fillRect(0, 0, physW, physH);
                }
                const sCtx = dabWfScratch.getContext('2d');
                sCtx.setTransform(1, 0, 0, 1, 0, 0);
                sCtx.clearRect(0, 0, physW, physH);
                sCtx.drawImage(wfC, 0, 0);

                const rowPx = Math.max(1, Math.round(wDpr));
                wfCtx.save();
                wfCtx.setTransform(1, 0, 0, 1, 0, 0);
                wfCtx.imageSmoothingEnabled = false;
                wfCtx.fillStyle = '#040a16';
                wfCtx.fillRect(0, 0, physW, physH);
                if (physH > rowPx) {
                    wfCtx.drawImage(dabWfScratch, 0, 0, physW, physH - rowPx, 0, rowPx, physW, physH - rowPx);
                }
                for (let i = 0; i < bins; i++) {
                    const x0 = Math.floor((padL + (i / (bins - 1)) * plotW) * wDpr);
                    const x1 = Math.ceil((padL + ((i + 1) / (bins - 1)) * plotW) * wDpr);
                    const norm = Math.max(0.02, Math.min(0.98, (ampDb[i] - dbMin) / dbSpan));
                    wfCtx.fillStyle = dabWaterfallColor(norm);
                    wfCtx.fillRect(x0, 0, Math.max(1, x1 - x0), rowPx);
                }
                wfCtx.restore();
            }
        }
    }

    function drawOfdmConstellationAndTrace(time) {
        const st = lastStatus || {};
        const snrVal = Number(st.snr || 0);
        const syncLvl = Number(st.syncLevel || 0);
        const adv = st.advanced || {};
        const freqOff = Number(adv.freqOffsetHz || 0);

        // 1. Classic FM-DX NextGen DQPSK 4-Cluster IQ Constellation (with reticle rings & EVM %)
        const cCan = el('ng-dab-const-canvas');
        if (cCan) {
            const ctx = cCan.getContext('2d');
            const m = syncCanvasDpr(cCan, ctx);
            if (m) {
                const { W, H } = m;
                const cx = W / 2;
                const cy = H / 2;
                const rad = Math.max(24, Math.min(cx, cy) - 14);
                ctx.clearRect(0, 0, W, H);
                ctx.fillStyle = '#030710';
                ctx.fillRect(0, 0, W, H);

                ctx.strokeStyle = 'rgba(0, 240, 255, 0.16)';
                ctx.lineWidth = 1;
                [1, 0.64].forEach((r) => {
                    ctx.beginPath();
                    ctx.arc(cx, cy, rad * r, 0, Math.PI * 2);
                    ctx.stroke();
                });
                ctx.beginPath();
                ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
                ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
                ctx.stroke();

                if (st.online && syncLvl >= 1 && snrVal > 0) {
                    const sigma = Math.max(0.032, Math.min(0.36, 1.25 / Math.max(2.5, snrVal)));
                    const rot = (freqOff / 1000) * 0.18;
                    const qPts = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
                    const tPhase = Math.floor(time / 120);
                    ctx.fillStyle = snrVal >= 12 ? '#00f0ff' : (snrVal >= 6 ? '#28f78d' : '#ffb830');
                    for (let q = 0; q < 4; q++) {
                        const baseAngle = Math.atan2(qPts[q][1], qPts[q][0]) + rot;
                        const qx = Math.cos(baseAngle) * rad * 0.56;
                        const qy = Math.sin(baseAngle) * rad * 0.56;
                        for (let p = 0; p < 24; p++) {
                            const h1 = Math.sin((q * 31 + p) * 12.9898 + tPhase * 0.71) * 43758.5453;
                            const h2 = Math.cos((q * 19 + p) * 78.233 + tPhase * 0.53) * 23421.631;
                            const u1 = h1 - Math.floor(h1) - 0.5;
                            const u2 = h2 - Math.floor(h2) - 0.5;
                            const px = cx + qx + u1 * rad * sigma * 1.45;
                            const py = cy - qy + u2 * rad * sigma * 1.45;
                            ctx.globalAlpha = 0.78;
                            ctx.fillRect(px - 1, py - 1, 2.2, 2.2);
                        }
                    }
                    ctx.globalAlpha = 1;
                    ctx.font = '700 9px "JetBrains Mono", Consolas, monospace';
                    ctx.fillStyle = '#9beeff';
                    ctx.textAlign = 'left';
                    ctx.fillText(`EVM ~${(sigma * 68).toFixed(1)}%`, 4, H - 4);
                } else {
                    ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
                    ctx.fillStyle = 'rgba(130, 165, 200, 0.65)';
                    ctx.textAlign = 'center';
                    ctx.fillText('NO LOCK', cx, cy + 3);
                    ctx.textAlign = 'left';
                }
            }
        }

        // 2. Classic FM-DX NextGen SNR & FEC Stability History (green area fill + RS/MSC error ticks)
        const tCan = el('ng-dab-cir-canvas');
        if (tCan) {
            const ctx = tCan.getContext('2d');
            const m = syncCanvasDpr(tCan, ctx);
            if (m) {
                const { W, H } = m;
                const padL = 26;
                const padR = 8;
                const padT = 10;
                const padB = 18;
                const pw = Math.max(20, W - padL - padR);
                const ph = Math.max(20, H - padT - padB);
                ctx.clearRect(0, 0, W, H);
                ctx.fillStyle = '#030710';
                ctx.fillRect(0, 0, W, H);

                ctx.strokeStyle = 'rgba(0, 240, 255, 0.1)';
                ctx.lineWidth = 1;
                ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
                ctx.fillStyle = '#6285ab';
                ctx.textAlign = 'right';
                [0, 10, 20, 30].forEach((val) => {
                    const y = Math.round(padT + (1 - val / 30) * ph) + 0.5;
                    ctx.beginPath();
                    ctx.moveTo(padL, y);
                    ctx.lineTo(padL + pw, y);
                    ctx.stroke();
                    ctx.fillText(String(val), padL - 4, y + 3);
                });

                const hist = (Array.isArray(st.telemetryHistory) && st.telemetryHistory.length > 0)
                    ? st.telemetryHistory
                    : (st.online ? [{ snr: snrVal, rsErr: 0, mscErr: 0 }] : []);

                if (hist.length >= 2) {
                    const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
                    grad.addColorStop(0, 'rgba(40, 247, 141, 0.52)');
                    grad.addColorStop(1, 'rgba(40, 247, 141, 0.04)');

                    ctx.beginPath();
                    hist.forEach((pt, idx) => {
                        const x = padL + (idx / (hist.length - 1)) * pw;
                        const y = padT + (1 - Math.max(0, Math.min(30, Number(pt.snr || 0))) / 30) * ph;
                        if (idx === 0) ctx.moveTo(x, y);
                        else ctx.lineTo(x, y);
                    });
                    ctx.lineTo(padL + pw, padT + ph);
                    ctx.lineTo(padL, padT + ph);
                    ctx.closePath();
                    ctx.fillStyle = grad;
                    ctx.fill();

                    ctx.beginPath();
                    hist.forEach((pt, idx) => {
                        const x = padL + (idx / (hist.length - 1)) * pw;
                        const y = padT + (1 - Math.max(0, Math.min(30, Number(pt.snr || 0))) / 30) * ph;
                        if (idx === 0) ctx.moveTo(x, y);
                        else ctx.lineTo(x, y);
                    });
                    ctx.strokeStyle = '#28f78d';
                    ctx.lineWidth = 1.6;
                    ctx.stroke();

                    for (let idx = 1; idx < hist.length; idx++) {
                        const errDelta = (hist[idx].rsErr - hist[idx - 1].rsErr) + (hist[idx].mscErr - hist[idx - 1].mscErr);
                        if (errDelta > 0) {
                            const ex = padL + (idx / (hist.length - 1)) * pw;
                            ctx.fillStyle = '#ff6b88';
                            ctx.fillRect(ex - 1, padT + ph - 5, 2, 5);
                        }
                    }

                    const lastPt = hist[hist.length - 1];
                    ctx.fillStyle = '#9beeff';
                    ctx.font = '700 9px "JetBrains Mono", Consolas, monospace';
                    ctx.textAlign = 'right';
                    ctx.fillText(`${Number(lastPt.snr || 0).toFixed(1)} dB`, padL + pw, padT + 9);
                } else {
                    ctx.font = '700 9.5px "JetBrains Mono", Consolas, monospace';
                    ctx.fillStyle = 'rgba(130, 165, 200, 0.7)';
                    ctx.textAlign = 'center';
                    ctx.fillText(st.online ? `SNR ${snrVal.toFixed(1)} dB` : 'IDLE', padL + pw / 2, padT + ph / 2);
                }

                ctx.fillStyle = '#6e93b8';
                ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
                ctx.textAlign = 'left';
                ctx.fillText('-45s', padL, H - 4);
                ctx.textAlign = 'right';
                ctx.fillText('NOW (dB)', padL + pw, H - 4);
                ctx.textAlign = 'left';
            }
        }
    }

    // =========================================================================
    // INIT & EVENT BINDINGS
    // =========================================================================
    async function refreshStatus() {
        try {
            const res = await fetch('/api/dab/status', { cache: 'no-store' });
            const d = await res.json();
            if (res.ok && d && d.ok) renderStatus(d);
        } catch (e) {}
    }

    async function loadChannels() {
        try {
            const res = await fetch('/api/dab/channels', { cache: 'no-store' });
            const d = await res.json();
            if (res.ok && d && d.ok && Array.isArray(d.channels) && d.channels.length > 0) {
                channels = d.channels;
            }
        } catch (e) {}
        populateBlockSelect();
        renderBlockMatrix(lastStatus ? lastStatus.channel : '11B', lastStatus ? lastStatus.discoveredMuxes : []);
    }

    function bindEvents() {
        el('ng-dab-play-btn')?.addEventListener('click', () => {
            if (dabPlaying) stopDabAudio(false);
            else startDabAudio();
        });

        const dabAudioEl = el('ng-dab-audio');
        if (dabAudioEl) {
            dabAudioEl.addEventListener('error', () => {
                if (!dabPlaying || !dabAudioEl.getAttribute('src')) return;
                stopDabAudio(true);
                toast('DAB+ audio stream interrupted (no locked audio service).', 'warn');
            });
            dabAudioEl.addEventListener('ended', () => {
                if (!dabPlaying) return;
                stopDabAudio(true);
            });
        }

        el('ng-dab-vol-slider')?.addEventListener('input', () => {
            const v = getDabVolume();
            setText('ng-dab-vol-val', `${Math.round(v * 100)}%`);
            if (el('ng-dab-audio')) el('ng-dab-audio').volume = v;
        });

        el('ng-dab-block-select')?.addEventListener('change', () => {
            tuneBlock(el('ng-dab-block-select').value);
        });

        const stepBlock = (delta) => {
            const sel = el('ng-dab-block-select');
            if (!sel || channels.length === 0) return;
            const cur = channels.findIndex((c) => c.block === sel.value);
            const next = ((cur < 0 ? 0 : cur) + delta + channels.length) % channels.length;
            tuneBlock(channels[next].block);
        };
        el('ng-dab-prev')?.addEventListener('click', () => stepBlock(-1));
        el('ng-dab-next')?.addEventListener('click', () => stepBlock(1));

        el('ng-dab-scan-btn')?.addEventListener('click', toggleBandScan);
        el('ng-dab-biast-btn')?.addEventListener('click', () => {
            const cur = Boolean(lastStatus && lastStatus.config && lastStatus.config.biasT);
            updateAdminDabConfig({ biasT: !cur });
        });
        el('ng-dab-matrix-toggle')?.addEventListener('click', () => {
            const w = el('ng-dab-matrix-wrap');
            if (w) w.hidden = !w.hidden;
        });

        // Hardware Drawer (Strictly Admin only — completely inactive for guests)
        el('ng-dab-hw-drawer-btn')?.addEventListener('click', (e) => {
            if (!isAdmin) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            const dr = el('ng-dab-hw-drawer');
            if (!dr) return;
            const isClosed = dr.hidden || dr.style.display === 'none';
            if (isClosed) {
                dr.hidden = false;
                dr.style.removeProperty('display');
                refreshAdminDevices();
            } else {
                dr.hidden = true;
                dr.style.setProperty('display', 'none', 'important');
            }
        });
        el('ng-dab-hw-close')?.addEventListener('click', () => {
            const dr = el('ng-dab-hw-drawer');
            if (dr) {
                dr.hidden = true;
                dr.style.setProperty('display', 'none', 'important');
            }
        });
        el('ng-dab-engine-start')?.addEventListener('click', () => runAdminEngineAction('start'));
        el('ng-dab-engine-stop')?.addEventListener('click', () => runAdminEngineAction('stop'));
        el('ng-dab-engine-restart')?.addEventListener('click', () => runAdminEngineAction('restart'));
        el('ng-dab-refresh-usb')?.addEventListener('click', () => {
            if (!isAdmin) { toast(i18n().t('dab_admin_required'), 'warn'); return; }
            refreshAdminDevices();
            refreshStatus();
        });
        el('ng-dab-device-select')?.addEventListener('change', () => {
            updateAdminDabConfig({ deviceSerial: el('ng-dab-device-select').value });
        });
        document.querySelectorAll('.ng-dab-agc-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                updateAdminDabConfig({ agcMode: btn.getAttribute('data-agc') });
            });
        });
        const applyGain = (val) => {
            const sliderEl = el('ng-dab-gain-slider');
            const maxG = sliderEl ? Math.max(15, Math.min(28, parseInt(sliderEl.max, 10) || 15)) : 15;
            const g = Math.max(0, Math.min(maxG, parseInt(val, 10) || 0));
            if (sliderEl) sliderEl.value = String(g);
            setText('ng-dab-gain-idx-lbl', `Idx ${g}`);
            updateAdminDabConfig({ agcMode: 'manual', gainIndex: g });
        };
        el('ng-dab-gain-slider')?.addEventListener('change', () => applyGain(el('ng-dab-gain-slider').value));
        el('ng-dab-gain-minus')?.addEventListener('click', () => applyGain((parseInt(el('ng-dab-gain-slider').value, 10) || 0) - 1));
        el('ng-dab-gain-plus')?.addEventListener('click', () => applyGain((parseInt(el('ng-dab-gain-slider').value, 10) || 0) + 1));
        el('ng-dab-logs-toggle')?.addEventListener('click', () => {
            const lb = el('ng-dab-log-box');
            if (lb) lb.hidden = !lb.hidden;
        });

        // Stations vs Saved Muxes tabs
        el('ng-dab-tab-stations')?.addEventListener('click', () => {
            el('ng-dab-tab-stations').classList.add('active');
            el('ng-dab-tab-muxes')?.classList.remove('active');
            if (el('ng-dab-panel-stations')) el('ng-dab-panel-stations').hidden = false;
            if (el('ng-dab-panel-muxes')) el('ng-dab-panel-muxes').hidden = true;
        });
        el('ng-dab-tab-muxes')?.addEventListener('click', () => {
            el('ng-dab-tab-muxes').classList.add('active');
            el('ng-dab-tab-stations')?.classList.remove('active');
            if (el('ng-dab-panel-muxes')) el('ng-dab-panel-muxes').hidden = false;
            if (el('ng-dab-panel-stations')) el('ng-dab-panel-stations').hidden = true;
        });
        el('ng-dab-clear-cache')?.addEventListener('click', async () => {
            if (!isAdmin) { toast(i18n().t('dab_admin_required'), 'warn'); return; }
            const r = await postJson('/api/admin/dab/clear-cache', {});
            if (!r.ok) toast(r.data.error || `HTTP ${r.status}`, 'error');
            else { toast('DAB+ multiplex cache cleared.', 'info'); refreshStatus(); }
        });

        // Hover & Click Band III spectrum to inspect / tune nearest block
        const specC = el('ng-dab-spec-canvas');
        if (specC) {
            const blockAtEvent = (e) => {
                const rect = specC.getBoundingClientRect();
                const padL = 36;
                const plotW = Math.max(40, rect.width - padL - 10);
                const mx = e.clientX - rect.left;
                if (mx < padL || mx > padL + plotW) return null;
                const mhz = 174.0 + ((mx - padL) / plotW) * (240.0 - 174.0);
                const euBlocks = (channels.length ? channels : BAND_III_DEFAULT)
                    .filter((c) => !c.block.startsWith('16') && !c.block.startsWith('17'));
                let nearest = euBlocks[0];
                let minD = Infinity;
                for (const b of euBlocks) {
                    const d = Math.abs(b.freqKHz / 1000 - mhz);
                    if (d < minD) { minD = d; nearest = b; }
                }
                return nearest;
            };
            specC.addEventListener('mousemove', (e) => {
                const rect = specC.getBoundingClientRect();
                dabHoverPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
                const hit = blockAtEvent(e);
                dabHoverBlock = hit ? hit.block : '';
            });
            specC.addEventListener('mouseleave', () => {
                dabHoverBlock = '';
                dabHoverPos = null;
            });
            specC.addEventListener('click', (e) => {
                const nearest = blockAtEvent(e);
                if (nearest) tuneBlock(nearest.block);
            });
        }
    }

    function ensureFallbackPoll() {
        if (dabPollTimer) return;
        dabPollTimer = setInterval(() => {
            const sec = el('view-dab');
            const isVisible = Boolean(sec && sec.classList.contains('active'));
            if (!isVisible) return;
            refreshStatus();
        }, 1000);
    }

    function onShow() {
        refreshStatus();
        if (isAdmin) refreshAdminDevices();
        ensureFallbackPoll();
    }

    function init() {
        bindEvents();
        loadChannels();
        refreshStatus();
        ensureFallbackPoll();
        setAdminState(false);
    }

    function setAdminState(flag) {
        isAdmin = Boolean(flag);
        const dr = el('ng-dab-hw-drawer');
        if (dr && !isAdmin) {
            dr.hidden = true;
            dr.style.setProperty('display', 'none', 'important');
        }
        const hwBtn = el('ng-dab-hw-drawer-btn');
        if (hwBtn) {
            if (isAdmin) {
                hwBtn.style.pointerEvents = 'auto';
                hwBtn.style.cursor = 'pointer';
                hwBtn.title = 'RTL-SDR Hardware & Engine Controls';
            } else {
                hwBtn.style.pointerEvents = 'none';
                hwBtn.style.cursor = 'default';
                hwBtn.title = 'RTL-SDR Signal & Gain';
            }
        }
        if (isAdmin) refreshAdminDevices();
    }

    function drawFrame(time) {
        drawDabSnrBar();
        drawDabVu();
        drawBandIIISpectrum(time);
        drawOfdmConstellationAndTrace(time);
    }

    window.NextGenDab = {
        init,
        onShow,
        renderStatus,
        setAdminState,
        isPlaying: () => dabPlaying,
        stopAudio: stopDabAudio,
        drawFrame
    };
})();
