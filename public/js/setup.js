(function () {
    'use strict';

    const DICT = {
        en: {
            pin_title: '1. Unlock Initial Setup',
            pin_sub: 'Enter the 8-character Setup PIN displayed in the server console. This prevents unauthorized setup over the network.',
            pin_label: 'Setup PIN (from terminal)',
            btn_unlock: 'Verify PIN & Detect Hardware',
            sec_title: '2. Administrator Security & Network Port',
            sec_sub: 'Passwords are stored only as scrypt hashes (never plaintext). You can optionally restrict access to your local network.',
            admin_pass: 'Admin Password (min. 8 characters)',
            admin_pass_confirm: 'Confirm Admin Password',
            tune_pass: 'Optional Tune Password (leave empty if not needed)',
            http_port: 'Future HTTP Port (1024 - 65535)',
            http_port_hint: 'Changing the port will automatically rebind the server after saving.',
            lan_only: 'LAN-only mode (optional: allow only localhost and private local network IPs)',
            public_tuner: 'Allow visitors to tune without Tune Password',
            station_title: '3. Station Identity, QTH & Antennas',
            station_name: 'Station Name',
            default_lang: 'Default Interface Language',
            station_desc: 'Description (optional)',
            qth_lat: 'QTH Latitude (optional)',
            qth_lon: 'QTH Longitude (optional)',
            timezone: 'Timezone (IANA)',
            public_qth: 'Public QTH Visibility',
            carto_key: 'CARTO API Key (optional, for maps)',
            ant_switch: 'Enable multi-antenna switch (up to 4 antennas)',
            tuner_title: '4. FM Tuner (TEF6686)',
            mode_serial: 'Direct USB Serial',
            mode_xdrd: 'Network xdrd (TCP)',
            mode_none: 'Configure Later',
            btn_rescan: 'Rescan Hardware',
            serial_port: 'Detected USB Serial Port',
            serial_manual: 'Or Enter Port Manually (e.g. COM3 / /dev/ttyUSB0)',
            baud_rate: 'Baud Rate',
            default_freq: 'Startup Frequency (MHz)',
            xdrd_host: 'xdrd Host / IP',
            xdrd_port: 'xdrd Port',
            xdrd_pass: 'xdrd Password (optional)',
            audio_title: '5. Audio Capture & Native Opus Compression',
            audio_device: 'Detected Audio Input Device',
            audio_manual: 'Or Enter Audio Device Manually',
            opus_bitrate: 'Opus Compression Bitrate (Stereo 48 kHz)',
            mp3_fallback: 'Enable HTTP MP3 fallback stream',
            dab_title: '6. DAB+ Digital Radio (RTL-SDR)',
            dab_enable: 'Enable DAB+ module',
            dab_device: 'RTL-SDR Stick',
            dab_agc: 'AGC Mode',
            btn_finish: 'Save Configuration & Launch FM-DX NextGen',
            none_detected: '-- None detected (enter manually if needed) --',
            auto_select: '-- Auto-select first available --',
            pin_ok: 'PIN verified. Hardware scan completed.',
            pass_short: 'Admin password must be at least 8 characters.',
            pass_mismatch: 'Admin password confirmation does not match.',
            saving: 'Saving configuration...',
            saved_same_port: 'Setup completed! Redirecting to FM-DX NextGen...',
            saved_new_port: 'Setup completed! Rebinding to port {port}... Opening {url}',
            ffmpeg_ok: 'FFmpeg / Opus encoder detected ({source}).',
            ffmpeg_missing: 'FFmpeg not detected yet. Run "npm install" (includes ffmpeg-static) or install ffmpeg in system PATH.',
            dab_ok: 'AbracaDABra CLI engine detected ({source}).',
            dab_missing: 'AbracaDABra CLI not detected yet. Install AbracaDABra or configure its binary path later in Admin -> 03 Audio & DAB+.'
        },
        ro: {
            pin_title: '1. Deblocare Instalare Initiala',
            pin_sub: 'Introdu codul Setup PIN de 8 caractere afisat in consola serverului. Previne configurarea neautorizata din retea.',
            pin_label: 'Setup PIN (din terminal)',
            btn_unlock: 'Verifica PIN si Scaneaza Hardware',
            sec_title: '2. Securitate Administrator si Port Retea',
            sec_sub: 'Parolele sunt salvate exclusiv ca hash scrypt (niciodata in clar). Poti restrictiona optional accesul doar la reteaua locala.',
            admin_pass: 'Parola Admin (minim 8 caractere)',
            admin_pass_confirm: 'Confirma Parola Admin',
            tune_pass: 'Parola Tune optionala (lasa gol daca nu doresti)',
            http_port: 'Port HTTP viitor (1024 - 65535)',
            http_port_hint: 'Daca schimbi portul, serverul se muta automat pe noul port dupa salvare.',
            lan_only: 'Mod doar retea locala (optional: permite doar localhost si IP-uri LAN private)',
            public_tuner: 'Permite vizitatorilor sa acordeze fara Parola Tune',
            station_title: '3. Identitate Statie, QTH si Antene',
            station_name: 'Nume Statie',
            default_lang: 'Limba Implicita Interfata',
            station_desc: 'Descriere (optional)',
            qth_lat: 'Latitudine QTH (optional)',
            qth_lon: 'Longitudine QTH (optional)',
            timezone: 'Fus orar (IANA)',
            public_qth: 'Vizibilitate QTH Public',
            carto_key: 'Cheie API CARTO (optional, pentru harti)',
            ant_switch: 'Activeaza comutator multi-antena (pana la 4 antene)',
            tuner_title: '4. Tuner FM (TEF6686)',
            mode_serial: 'USB Serial Direct',
            mode_xdrd: 'Retea xdrd (TCP)',
            mode_none: 'Configurez Mai Tarziu',
            btn_rescan: 'Rescaneaza Hardware',
            serial_port: 'Port USB Serial Detectat',
            serial_manual: 'Sau introdu manual (ex. COM3 / /dev/ttyUSB0)',
            baud_rate: 'Viteza Baud',
            default_freq: 'Frecventa Pornire (MHz)',
            xdrd_host: 'Host / IP xdrd',
            xdrd_port: 'Port xdrd',
            xdrd_pass: 'Parola xdrd (optional)',
            audio_title: '5. Captura Audio si Compresie Opus Nativa',
            audio_device: 'Placa Audio Detectata',
            audio_manual: 'Sau introdu manual dispozitivul audio',
            opus_bitrate: 'Bitrate Compresie Opus (Stereo 48 kHz)',
            mp3_fallback: 'Activeaza stream fallback HTTP MP3',
            dab_title: '6. Radio Digital DAB+ (RTL-SDR)',
            dab_enable: 'Activeaza modulul DAB+',
            dab_device: 'Stick RTL-SDR',
            dab_agc: 'Mod AGC',
            btn_finish: 'Salveaza Configuratia si Porneste FM-DX NextGen',
            none_detected: '-- Nimic detectat (introdu manual daca e necesar) --',
            auto_select: '-- Selectare automata primul disponibil --',
            pin_ok: 'PIN verificat. Scanarea hardware este gata.',
            pass_short: 'Parola Admin trebuie sa aiba cel putin 8 caractere.',
            pass_mismatch: 'Confirmarea parolei Admin nu corespunde.',
            saving: 'Se salveaza configuratia...',
            saved_same_port: 'Instalare finalizata! Redirectionare spre FM-DX NextGen...',
            saved_new_port: 'Instalare finalizata! Serverul trece pe portul {port}... Deschidere {url}',
            ffmpeg_ok: 'Encoder FFmpeg / Opus detectat ({source}).',
            ffmpeg_missing: 'FFmpeg nu este detectat inca. Ruleaza "npm install" (include ffmpeg-static) sau instaleaza ffmpeg in PATH.',
            dab_ok: 'Motor AbracaDABra CLI detectat ({source}).',
            dab_missing: 'AbracaDABra CLI nu este detectat inca. Instaleaza AbracaDABra sau configureaza calea lui ulterior in Admin -> 03 Audio & DAB+.'
        }
    };

    let lang = 'en';
    let verifiedPin = '';

    function t(key, vars) {
        let s = (DICT[lang] && DICT[lang][key]) || DICT.en[key] || key;
        if (vars) {
            for (const [k, v] of Object.entries(vars)) {
                s = s.replace(`{${k}}`, String(v));
            }
        }
        return s;
    }

    function applyLang(nextLang) {
        lang = nextLang === 'ro' ? 'ro' : 'en';
        document.documentElement.lang = lang;
        document.querySelectorAll('.lang-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.lang === lang);
        });
        document.querySelectorAll('[data-i18n]').forEach((el) => {
            const key = el.getAttribute('data-i18n');
            if (key) el.textContent = t(key);
        });
    }

    function setNotice(el, text, cls) {
        if (!el) return;
        el.textContent = text || '';
        el.className = `notice ${cls || ''}`.trim();
        el.classList.toggle('hidden', !text);
    }

    function clearEl(el) {
        while (el.firstChild) el.removeChild(el.firstChild);
    }

    function addOption(selectEl, value, label) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        selectEl.appendChild(opt);
    }

    function buildAntennaRows() {
        const wrap = document.getElementById('ant-list-wrap');
        clearEl(wrap);
        for (let i = 0; i < 4; i++) {
            const row = document.createElement('div');
            row.className = 'ant-row';

            const lbl = document.createElement('label');
            lbl.className = 'check-row';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = `ant-en-${i}`;
            cb.checked = i === 0;
            if (i === 0) cb.disabled = true;
            const sp = document.createElement('span');
            sp.textContent = `ANT ${i + 1}`;
            lbl.appendChild(cb);
            lbl.appendChild(sp);

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.id = `ant-name-${i}`;
            nameInput.value = `ANT ${i + 1}`;
            nameInput.maxLength = 32;
            nameInput.placeholder = `ANT ${i + 1}`;

            const azInput = document.createElement('input');
            azInput.type = 'number';
            azInput.id = `ant-az-${i}`;
            azInput.min = '0';
            azInput.max = '360';
            azInput.placeholder = 'Azimut';

            const polSel = document.createElement('select');
            polSel.id = `ant-pol-${i}`;
            addOption(polSel, 'H', 'H');
            addOption(polSel, 'V', 'V');

            row.appendChild(lbl);
            row.appendChild(nameInput);
            row.appendChild(azInput);
            row.appendChild(polSel);
            wrap.appendChild(row);
        }
    }

    function populateHardware(hw) {
        const serialSel = document.getElementById('serial-select');
        clearEl(serialSel);
        if (hw.serialPorts && hw.serialPorts.length > 0) {
            addOption(serialSel, '', '-- Select detected port --');
            for (const p of hw.serialPorts) {
                const text = p.friendlyName && p.friendlyName !== p.path
                    ? `${p.path} — ${p.friendlyName}`
                    : p.path;
                addOption(serialSel, p.path, text);
            }
            serialSel.value = hw.serialPorts[0].path;
        } else {
            addOption(serialSel, '', t('none_detected'));
        }

        const audioSel = document.getElementById('audio-select');
        clearEl(audioSel);
        if (hw.audioDevices && hw.audioDevices.length > 0) {
            addOption(audioSel, '', '-- Select detected audio device --');
            for (const d of hw.audioDevices) {
                addOption(audioSel, d.id, d.name);
            }
            audioSel.value = hw.audioDevices[0].id;
        } else {
            addOption(audioSel, '', t('none_detected'));
        }

        const dabSel = document.getElementById('dab-device');
        clearEl(dabSel);
        addOption(dabSel, '', t('auto_select'));
        if (hw.rtlSdrDevices && hw.rtlSdrDevices.length > 0) {
            for (const d of hw.rtlSdrDevices) {
                addOption(dabSel, d.abracaId || d.serial || '', d.label);
            }
        }

        const ffBox = document.getElementById('ffmpeg-info');
        if (hw.ffmpeg && hw.ffmpeg.found) {
            setNotice(ffBox, t('ffmpeg_ok', { source: hw.ffmpeg.source }), 'ok');
        } else {
            setNotice(ffBox, t('ffmpeg_missing'), 'warn');
        }

        const dabBox = document.getElementById('dab-engine-info');
        if (hw.abracadabra && hw.abracadabra.found) {
            setNotice(dabBox, t('dab_ok', { source: hw.abracadabra.source }), 'ok');
        } else {
            setNotice(dabBox, t('dab_missing'), 'warn');
        }
    }

    async function runHardwareDetect(pin) {
        const res = await fetch('/api/setup/detect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ setupPin: pin })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            throw new Error(data.error || `HTTP ${res.status}`);
        }
        return data.hardware;
    }

    function syncTunerModeUi() {
        const mode = (document.querySelector('input[name="tuner-mode"]:checked') || {}).value || 'serial';
        document.getElementById('tuner-serial-box').classList.toggle('hidden', mode !== 'serial');
        document.getElementById('tuner-xdrd-box').classList.toggle('hidden', mode !== 'xdrd');
    }

    async function init() {
        buildAntennaRows();
        try {
            const guessedTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (guessedTz) document.getElementById('timezone').value = guessedTz;
        } catch (e) {}

        document.querySelectorAll('.lang-btn').forEach((btn) => {
            btn.addEventListener('click', () => applyLang(btn.dataset.lang));
        });

        document.querySelectorAll('input[name="tuner-mode"]').forEach((r) => {
            r.addEventListener('change', syncTunerModeUi);
        });

        document.getElementById('ant-switch-enabled').addEventListener('change', (e) => {
            document.getElementById('ant-list-wrap').classList.toggle('hidden', !e.target.checked);
        });

        document.getElementById('dab-enabled').addEventListener('change', (e) => {
            document.getElementById('dab-config-box').classList.toggle('hidden', !e.target.checked);
        });

        try {
            const stRes = await fetch('/api/setup/status', { cache: 'no-store' });
            const st = await stRes.json();
            if (st && st.ok) {
                document.getElementById('http-port').value = String(st.currentPort || 8090);
                document.getElementById('lan-only').checked = Boolean(st.lanOnly);
                document.getElementById('sys-badge').textContent = `${st.platform}/${st.arch} · SETUP`;
            }
        } catch (e) {}

        const pinInput = document.getElementById('setup-pin');
        const pinStatus = document.getElementById('pin-status');
        const unlockBtn = document.getElementById('btn-unlock');

        unlockBtn.addEventListener('click', async () => {
            const pin = pinInput.value.trim();
            unlockBtn.disabled = true;
            setNotice(pinStatus, '...', '');
            try {
                const hw = await runHardwareDetect(pin);
                verifiedPin = pin;
                populateHardware(hw);
                setNotice(pinStatus, t('pin_ok'), 'ok');
                document.getElementById('setup-form').classList.remove('hidden');
            } catch (err) {
                setNotice(pinStatus, err.message, 'err');
            } finally {
                unlockBtn.disabled = false;
            }
        });

        document.getElementById('btn-rescan-hw').addEventListener('click', async () => {
            if (!verifiedPin) return;
            try {
                const hw = await runHardwareDetect(verifiedPin);
                populateHardware(hw);
            } catch (err) {
                setNotice(document.getElementById('global-msg'), err.message, 'err');
            }
        });

        document.getElementById('setup-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const submitStatus = document.getElementById('submit-status');
            const finishBtn = document.getElementById('btn-finish');

            const adminPassword = document.getElementById('admin-pass').value;
            const confirmPassword = document.getElementById('admin-pass-confirm').value;
            if (adminPassword.length < 8) {
                setNotice(submitStatus, t('pass_short'), 'err');
                return;
            }
            if (adminPassword !== confirmPassword) {
                setNotice(submitStatus, t('pass_mismatch'), 'err');
                return;
            }

            const tunerMode = (document.querySelector('input[name="tuner-mode"]:checked') || {}).value || 'serial';
            const serialPort = document.getElementById('serial-manual').value.trim() || document.getElementById('serial-select').value;
            const audioDevice = document.getElementById('audio-manual').value.trim() || document.getElementById('audio-select').value;

            const antList = [];
            for (let i = 0; i < 4; i++) {
                antList.push({
                    id: i,
                    enabled: i === 0 ? true : document.getElementById(`ant-en-${i}`).checked,
                    name: document.getElementById(`ant-name-${i}`).value.trim() || `ANT ${i + 1}`,
                    azimuth: document.getElementById(`ant-az-${i}`).value.trim(),
                    polarization: document.getElementById(`ant-pol-${i}`).value
                });
            }

            const payload = {
                setupPin: verifiedPin,
                adminPassword,
                tunePassword: document.getElementById('tune-pass').value,
                port: parseInt(document.getElementById('http-port').value, 10),
                lanOnly: document.getElementById('lan-only').checked,
                publicTuner: document.getElementById('public-tuner').checked,
                stationName: document.getElementById('station-name').value.trim(),
                stationDesc: document.getElementById('station-desc').value.trim(),
                defaultLang: document.getElementById('default-lang').value,
                qthLat: document.getElementById('qth-lat').value.trim(),
                qthLon: document.getElementById('qth-lon').value.trim(),
                publicQth: document.getElementById('public-qth').value,
                timezone: document.getElementById('timezone').value.trim(),
                cartoApiKey: document.getElementById('carto-key').value.trim(),
                antennas: {
                    enabled: document.getElementById('ant-switch-enabled').checked,
                    list: antList
                },
                tunerMode,
                serialPort,
                baudRate: parseInt(document.getElementById('baud-rate').value, 10),
                defaultFreq: parseFloat(document.getElementById('default-freq').value),
                xdrdHost: document.getElementById('xdrd-host').value.trim(),
                xdrdPort: parseInt(document.getElementById('xdrd-port').value, 10),
                xdrdPassword: document.getElementById('xdrd-pass').value,
                audioDevice,
                opusBitrate: parseInt(document.getElementById('opus-bitrate').value, 10),
                mp3Fallback: document.getElementById('mp3-fallback').checked,
                dabEnabled: document.getElementById('dab-enabled').checked,
                dabDeviceSerial: document.getElementById('dab-device').value,
                dabAgcMode: document.getElementById('dab-agc').value
            };

            finishBtn.disabled = true;
            setNotice(submitStatus, t('saving'), '');

            try {
                const res = await fetch('/api/setup/complete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json();
                if (!res.ok || !data.ok) {
                    throw new Error(data.error || `HTTP ${res.status}`);
                }

                if (data.portChanged) {
                    const targetUrl = `${window.location.protocol}//${window.location.hostname}:${data.port}/`;
                    setNotice(submitStatus, t('saved_new_port', { port: data.port, url: targetUrl }), 'ok');
                    setTimeout(() => { window.location.href = targetUrl; }, 1400);
                } else {
                    setNotice(submitStatus, t('saved_same_port'), 'ok');
                    setTimeout(() => { window.location.href = '/'; }, 900);
                }
            } catch (err) {
                setNotice(submitStatus, err.message, 'err');
                finishBtn.disabled = false;
            }
        });

        applyLang('en');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
