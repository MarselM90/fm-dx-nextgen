(function () {
    'use strict';

    /**
     * FM-DX NextGen (beta1 / Step 5c) — Full 5-Tab Admin Console & Connected Clients Popover.
     * Tabs:
     *   01 Dashboard & Live Console
     *   02 Tuner FM & Antennas
     *   03 Audio & DAB+
     *   04 Station, QTH & Local TX
     *   05 Security, Time Limit & Users / Banlist
     * Strictly DOM-safe API, offline-first, zero external calls.
     */

    const el = (id) => document.getElementById(id);
    const toast = (msg, type = 'info') => {
        if (window.NextGenUI && typeof window.NextGenUI.showToast === 'function') {
            window.NextGenUI.showToast(msg, type, 3000);
        }
    };

    const TAB_TITLES = {
        'adm-pane-dash': '01 // DASHBOARD & LIVE CONSOLE',
        'adm-pane-tuner': '02 // TUNER FM & ANTENNAS',
        'adm-pane-audio': '03 // AUDIO PIPELINE & DAB+',
        'adm-pane-station': '04 // STATION IDENTITY, QTH & LOCAL TX DB',
        'adm-pane-security': '05 // SECURITY, TIME LIMIT & USERS / BANLIST'
    };

    let isAdmin = false;
    let isOpen = false;
    let activeTab = 'adm-pane-dash';
    let consoleTimer = null;
    let onAuthChangedCb = null;
    let onConfigSavedCb = null;
    let cachedAntennas = [];
    let currentSelfIp = '';
    let cachedAlsaMixer = null;
    let mixerPushTimer = null;
    let mixerClipHoldUntil = 0;

    function setText(id, val) {
        const node = el(id);
        if (node) node.textContent = String(val === undefined || val === null ? '' : val);
    }

    function setStatus(msg, isError = false) {
        const node = el('ng-adm-status-msg');
        if (!node) return;
        node.textContent = String(msg || '');
        node.style.color = isError ? '#ff8ea4' : '#9de4f5';
    }

    function formatUptime(sec) {
        const s = Math.max(0, Number(sec) || 0);
        const m = Math.floor(s / 60);
        const r = s % 60;
        if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
        return m > 0 ? `${m}m ${r}s` : `${r}s`;
    }

    async function apiJson(url, method = 'GET', bodyObj = null) {
        const opts = { method, cache: 'no-store', headers: {} };
        if (bodyObj !== null) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(bodyObj);
        }
        const res = await fetch(url, opts);
        let data = {};
        try { data = await res.json(); } catch (e) {}
        return { ok: res.ok && data.ok !== false, status: res.status, data };
    }

    // =========================================================================
    // CONNECTED CLIENTS POPOVER (HEADER USERS CHIP — ADMIN ONLY)
    // =========================================================================
    function closePopover() {
        const pop = el('ng-users-popover');
        if (pop) pop.hidden = true;
    }

    async function refreshClientsAndBanlist(renderPop = true, renderTab = true) {
        if (!isAdmin) return;
        const r = await apiJson('/api/admin/clients');
        if (!r.ok) {
            if (renderPop) setText('ng-users-pop-msg', r.data.error || `HTTP ${r.status}`);
            return;
        }
        const clients = Array.isArray(r.data.clients) ? r.data.clients : [];
        const banlist = Array.isArray(r.data.banlist) ? r.data.banlist : [];
        currentSelfIp = r.data.selfIp || '';
        setText('ng-adm-status-self', currentSelfIp ? `Your IP: ${currentSelfIp}` : '');

        if (renderPop) {
            const listEl = el('ng-users-pop-list');
            if (listEl) {
                while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
                if (clients.length === 0) {
                    const p = document.createElement('p');
                    p.className = 'ng-admin-note';
                    p.textContent = 'No active WebSocket clients.';
                    listEl.appendChild(p);
                } else {
                    for (const c of clients) {
                        const row = document.createElement('div');
                        row.className = 'ng-user-row';

                        const info = document.createElement('div');
                        info.className = 'ng-user-row-info';

                        const ipEl = document.createElement('span');
                        ipEl.className = 'ng-user-ip';
                        ipEl.textContent = c.ip + (c.ip === currentSelfIp ? ' (you)' : '');

                        const meta = document.createElement('span');
                        meta.className = 'ng-user-meta';
                        const pill = document.createElement('span');
                        pill.className = 'ng-user-role-pill' + (c.isAdmin ? ' is-admin' : '');
                        pill.textContent = String(c.role || 'guest').toUpperCase();
                        meta.appendChild(pill);
                        meta.appendChild(document.createTextNode(`${formatUptime(c.durationSec)}${c.listeningOpus ? ' · OPUS' : ''}`));

                        info.appendChild(ipEl);
                        info.appendChild(meta);

                        const banBtn = document.createElement('button');
                        banBtn.type = 'button';
                        banBtn.className = 'ng-user-ban-btn';
                        banBtn.textContent = 'Ban';
                        banBtn.disabled = Boolean(c.isLoopback || c.ip === currentSelfIp);
                        banBtn.title = banBtn.disabled ? 'Loopback / own Admin IP cannot be banned' : `Ban ${c.ip}`;
                        banBtn.addEventListener('click', () => banIp(c.ip, 'Banned from header popover'));

                        row.appendChild(info);
                        row.appendChild(banBtn);
                        listEl.appendChild(row);
                    }
                }
            }
            setText('ng-users-pop-msg', `${clients.length} active · ${banlist.length} banned`);
        }

        if (renderTab) {
            const cBody = el('ng-adm-clients-tbody');
            if (cBody) {
                while (cBody.firstChild) cBody.removeChild(cBody.firstChild);
                if (clients.length === 0) {
                    const tr = document.createElement('tr');
                    const td = document.createElement('td');
                    td.colSpan = 5;
                    td.textContent = 'No connected WebSocket clients.';
                    tr.appendChild(td);
                    cBody.appendChild(tr);
                } else {
                    for (const c of clients) {
                        const tr = document.createElement('tr');
                        const cols = [
                            c.ip + (c.ip === currentSelfIp ? ' (you)' : ''),
                            String(c.role || 'guest').toUpperCase(),
                            c.listeningOpus ? 'OPUS WS' : 'IDLE',
                            formatUptime(c.durationSec)
                        ];
                        for (const val of cols) {
                            const td = document.createElement('td');
                            td.textContent = val;
                            tr.appendChild(td);
                        }
                        const tdAct = document.createElement('td');
                        const b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'ng-user-ban-btn';
                        b.textContent = 'Ban';
                        b.disabled = Boolean(c.isLoopback || c.ip === currentSelfIp);
                        b.addEventListener('click', () => banIp(c.ip, 'Banned from Admin Console'));
                        tdAct.appendChild(b);
                        tr.appendChild(tdAct);
                        cBody.appendChild(tr);
                    }
                }
            }

            const bBody = el('ng-adm-banlist-tbody');
            if (bBody) {
                while (bBody.firstChild) bBody.removeChild(bBody.firstChild);
                if (banlist.length === 0) {
                    const tr = document.createElement('tr');
                    const td = document.createElement('td');
                    td.colSpan = 4;
                    td.textContent = 'Banlist is empty.';
                    tr.appendChild(td);
                    bBody.appendChild(tr);
                } else {
                    for (const row of banlist) {
                        const ip = Array.isArray(row) ? row[0] : (row && row.ip ? row.ip : String(row));
                        const reason = (row && row.reason) ? row.reason : '-';
                        const dt = (row && row.bannedAt) ? String(row.bannedAt).slice(0, 19).replace('T', ' ') : '-';
                        const tr = document.createElement('tr');
                        for (const val of [ip, reason, dt]) {
                            const td = document.createElement('td');
                            td.textContent = val;
                            tr.appendChild(td);
                        }
                        const tdAct = document.createElement('td');
                        const uBtn = document.createElement('button');
                        uBtn.type = 'button';
                        uBtn.className = 'ng-admin-btn';
                        uBtn.textContent = 'Unban';
                        uBtn.addEventListener('click', () => unbanIp(ip));
                        tdAct.appendChild(uBtn);
                        tr.appendChild(tdAct);
                        bBody.appendChild(tr);
                    }
                }
            }
        }
    }

    async function banIp(ip, reason) {
        const r = await apiJson('/api/admin/ban', 'POST', { ip, reason });
        if (!r.ok) {
            toast(r.data.error || `HTTP ${r.status}`, 'error');
            setStatus(r.data.error || 'Ban failed', true);
            return;
        }
        toast(`Banned ${r.data.ip} (disconnected ${r.data.kicked || 0} WS).`, 'warn');
        setStatus(`Banned ${r.data.ip}.`);
        if (el('ng-adm-ban-ip')) el('ng-adm-ban-ip').value = '';
        await refreshClientsAndBanlist(true, true);
    }

    async function unbanIp(ip) {
        const r = await apiJson('/api/admin/unban', 'POST', { ip });
        if (!r.ok) {
            toast(r.data.error || `HTTP ${r.status}`, 'error');
            setStatus(r.data.error || 'Unban failed', true);
            return;
        }
        toast(`Unbanned ${r.data.ip}.`, 'info');
        setStatus(`Unbanned ${r.data.ip}.`);
        await refreshClientsAndBanlist(true, true);
    }

    // =========================================================================
    // DATA LOADING ACROSS ALL 5 TABS
    // =========================================================================
    async function refreshLiveConsole() {
        if (!isAdmin || !isOpen) return;
        const r = await apiJson('/api/admin/console');
        if (!r.ok) return;
        const pre = el('ng-adm-console-pre');
        if (pre) {
            const lines = Array.isArray(r.data.lines) ? r.data.lines : [];
            pre.textContent = lines.length > 0 ? lines.join('\n') : '(console buffer empty)';
            pre.scrollTop = pre.scrollHeight;
        }
    }

    async function refreshDashboardSummary() {
        const [rHealth, rState] = await Promise.all([
            apiJson('/api/health'),
            apiJson('/api/state')
        ]);
        if (rHealth.ok) {
            setText('ng-adm-version', `v${rHealth.data.version || 'beta1'}`);
            setText('ng-adm-st-sys', `Port ${rHealth.data.port} | ${rHealth.data.lanOnly ? 'LAN-ONLY' : 'ALL IF'}`);
        }
        if (rState.ok) {
            const d = rState.data;
            const t = d.tuner || {};
            const a = d.audio || {};
            const dab = d.dab || {};
            setText('ng-adm-st-tuner', `${(t.mode || '-').toUpperCase()} · ${(t.status || '-').toUpperCase()}`);
            setText('ng-adm-st-audio', `${(a.state || '-').toUpperCase()} (PCM:${a.captureRunning ? 'ON' : 'OFF'} Opus:${a.opusListeners || 0} MP3:${a.mp3Listeners || 0})`);
            setText('ng-adm-st-dab', `${(dab.engineState || 'stopped').toUpperCase()} (${dab.devicesCount || 0} USB)`);
            setText('ng-adm-st-tx', `${d.txDbCount || 0} transmitters`);
            setText('ng-adm-st-net', `${d.users || 0} WS client(s)`);
        }
    }

    function renderAntennaRows(antCfg) {
        const tbody = el('ng-adm-ant-tbody');
        if (!tbody) return;
        while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
        const list = (antCfg && Array.isArray(antCfg.list)) ? antCfg.list : [];
        cachedAntennas = [];
        for (let i = 0; i < 4; i++) {
            const item = list[i] || { id: i, enabled: i === 0, name: `ANT ${i + 1}`, azimuth: null, polarization: i % 2 === 0 ? 'H' : 'V' };
            cachedAntennas.push({ ...item });

            const tr = document.createElement('tr');
            const tdSlot = document.createElement('td');
            tdSlot.textContent = `ANT ${i + 1}`;

            const tdEn = document.createElement('td');
            const chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.checked = i === 0 ? true : Boolean(item.enabled);
            chk.disabled = i === 0;
            chk.dataset.antField = 'enabled';
            chk.dataset.antIdx = String(i);
            tdEn.appendChild(chk);

            const tdName = document.createElement('td');
            const inpName = document.createElement('input');
            inpName.type = 'text';
            inpName.className = 'ng-input';
            inpName.style.padding = '4px 6px';
            inpName.value = item.name || `ANT ${i + 1}`;
            inpName.maxLength = 32;
            inpName.dataset.antField = 'name';
            inpName.dataset.antIdx = String(i);
            tdName.appendChild(inpName);

            const tdAz = document.createElement('td');
            const inpAz = document.createElement('input');
            inpAz.type = 'number';
            inpAz.className = 'ng-input';
            inpAz.style.padding = '4px 6px';
            inpAz.style.width = '82px';
            inpAz.min = '0';
            inpAz.max = '360';
            inpAz.placeholder = '-';
            inpAz.value = (item.azimuth !== null && item.azimuth !== undefined) ? String(item.azimuth) : '';
            inpAz.dataset.antField = 'azimuth';
            inpAz.dataset.antIdx = String(i);
            tdAz.appendChild(inpAz);

            const tdPol = document.createElement('td');
            const selPol = document.createElement('select');
            selPol.className = 'ng-input';
            selPol.style.padding = '4px 6px';
            selPol.dataset.antField = 'polarization';
            selPol.dataset.antIdx = String(i);
            for (const p of ['H', 'V']) {
                const o = document.createElement('option');
                o.value = p;
                o.textContent = p;
                selPol.appendChild(o);
            }
            selPol.value = item.polarization === 'V' ? 'V' : 'H';
            tdPol.appendChild(selPol);

            tr.appendChild(tdSlot);
            tr.appendChild(tdEn);
            tr.appendChild(tdName);
            tr.appendChild(tdAz);
            tr.appendChild(tdPol);
            tbody.appendChild(tr);
        }
    }

    function readAntennaRowsFromDom() {
        const list = [];
        for (let i = 0; i < 4; i++) {
            const enEl = document.querySelector(`[data-ant-idx="${i}"][data-ant-field="enabled"]`);
            const nmEl = document.querySelector(`[data-ant-idx="${i}"][data-ant-field="name"]`);
            const azEl = document.querySelector(`[data-ant-idx="${i}"][data-ant-field="azimuth"]`);
            const plEl = document.querySelector(`[data-ant-idx="${i}"][data-ant-field="polarization"]`);
            list.push({
                id: i,
                enabled: i === 0 ? true : Boolean(enEl && enEl.checked),
                name: (nmEl && nmEl.value.trim()) || `ANT ${i + 1}`,
                azimuth: (azEl && azEl.value !== '') ? Number(azEl.value) : null,
                polarization: (plEl && plEl.value === 'V') ? 'V' : 'H'
            });
        }
        return {
            enabled: Boolean(el('ng-adm-ant-enabled') && el('ng-adm-ant-enabled').checked),
            list
        };
    }

    async function loadSerialPorts(currentPortVal) {
        const r = await apiJson('/api/admin/devices');
        const sel = el('ng-adm-serial-select');
        if (!sel) return;
        while (sel.firstChild) sel.removeChild(sel.firstChild);
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = '-- Select detected port --';
        sel.appendChild(defOpt);
        const ports = (r.ok && r.data.hardware && Array.isArray(r.data.hardware.serialPorts)) ? r.data.hardware.serialPorts : [];
        for (const p of ports) {
            const opt = document.createElement('option');
            opt.value = p.path || '';
            opt.textContent = p.friendlyName ? `${p.path} (${p.friendlyName})` : p.path;
            sel.appendChild(opt);
        }
        if (currentPortVal && ports.some((p) => p.path === currentPortVal)) {
            sel.value = currentPortVal;
        }
    }

    async function loadAudioDevices() {
        const r = await apiJson('/api/admin/audio/devices');
        if (!r.ok) return;
        const d = r.data;
        setText('ng-adm-audio-env', `Platform: ${d.platform} | ffmpeg: ${d.ffmpeg && d.ffmpeg.found ? d.ffmpeg.source : 'MISSING'} | arecord: ${d.arecord && d.arecord.found ? d.arecord.source : 'none'}`);
        const sel = el('ng-adm-audio-select');
        if (sel) {
            while (sel.firstChild) sel.removeChild(sel.firstChild);
            const emptyOpt = document.createElement('option');
            emptyOpt.value = '';
            emptyOpt.textContent = (d.devices && d.devices.length > 0) ? '-- Select detected audio input --' : '-- No capture devices detected (use manual input below) --';
            sel.appendChild(emptyOpt);
            for (const dev of (d.devices || [])) {
                const opt = document.createElement('option');
                opt.value = dev.id || dev.name || '';
                opt.textContent = dev.label || dev.name || dev.id;
                sel.appendChild(opt);
            }
            if (d.current && d.current.device) {
                const match = (d.devices || []).find((x) => (x.id || x.name) === d.current.device);
                if (match) sel.value = d.current.device;
            }
        }
        if (d.current) {
            if (el('ng-adm-audio-manual')) el('ng-adm-audio-manual').value = d.current.device || '';
            if (el('ng-adm-opus-br')) el('ng-adm-opus-br').value = String(d.current.opusBitrate || 256);
            if (el('ng-adm-mp3-fallback')) el('ng-adm-mp3-fallback').checked = d.current.mp3Fallback !== false;
        }
    }

    function updateLiveVu(vu) {
        if (!vu || !isOpen || activeTab !== 'adm-pane-audio') return;
        const fillL = el('ng-adm-vu-fill-l');
        const fillR = el('ng-adm-vu-fill-r');
        const dbL = el('ng-adm-vu-db-l');
        const dbR = el('ng-adm-vu-db-r');
        const clipEl = el('ng-adm-vu-clip');
        const pctL = Math.max(0, Math.min(100, (Number(vu.vuL) || 0) * 100));
        const pctR = Math.max(0, Math.min(100, (Number(vu.vuR) || 0) * 100));
        if (fillL) fillL.style.width = `${pctL.toFixed(1)}%`;
        if (fillR) fillR.style.width = `${pctR.toFixed(1)}%`;
        const pL = Number.isFinite(Number(vu.peakDbfsL)) ? Number(vu.peakDbfsL) : -60;
        const pR = Number.isFinite(Number(vu.peakDbfsR)) ? Number(vu.peakDbfsR) : -60;
        if (dbL) dbL.textContent = `${pL.toFixed(1)} dBFS`;
        if (dbR) dbR.textContent = `${pR.toFixed(1)} dBFS`;
        const now = Date.now();
        if (vu.clipping || pL >= -0.4 || pR >= -0.4) {
            mixerClipHoldUntil = now + 1200;
        }
        if (clipEl) {
            const isClip = now < mixerClipHoldUntil;
            clipEl.textContent = isClip ? 'CLIP!' : 'OK';
            clipEl.classList.toggle('is-clip', isClip);
        }
    }

    function formatTefVolLabel(vol) {
        const v = Math.max(0, Math.min(100, Math.round(Number(vol) || 0)));
        const db = ((v - 100) * 0.6).toFixed(1);
        return `${v} (${db} dB)`;
    }

    function formatGainDbLabel(db) {
        const n = Number(db) || 0;
        return `${n > 0 ? '+' : ''}${n.toFixed(1)} dB`;
    }

    function syncSelectedAlsaControlUi() {
        const ctrlSel = el('ng-adm-alsa-ctrl');
        const gainWrap = el('ng-adm-alsa-gain-wrap');
        const gainSlider = el('ng-adm-alsa-gain');
        const gainVal = el('ng-adm-alsa-gain-val');
        const capWrap = el('ng-adm-alsa-cap-wrap');
        const capChk = el('ng-adm-alsa-cap');
        if (!cachedAlsaMixer || !Array.isArray(cachedAlsaMixer.controls) || cachedAlsaMixer.controls.length === 0) {
            if (gainWrap) gainWrap.hidden = true;
            return;
        }
        const selectedName = ctrlSel ? ctrlSel.value : cachedAlsaMixer.controls[0].name;
        const c = cachedAlsaMixer.controls.find((x) => x.name === selectedName) || cachedAlsaMixer.controls[0];
        if (!c) {
            if (gainWrap) gainWrap.hidden = true;
            return;
        }
        if (gainWrap) gainWrap.hidden = false;
        if (gainSlider) {
            gainSlider.disabled = !c.hasVolume;
            gainSlider.value = String(c.percent !== undefined ? c.percent : 0);
        }
        if (gainVal) {
            gainVal.textContent = c.hasVolume ? `${c.percent}%${c.db ? ` (${c.db})` : ''}` : (c.captureOn ? 'ON' : 'OFF');
        }
        if (capWrap) capWrap.hidden = !c.hasSwitch;
        if (capChk) capChk.checked = c.captureOn !== false;
    }

    function renderAudioMixerState(d) {
        if (!d) return;
        const tefVol = d.tefVolume !== undefined ? Number(d.tefVolume) : 100;
        const gainDb = d.inputGainDb !== undefined ? Number(d.inputGainDb) : 0;

        if (el('ng-adm-tef-vol')) el('ng-adm-tef-vol').value = String(tefVol);
        setText('ng-adm-tef-vol-val', formatTefVolLabel(tefVol));

        if (el('ng-adm-input-gain')) el('ng-adm-input-gain').value = String(gainDb);
        setText('ng-adm-input-gain-val', formatGainDbLabel(gainDb));

        if (d.vu) updateLiveVu(d.vu);

        const alsa = d.alsa || null;
        cachedAlsaMixer = alsa;
        const noteEl = el('ng-adm-alsa-note');
        const ctrlGrid = el('ng-adm-alsa-controls');
        const srcWrap = el('ng-adm-alsa-src-wrap');
        const srcSel = el('ng-adm-alsa-src');
        const ctrlWrap = el('ng-adm-alsa-ctrl-wrap');
        const ctrlSel = el('ng-adm-alsa-ctrl');

        if (!alsa || !alsa.supported) {
            if (ctrlGrid) ctrlGrid.hidden = true;
            if (noteEl) {
                noteEl.textContent = (alsa && alsa.reason === 'not-linux')
                    ? 'ALSA Hardware Mixer: Linux only — use TEF6686 Output and Digital Input Trim above.'
                    : (alsa && alsa.reason === 'amixer-missing')
                        ? 'ALSA Hardware Mixer: amixer not found — use TEF6686 Output and Digital Input Trim above.'
                        : 'ALSA Hardware Mixer: select a Linux ALSA capture device first (e.g. hw:Device).';
            }
            return;
        }

        if (!alsa.hasHardwareCapture) {
            if (ctrlGrid) ctrlGrid.hidden = true;
            if (noteEl) {
                noteEl.textContent = alsa.reason === 'amixer-error'
                    ? `ALSA card "${alsa.card}" error: ${alsa.error || 'unavailable'}`
                    : `ALSA card "${alsa.card}": fixed hardware ADC (no ALSA Capture Gain control). Use TEF6686 Output & Digital Input Trim above.`;
            }
            return;
        }

        if (noteEl) noteEl.textContent = `ALSA Hardware Capture Mixer active on card "${alsa.card}" (saved settings auto-apply on startup).`;
        if (ctrlGrid) ctrlGrid.hidden = false;

        if (srcWrap && srcSel) {
            if (Array.isArray(alsa.sources) && alsa.sources.length > 0) {
                const s0 = alsa.sources[0];
                srcWrap.hidden = false;
                srcSel.dataset.ctrlName = s0.name;
                while (srcSel.firstChild) srcSel.removeChild(srcSel.firstChild);
                for (const item of s0.items) {
                    const opt = document.createElement('option');
                    opt.value = item;
                    opt.textContent = item;
                    srcSel.appendChild(opt);
                }
                srcSel.value = s0.activeItem || s0.items[0];
            } else {
                srcWrap.hidden = true;
            }
        }

        if (ctrlWrap && ctrlSel) {
            if (Array.isArray(alsa.controls) && alsa.controls.length > 0) {
                ctrlWrap.hidden = false;
                const prev = ctrlSel.value || (d.savedAlsa && d.savedAlsa.alsaControl) || '';
                while (ctrlSel.firstChild) ctrlSel.removeChild(ctrlSel.firstChild);
                for (const c of alsa.controls) {
                    const opt = document.createElement('option');
                    opt.value = c.name;
                    opt.textContent = `${c.name} (${c.hasVolume ? `${c.percent}%` : (c.captureOn ? 'ON' : 'OFF')})`;
                    ctrlSel.appendChild(opt);
                }
                if (prev && alsa.controls.some((x) => x.name === prev)) {
                    ctrlSel.value = prev;
                }
            } else {
                ctrlWrap.hidden = true;
            }
        }

        syncSelectedAlsaControlUi();
    }

    async function loadAudioMixer() {
        const r = await apiJson('/api/admin/audio/mixer');
        if (r.ok) renderAudioMixerState(r.data);
    }

    async function pushAudioMixerUpdate(payload, persist = true) {
        const r = await apiJson('/api/admin/audio/mixer', 'POST', { ...payload, save: persist });
        if (!r.ok) {
            setStatus(r.data.error || 'Mixer update failed', true);
            toast(r.data.error || 'Mixer update failed', 'error');
            return;
        }
        renderAudioMixerState(r.data);
        if (persist) {
            setStatus('Audio input level saved & applied live.');
        }
    }

    function scheduleLiveMixerPreview(payload) {
        if (mixerPushTimer) clearTimeout(mixerPushTimer);
        mixerPushTimer = setTimeout(() => {
            mixerPushTimer = null;
            pushAudioMixerUpdate(payload, false);
        }, 70);
    }

    async function loadDabDevices() {
        const r = await apiJson('/api/admin/dab/devices');
        if (!r.ok) return;
        const d = r.data;
        setText('ng-adm-dab-env', `Binary: ${d.binary && d.binary.found ? d.binary.source : 'MISSING'} | rtl_biast: ${d.rtlBiast && d.rtlBiast.found ? d.rtlBiast.source : 'missing'} | RTL-SDR USB: ${(d.devices || []).length}`);
        const sel = el('ng-adm-dab-dev');
        if (sel) {
            while (sel.firstChild) sel.removeChild(sel.firstChild);
            const autoOpt = document.createElement('option');
            autoOpt.value = '';
            autoOpt.textContent = 'Auto RTL-SDR (first available)';
            sel.appendChild(autoOpt);
            for (const dev of (d.devices || [])) {
                const opt = document.createElement('option');
                opt.value = dev.abracaId || dev.serial || '';
                opt.textContent = dev.label || dev.abracaId || `RTL-SDR #${dev.index}`;
                sel.appendChild(opt);
            }
            if (d.current && d.current.deviceSerial) sel.value = d.current.deviceSerial;
        }
        if (d.current) {
            if (el('ng-adm-dab-enabled')) el('ng-adm-dab-enabled').checked = Boolean(d.current.enabled);
            const src = d.current.source || 'local';
            if (el('ng-adm-dab-source')) el('ng-adm-dab-source').value = src;
            if (el('ng-adm-dab-rhost')) el('ng-adm-dab-rhost').value = d.current.remoteHost || '127.0.0.1';
            if (el('ng-adm-dab-rport')) el('ng-adm-dab-rport').value = String(d.current.remotePort || 18088);
            if (el('ng-adm-dab-rlabel')) el('ng-adm-dab-rlabel').value = d.current.remoteLabel || 'Auto RTL-SDR (Generic RTL2832U)';
            if (el('ng-adm-dab-biast')) el('ng-adm-dab-biast').checked = Boolean(d.current.biasT);
            if (el('ng-adm-dab-agc')) el('ng-adm-dab-agc').value = d.current.agcMode || 'software';
            if (el('ng-adm-dab-gain')) el('ng-adm-dab-gain').value = String(d.current.gainIndex !== undefined ? d.current.gainIndex : 8);
            if (el('ng-adm-dab-bin')) el('ng-adm-dab-bin').value = d.current.binaryPath || '';
            updateDabSourceVisibility();
        }
    }

    function updateDabSourceVisibility() {
        const isRemote = el('ng-adm-dab-source')?.value === 'remote';
        const rFields = el('ng-adm-dab-remote-fields');
        if (rFields) rFields.style.display = isRemote ? 'grid' : 'none';
        const localWraps = ['ng-adm-dab-biast-wrap', 'ng-adm-dab-dev-wrap', 'ng-adm-dab-agc-wrap', 'ng-adm-dab-gain-wrap', 'ng-adm-dab-bin-wrap'];
        localWraps.forEach((id) => {
            const wrap = el(id);
            if (wrap) wrap.style.opacity = isRemote ? '0.35' : '1';
        });
        const scanBtn = el('ng-adm-scan-dab-btn');
        if (scanBtn) scanBtn.style.display = isRemote ? 'none' : '';
    }

    function updateTuneLockBadge(enabled, hasPass) {
        const badge = el('ng-adm-tunelock-badge');
        if (!badge) return;
        badge.classList.remove('is-saved', 'is-active');
        if (enabled && hasPass) {
            badge.textContent = 'ACTIVE (LOCKED)';
            badge.classList.add('is-active');
        } else if (hasPass) {
            badge.textContent = 'SAVED (OFF)';
            badge.classList.add('is-saved');
        } else {
            badge.textContent = 'NOT SET';
        }
    }

    async function loadTxStatus() {
        const r = await apiJson('/api/admin/tx/status');
        if (r.ok && r.data.tx) {
            setText('ng-adm-tx-count', `Stored: ${r.data.tx.count || 0} transmitters`);
        }
    }

    async function loadFullAdminConfig() {
        if (!isAdmin) return;
        setStatus('Loading configuration...');
        const r = await apiJson('/api/admin/config');
        if (!r.ok || !r.data.config) {
            setStatus(r.data.error || 'Failed to load admin config.', true);
            return;
        }
        const c = r.data.config;

        // Tab 02: Tuner & Antennas
        if (el('ng-adm-tuner-mode')) el('ng-adm-tuner-mode').value = c.tuner.mode || 'serial';
        if (el('ng-adm-serial-manual')) el('ng-adm-serial-manual').value = c.tuner.serialPort || '';
        if (el('ng-adm-baud')) el('ng-adm-baud').value = String(c.tuner.baudRate || 115200);
        if (el('ng-adm-xdrd-host')) el('ng-adm-xdrd-host').value = c.tuner.xdrdHost || '127.0.0.1';
        if (el('ng-adm-xdrd-port')) el('ng-adm-xdrd-port').value = String(c.tuner.xdrdPort || 7373);
        if (el('ng-adm-def-freq')) el('ng-adm-def-freq').value = String(c.tuner.defaultFreq || 87.5);
        if (el('ng-adm-low-limit')) el('ng-adm-low-limit').value = String(c.tuner.tuningLowerLimit || 87.5);
        if (el('ng-adm-high-limit')) el('ng-adm-high-limit').value = String(c.tuner.tuningUpperLimit || 108.0);
        if (el('ng-adm-deemp')) el('ng-adm-deemp').value = String(c.tuner.deemphasis || '500');
        if (el('ng-adm-level-offset')) el('ng-adm-level-offset').value = String(c.tuner.levelOffset || '-7.5');
        if (el('ng-adm-tuning-limit')) el('ng-adm-tuning-limit').checked = Boolean(c.tuner.tuningLimit);
        if (el('ng-adm-ant-enabled')) el('ng-adm-ant-enabled').checked = Boolean(c.antennas && c.antennas.enabled);
        renderAntennaRows(c.antennas);

        // Tab 04: Station & QTH
        if (el('ng-adm-st-name')) el('ng-adm-st-name').value = c.station.name || '';
        if (el('ng-adm-st-tz')) el('ng-adm-st-tz').value = c.station.timezone || 'UTC';
        if (el('ng-adm-st-desc')) el('ng-adm-st-desc').value = c.station.description || '';
        if (el('ng-adm-qth-lat')) el('ng-adm-qth-lat').value = c.station.qthLat !== null && c.station.qthLat !== undefined ? String(c.station.qthLat) : '';
        if (el('ng-adm-qth-lon')) el('ng-adm-qth-lon').value = c.station.qthLon !== null && c.station.qthLon !== undefined ? String(c.station.qthLon) : '';
        if (el('ng-adm-pub-qth')) el('ng-adm-pub-qth').value = c.station.publicQth || 'rounded';
        if (el('ng-adm-def-lang')) el('ng-adm-def-lang').value = c.station.defaultLang || 'en';
        if (el('ng-adm-feat-np')) el('ng-adm-feat-np').checked = Boolean(c.features && c.features.localNowPlaying !== false);

        // Tab 05: Security, Time Limit & Tune Password Lock
        if (el('ng-adm-lan-only')) el('ng-adm-lan-only').checked = Boolean(c.server && c.server.lanOnly);
        if (el('ng-adm-http-port')) el('ng-adm-http-port').value = String((c.server && c.server.port) || 8090);
        if (el('ng-adm-pub-tuner')) el('ng-adm-pub-tuner').checked = Boolean(c.security && c.security.publicTuner);
        if (el('ng-adm-lock-admin')) el('ng-adm-lock-admin').checked = Boolean(c.security && c.security.lockToAdmin);
        if (el('ng-adm-tl-enabled')) el('ng-adm-tl-enabled').checked = Boolean(c.security && c.security.timeLimitEnabled);
        if (el('ng-adm-tl-active')) el('ng-adm-tl-active').value = String((c.security && c.security.timeLimitMinutes) || 15);
        if (el('ng-adm-tl-cool')) el('ng-adm-tl-cool').value = String((c.security && c.security.timeLimitCooldownMinutes) || 45);
        if (el('ng-adm-tunelock-enabled')) el('ng-adm-tunelock-enabled').checked = Boolean(c.security && c.security.tuneLockEnabled);
        if (el('ng-adm-tune-pass')) el('ng-adm-tune-pass').value = '';
        if (el('ng-adm-tune-pass-clear')) el('ng-adm-tune-pass-clear').checked = false;
        updateTuneLockBadge(Boolean(c.security && c.security.tuneLockEnabled), Boolean(c.security && c.security.hasTunePass));

        await Promise.all([
            refreshDashboardSummary(),
            refreshLiveConsole(),
            loadSerialPorts(c.tuner.serialPort),
            loadAudioDevices(),
            loadAudioMixer(),
            loadDabDevices(),
            loadTxStatus(),
            refreshClientsAndBanlist(false, true)
        ]);
        setStatus('Configuration loaded.');
    }

    // =========================================================================
    // MODAL OPEN / CLOSE / TAB SWITCHING
    // =========================================================================
    function switchTab(paneId) {
        activeTab = paneId;
        document.querySelectorAll('.ng-admin-tab').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-adm-tab') === paneId);
        });
        document.querySelectorAll('.ng-admin-pane').forEach((p) => {
            p.classList.toggle('active', p.id === paneId);
        });
        setText('ng-adm-topbar-title', TAB_TITLES[paneId] || 'ADMIN CONSOLE');
        if (paneId === 'adm-pane-dash') {
            refreshDashboardSummary();
            refreshLiveConsole();
        } else if (paneId === 'adm-pane-audio') {
            loadAudioMixer();
        } else if (paneId === 'adm-pane-security') {
            refreshClientsAndBanlist(false, true);
        }
    }

    function stopConsoleAutoRefresh() {
        if (consoleTimer) { clearInterval(consoleTimer); consoleTimer = null; }
    }

    function startConsoleAutoRefresh() {
        stopConsoleAutoRefresh();
        consoleTimer = setInterval(() => {
            if (isOpen && isAdmin && activeTab === 'adm-pane-dash' && el('ng-adm-log-auto') && el('ng-adm-log-auto').checked) {
                refreshLiveConsole();
                refreshDashboardSummary();
            }
        }, 3000);
    }

    function openConsole(targetTab = 'adm-pane-dash') {
        if (!isAdmin) return;
        closePopover();
        isOpen = true;
        if (el('ng-admin-modal')) el('ng-admin-modal').hidden = false;
        switchTab(targetTab);
        loadFullAdminConfig();
        startConsoleAutoRefresh();
    }

    function closeConsole() {
        isOpen = false;
        stopConsoleAutoRefresh();
        if (el('ng-admin-modal')) el('ng-admin-modal').hidden = true;
    }

    // =========================================================================
    // EVENT BINDINGS
    // =========================================================================
    function bindEvents() {
        // Header Users Popover (Admin only)
        el('ng-hdr-users')?.addEventListener('click', () => {
            if (!isAdmin) return;
            const pop = el('ng-users-popover');
            if (!pop) return;
            pop.hidden = !pop.hidden;
            if (!pop.hidden) refreshClientsAndBanlist(true, false);
        });
        el('ng-users-pop-close')?.addEventListener('click', closePopover);
        el('ng-users-pop-refresh')?.addEventListener('click', () => refreshClientsAndBanlist(true, false));
        el('ng-users-pop-adminlink')?.addEventListener('click', () => openConsole('adm-pane-security'));

        document.addEventListener('click', (e) => {
            const pop = el('ng-users-popover');
            const wrap = el('ng-hdr-users-wrap');
            if (pop && !pop.hidden && wrap && !wrap.contains(e.target)) {
                pop.hidden = true;
            }
        });

        // Sidebar tabs & close
        document.querySelectorAll('.ng-admin-tab').forEach((btn) => {
            btn.addEventListener('click', () => switchTab(btn.getAttribute('data-adm-tab')));
        });
        el('ng-adm-close-btn')?.addEventListener('click', closeConsole);
        el('ng-adm-top-close')?.addEventListener('click', closeConsole);

        el('ng-adm-logout-btn')?.addEventListener('click', async () => {
            const r = await apiJson('/api/auth/logout', 'POST', {});
            if (r.ok) {
                closeConsole();
                closePopover();
                toast('Signed out.', 'info');
                if (typeof onAuthChangedCb === 'function') onAuthChangedCb();
            }
        });

        // Tab 01 actions
        el('ng-adm-reconnect-btn')?.addEventListener('click', async () => {
            setStatus('Reconnecting tuner & audio...');
            const r = await apiJson('/api/admin/tuner/reconnect', 'POST', {});
            setStatus(r.ok ? 'Tuner & audio reconnect triggered.' : (r.data.error || 'Reconnect failed'), !r.ok);
            toast(r.ok ? 'Reconnect triggered.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
            refreshDashboardSummary();
        });
        el('ng-adm-refresh-all-btn')?.addEventListener('click', loadFullAdminConfig);
        el('ng-adm-log-refresh')?.addEventListener('click', refreshLiveConsole);
        el('ng-adm-log-clear')?.addEventListener('click', async () => {
            const r = await apiJson('/api/admin/console/clear', 'POST', {});
            if (r.ok) {
                setStatus('Console buffer cleared.');
                refreshLiveConsole();
            }
        });

        // Tab 02: Tuner & Antennas
        el('ng-adm-scan-serial-btn')?.addEventListener('click', async () => {
            setStatus('Scanning serial ports...');
            await loadSerialPorts(el('ng-adm-serial-manual')?.value || '');
            setStatus('Serial port scan complete.');
        });
        el('ng-adm-serial-select')?.addEventListener('change', () => {
            if (el('ng-adm-serial-select').value && el('ng-adm-serial-manual')) {
                el('ng-adm-serial-manual').value = el('ng-adm-serial-select').value;
            }
        });
        el('ng-adm-save-tuner-btn')?.addEventListener('click', async () => {
            setStatus('Saving tuner & antenna config...');
            const payload = {
                tuner: {
                    mode: el('ng-adm-tuner-mode').value,
                    serialPort: el('ng-adm-serial-manual').value.trim() || el('ng-adm-serial-select').value,
                    baudRate: Number(el('ng-adm-baud').value),
                    xdrdHost: el('ng-adm-xdrd-host').value.trim(),
                    xdrdPort: Number(el('ng-adm-xdrd-port').value),
                    defaultFreq: Number(el('ng-adm-def-freq').value),
                    tuningLimit: Boolean(el('ng-adm-tuning-limit').checked),
                    tuningLowerLimit: Number(el('ng-adm-low-limit').value),
                    tuningUpperLimit: Number(el('ng-adm-high-limit').value),
                    deemphasis: el('ng-adm-deemp').value,
                    levelOffset: el('ng-adm-level-offset').value
                },
                antennas: readAntennaRowsFromDom()
            };
            const r = await apiJson('/api/admin/config', 'POST', payload);
            if (!r.ok) {
                setStatus(r.data.error || `HTTP ${r.status}`, true);
                toast(r.data.error || 'Save failed', 'error');
                return;
            }
            setStatus('Tuner & antenna settings saved.');
            toast('Tuner & antenna settings saved.', 'info');
            if (typeof onConfigSavedCb === 'function') onConfigSavedCb();
        });

        // Tab 03: Audio & DAB+
        el('ng-adm-scan-audio-btn')?.addEventListener('click', async () => {
            setStatus('Detecting audio capture devices...');
            await loadAudioDevices();
            setStatus('Audio device detection complete.');
        });
        el('ng-adm-audio-select')?.addEventListener('change', () => {
            if (el('ng-adm-audio-select').value && el('ng-adm-audio-manual')) {
                el('ng-adm-audio-manual').value = el('ng-adm-audio-select').value;
            }
        });
        el('ng-adm-save-audio-btn')?.addEventListener('click', async () => {
            setStatus('Saving audio configuration...');
            const device = el('ng-adm-audio-manual').value.trim() || el('ng-adm-audio-select').value;
            const r = await apiJson('/api/admin/audio/config', 'POST', {
                device,
                opusBitrate: Number(el('ng-adm-opus-br').value),
                mp3Fallback: Boolean(el('ng-adm-mp3-fallback').checked)
            });
            setStatus(r.ok ? 'Audio settings saved & pipeline reconfigured.' : (r.data.error || 'Save failed'), !r.ok);
            toast(r.ok ? 'Audio settings saved.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
            refreshDashboardSummary();
            if (r.ok) loadAudioMixer();
        });

        // Live Audio Input Level & Hardware Mixer controls
        el('ng-adm-mixer-refresh-btn')?.addEventListener('click', async () => {
            setStatus('Refreshing audio mixer...');
            await loadAudioMixer();
            setStatus('Audio mixer refreshed.');
        });
        el('ng-adm-tef-vol')?.addEventListener('input', () => {
            const v = Number(el('ng-adm-tef-vol').value);
            setText('ng-adm-tef-vol-val', formatTefVolLabel(v));
            scheduleLiveMixerPreview({ tefVolume: v });
        });
        el('ng-adm-tef-vol')?.addEventListener('change', () => {
            const v = Number(el('ng-adm-tef-vol').value);
            setText('ng-adm-tef-vol-val', formatTefVolLabel(v));
            pushAudioMixerUpdate({ tefVolume: v }, true);
        });
        el('ng-adm-tef-vol-reset')?.addEventListener('click', () => {
            if (el('ng-adm-tef-vol')) el('ng-adm-tef-vol').value = '100';
            setText('ng-adm-tef-vol-val', formatTefVolLabel(100));
            pushAudioMixerUpdate({ tefVolume: 100 }, true);
        });

        el('ng-adm-input-gain')?.addEventListener('input', () => {
            const g = Number(el('ng-adm-input-gain').value);
            setText('ng-adm-input-gain-val', formatGainDbLabel(g));
            scheduleLiveMixerPreview({ inputGainDb: g });
        });
        el('ng-adm-input-gain')?.addEventListener('change', () => {
            const g = Number(el('ng-adm-input-gain').value);
            setText('ng-adm-input-gain-val', formatGainDbLabel(g));
            pushAudioMixerUpdate({ inputGainDb: g }, true);
        });
        el('ng-adm-input-gain-reset')?.addEventListener('click', () => {
            if (el('ng-adm-input-gain')) el('ng-adm-input-gain').value = '0';
            setText('ng-adm-input-gain-val', formatGainDbLabel(0));
            pushAudioMixerUpdate({ inputGainDb: 0 }, true);
        });

        el('ng-adm-alsa-src')?.addEventListener('change', () => {
            const sel = el('ng-adm-alsa-src');
            if (!sel || !sel.dataset.ctrlName) return;
            pushAudioMixerUpdate({ alsaSourceControl: sel.dataset.ctrlName, alsaSourceItem: sel.value }, true);
        });
        el('ng-adm-alsa-ctrl')?.addEventListener('change', () => {
            syncSelectedAlsaControlUi();
        });
        el('ng-adm-alsa-gain')?.addEventListener('input', () => {
            const ctrl = el('ng-adm-alsa-ctrl')?.value;
            const pct = Number(el('ng-adm-alsa-gain').value);
            setText('ng-adm-alsa-gain-val', `${pct}%`);
            if (ctrl) scheduleLiveMixerPreview({ alsaControl: ctrl, alsaPercent: pct });
        });
        el('ng-adm-alsa-gain')?.addEventListener('change', () => {
            const ctrl = el('ng-adm-alsa-ctrl')?.value;
            const pct = Number(el('ng-adm-alsa-gain').value);
            const capOn = el('ng-adm-alsa-cap') ? Boolean(el('ng-adm-alsa-cap').checked) : true;
            if (ctrl) pushAudioMixerUpdate({ alsaControl: ctrl, alsaPercent: pct, alsaCaptureOn: capOn }, true);
        });
        el('ng-adm-alsa-cap')?.addEventListener('change', () => {
            const ctrl = el('ng-adm-alsa-ctrl')?.value;
            const pct = Number(el('ng-adm-alsa-gain')?.value || 0);
            const capOn = Boolean(el('ng-adm-alsa-cap').checked);
            if (ctrl) pushAudioMixerUpdate({ alsaControl: ctrl, alsaPercent: pct, alsaCaptureOn: capOn }, true);
        });

        el('ng-adm-scan-dab-btn')?.addEventListener('click', async () => {
            setStatus('Scanning RTL-SDR USB devices...');
            await loadDabDevices();
            setStatus('RTL-SDR USB scan complete.');
        });
        el('ng-adm-dab-source')?.addEventListener('change', updateDabSourceVisibility);
        el('ng-adm-save-dab-btn')?.addEventListener('click', async () => {
            setStatus('Saving DAB+ configuration...');
            const r = await apiJson('/api/admin/dab/config', 'POST', {
                enabled: Boolean(el('ng-adm-dab-enabled').checked),
                source: el('ng-adm-dab-source')?.value || 'local',
                remoteHost: el('ng-adm-dab-rhost')?.value?.trim() || '127.0.0.1',
                remotePort: Number(el('ng-adm-dab-rport')?.value) || 18088,
                remoteLabel: el('ng-adm-dab-rlabel')?.value?.trim() || 'Remote AbracaDABra',
                biasT: Boolean(el('ng-adm-dab-biast').checked),
                deviceSerial: el('ng-adm-dab-dev').value,
                agcMode: el('ng-adm-dab-agc').value,
                gainIndex: Number(el('ng-adm-dab-gain').value),
                binaryPath: el('ng-adm-dab-bin').value.trim()
            });
            setStatus(r.ok ? 'DAB+ configuration saved.' : (r.data.error || 'Save failed'), !r.ok);
            toast(r.ok ? 'DAB+ configuration saved.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
            refreshDashboardSummary();
        });
        const runDabEng = async (action) => {
            setStatus(`DAB+ engine: ${action}...`);
            const r = await apiJson('/api/admin/dab/engine', 'POST', { action });
            setStatus(r.ok ? `DAB+ engine ${action} OK.` : (r.data.error || 'Failed'), !r.ok);
            toast(r.ok ? `DAB+ ${action} OK.` : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
            refreshDashboardSummary();
        };
        el('ng-adm-dab-start')?.addEventListener('click', () => runDabEng('start'));
        el('ng-adm-dab-stop')?.addEventListener('click', () => runDabEng('stop'));
        el('ng-adm-dab-restart')?.addEventListener('click', () => runDabEng('restart'));
        el('ng-adm-dab-clear-cache')?.addEventListener('click', async () => {
            const r = await apiJson('/api/admin/dab/clear-cache', 'POST', {});
            setStatus(r.ok ? 'DAB+ multiplex cache cleared.' : (r.data.error || 'Failed'), !r.ok);
            toast(r.ok ? 'DAB+ cache cleared.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
        });

        // Tab 04: Station, QTH & Local TX
        el('ng-adm-save-station-btn')?.addEventListener('click', async () => {
            setStatus('Saving station & QTH...');
            const r = await apiJson('/api/admin/config', 'POST', {
                station: {
                    name: el('ng-adm-st-name').value.trim(),
                    timezone: el('ng-adm-st-tz').value.trim(),
                    description: el('ng-adm-st-desc').value.trim(),
                    qthLat: el('ng-adm-qth-lat').value === '' ? null : Number(el('ng-adm-qth-lat').value),
                    qthLon: el('ng-adm-qth-lon').value === '' ? null : Number(el('ng-adm-qth-lon').value),
                    publicQth: el('ng-adm-pub-qth').value,
                    defaultLang: el('ng-adm-def-lang').value
                },
                features: {
                    localNowPlaying: Boolean(el('ng-adm-feat-np').checked)
                }
            });
            setStatus(r.ok ? 'Station & QTH saved.' : (r.data.error || 'Save failed'), !r.ok);
            toast(r.ok ? 'Station & QTH saved.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
            if (r.ok && typeof onConfigSavedCb === 'function') onConfigSavedCb();
        });

        el('ng-adm-tx-file')?.addEventListener('change', (e) => {
            const file = e.target && e.target.files && e.target.files[0];
            if (!file) return;
            if (file.name.toLowerCase().endsWith('.csv') && el('ng-adm-tx-format')) el('ng-adm-tx-format').value = 'csv';
            else if (file.name.toLowerCase().endsWith('.json') && el('ng-adm-tx-format')) el('ng-adm-tx-format').value = 'json';
            const reader = new FileReader();
            reader.onload = () => {
                if (el('ng-adm-tx-data')) el('ng-adm-tx-data').value = String(reader.result || '');
                setStatus(`Loaded local file: ${file.name}`);
            };
            reader.readAsText(file);
        });

        el('ng-adm-tx-import-btn')?.addEventListener('click', async () => {
            const fmt = el('ng-adm-tx-format').value;
            const mode = el('ng-adm-tx-mode').value;
            const raw = (el('ng-adm-tx-data').value || '').trim();
            if (!raw) { toast('Paste or pick a JSON/CSV TX file first.', 'warn'); return; }
            setStatus('Importing local TX database...');
            let r;
            if (fmt === 'csv') {
                const res = await fetch(`/api/admin/tx/import?mode=${encodeURIComponent(mode)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
                    body: raw
                });
                let data = {};
                try { data = await res.json(); } catch (e) {}
                r = { ok: res.ok && data.ok !== false, status: res.status, data };
            } else {
                let parsed;
                try {
                    parsed = JSON.parse(raw);
                } catch (err) {
                    setStatus(`Invalid JSON: ${err.message}`, true);
                    toast(`Invalid JSON: ${err.message}`, 'error');
                    return;
                }
                r = await apiJson('/api/admin/tx/import', 'POST', { format: 'json', mode, data: parsed });
            }
            if (!r.ok) {
                setStatus(r.data.error || `HTTP ${r.status}`, true);
                toast(r.data.error || 'Import failed', 'error');
                return;
            }
            setStatus(`TX import OK: imported=${r.data.imported || 0}, total=${r.data.totalStored || 0}.`);
            toast(`Imported ${r.data.imported || 0} transmitters (total: ${r.data.totalStored || 0}).`, 'info');
            loadTxStatus();
            refreshDashboardSummary();
        });

        el('ng-adm-tx-clear-btn')?.addEventListener('click', async () => {
            const r = await apiJson('/api/admin/tx/clear', 'POST', {});
            setStatus(r.ok ? 'Local TX database cleared.' : (r.data.error || 'Failed'), !r.ok);
            toast(r.ok ? 'Local TX DB cleared.' : (r.data.error || 'Failed'), r.ok ? 'warn' : 'error');
            loadTxStatus();
            refreshDashboardSummary();
        });

        // Tab 05: Security, Time Limit, Passwords & Banlist
        el('ng-adm-save-sec-btn')?.addEventListener('click', async () => {
            setStatus('Saving security policy...');
            const r = await apiJson('/api/admin/config', 'POST', {
                server: {
                    lanOnly: Boolean(el('ng-adm-lan-only').checked),
                    port: Number(el('ng-adm-http-port').value)
                },
                security: {
                    publicTuner: Boolean(el('ng-adm-pub-tuner').checked),
                    lockToAdmin: Boolean(el('ng-adm-lock-admin').checked)
                }
            });
            if (!r.ok) {
                setStatus(r.data.error || `HTTP ${r.status}`, true);
                toast(r.data.error || 'Save failed', 'error');
                return;
            }
            const msg = r.data.portRestartRequired
                ? 'Security saved (new HTTP port takes effect after server restart).'
                : 'Security policy saved.';
            setStatus(msg);
            toast(msg, 'info');
            refreshDashboardSummary();
            if (typeof onConfigSavedCb === 'function') onConfigSavedCb();
        });

        el('ng-adm-save-tl-btn')?.addEventListener('click', async () => {
            setStatus('Saving Visitor Time Limit...');
            const r = await apiJson('/api/admin/timelimit', 'POST', {
                enabled: Boolean(el('ng-adm-tl-enabled').checked),
                activeMinutes: Number(el('ng-adm-tl-active').value),
                cooldownMinutes: Number(el('ng-adm-tl-cool').value)
            });
            setStatus(r.ok ? 'Visitor Time Limit saved & broadcast.' : (r.data.error || 'Failed'), !r.ok);
            toast(r.ok ? 'Time Limit updated.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
        });

        el('ng-adm-save-tunelock-btn')?.addEventListener('click', async () => {
            const passInput = el('ng-adm-tune-pass');
            const clearBox = el('ng-adm-tune-pass-clear');
            const enabledBox = el('ng-adm-tunelock-enabled');
            const payload = {
                enabled: Boolean(enabledBox && enabledBox.checked),
                password: passInput ? passInput.value : '',
                clearPassword: Boolean(clearBox && clearBox.checked)
            };
            setStatus('Saving Tune Password & Lock...');
            const r = await apiJson('/api/admin/tunelock', 'POST', payload);
            if (passInput) passInput.value = '';
            if (clearBox) clearBox.checked = false;
            if (!r.ok) {
                setStatus(r.data.error || `HTTP ${r.status}`, true);
                toast(r.data.error || 'Failed to save Tune Lock', 'error');
                return;
            }
            const active = Boolean(r.data.tuneLockEnabled);
            const hasPass = Boolean(r.data.hasTunePass);
            if (enabledBox) enabledBox.checked = active;
            updateTuneLockBadge(active, hasPass);
            const msg = !hasPass
                ? 'Tune Password removed and lock disabled.'
                : (active ? 'Tune Password saved & Lock ENABLED (padlock active).' : 'Tune Password saved (Lock OFF).');
            setStatus(msg);
            toast(msg, 'info');
            if (typeof onConfigSavedCb === 'function') onConfigSavedCb();
        });

        el('ng-adm-save-pass-btn')?.addEventListener('click', async () => {
            setStatus('Updating Admin password...');
            const r = await apiJson('/api/admin/passwords', 'POST', {
                currentPassword: el('ng-adm-cur-pass').value,
                newAdminPassword: el('ng-adm-new-admin-pass').value
            });
            el('ng-adm-cur-pass').value = '';
            el('ng-adm-new-admin-pass').value = '';
            setStatus(r.ok ? 'Admin password updated & saved (scrypt).' : (r.data.error || 'Failed'), !r.ok);
            toast(r.ok ? 'Admin password updated.' : (r.data.error || 'Failed'), r.ok ? 'info' : 'error');
        });

        el('ng-adm-clients-refresh')?.addEventListener('click', () => refreshClientsAndBanlist(false, true));
        el('ng-adm-ban-btn')?.addEventListener('click', () => {
            const ip = (el('ng-adm-ban-ip')?.value || '').trim();
            const reason = (el('ng-adm-ban-reason')?.value || '').trim();
            if (!ip) { toast('Enter an IP address to ban.', 'warn'); return; }
            banIp(ip, reason || 'Banned by Admin');
        });
    }

    function setAdminState(flag) {
        isAdmin = Boolean(flag);
        const usersChip = el('ng-hdr-users');
        if (usersChip) usersChip.classList.toggle('is-clickable', isAdmin);
        if (!isAdmin) {
            closePopover();
            closeConsole();
        }
    }

    function init({ onAuthChanged, onConfigSaved } = {}) {
        onAuthChangedCb = onAuthChanged || null;
        onConfigSavedCb = onConfigSaved || null;
        bindEvents();
    }

    window.NextGenAdmin = {
        init,
        setAdminState,
        openConsole,
        closeConsole,
        updateLiveVu
    };
})();
