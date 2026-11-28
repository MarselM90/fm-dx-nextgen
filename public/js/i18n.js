(function () {
    'use strict';

    const DICT = {
        en: {
            page_title: 'FM-DX // NEXTGEN — Cyber-SDR Broadcast Console',
            tab_fm: 'TEF668x',
            tab_dab: 'DAB+',
            tab_maps: 'Maps',
            hdr_stop_audio: 'STOP AUDIO',
            hdr_admin: 'Admin',
            hdr_settings: 'Settings',
            hdr_users_title: 'Connected listeners right now (Admin: click to inspect)',
            hdr_clock_title: 'Server / station local time',
            mode_simple: 'SIMPLE',
            mode_pro: 'PRO',
            dial_bearing: 'BEARING',
            dsp_tag: 'DSP',
            audio_live: 'LIVE',
            audio_stop: 'STOP',
            btn_freq: '⌨ FREQUENCY',
            lbl_level_offset: 'LevelOffset',
            smeter_title: 'RF SIGNAL ANALYZER',
            vu_audio: 'AUDIO',

            // Step 5b: Wideband RF Spectrum & Waterfall
            panel_spectrum_title: 'WIDEBAND RF SPECTRUM & WATERFALL',
            spec_rbw_title: 'Spectrum shaping mode: RBW 32k (balanced) -> NARROW -> RBW 56k (raw)',
            spec_auto_title: 'Toggle auto noise-floor baseline',
            spec_range_title: 'Cycle vertical dB scale (DYN / 80 / DX+)',
            spec_hold_title: 'Hold / Compare reference antenna spectrum trace',
            spec_wf_title: 'Show / Hide Thermal Waterfall',
            spec_pause_title: 'Pause / Resume Waterfall scroll',
            spec_scan_title: 'Hardware TEF6686 band scan (87.5 - 108.0 MHz @ 50 kHz)',
            spec_idle_canvas: 'Press [ SCAN ] to capture live TEF6686 FM band spectrum',
            spec_scanning_lbl: 'SCANNING...',

            // Step 5e.3 + 5e.4: Real TEF6686 Hardware DX Telemetry, DSP LAB & Audio Analyzer + RDS AF / EON Matrix
            panel_mpx_title: 'DX TELEMETRY & AUDIO ANALYZER',
            panel_dx_title: 'DX TELEMETRY & AUDIO ANALYZER',
            panel_dx_rf_title: 'TEF6686 HARDWARE TELEMETRY',
            panel_dx_audio_title: 'AUDIO SPECTRUM & STEREO PHASE',
            panel_dx_lab_title: 'TEF6686 HARDWARE DSP LAB',
            dx_audio_standby: 'AUDIO STANDBY · PRESS ▶ LIVE FOR 48 kHz AUDIO',
            dx_audio_switch_title: 'Click to switch style: RTA 31-Band LED → Pro FFT Curve → Stereo Scope',
            agc_select_title: 'TEF6686 RF AGC Threshold (92=STD · 84=Urban DX)',
            att_select_title: 'Manual RF Antenna Attenuator (FM requires TEF6686A /V205)',
            att_v205_only_title: 'FM Antenna ATT requires TEF6686A /V205 silicon (use RF AGC on V102)',
            nb_btn_title: 'FM Noise Blanker (Click: OFF/ON · Right-Click: OFF/LOW/STD/MAX)',
            dx_prof_btn_title: 'TEF6686 DX Profile Preset (Click: STD → URBAN → EXTREME)',
            rf_hc_card_title: 'Click to cycle HighCut mode (AUTO → OFF → 4k → 3k → 2.2k)',
            rf_sm_card_title: 'Click to cycle SoftMute mode (OFF 0 dB → DX 6 dB → STD 20 dB)',
            lab_col_pacs: 'PACS AUTO-BW',
            lab_col_dsp: 'WEAK-SIGNAL DSP',
            lab_col_rf: 'RF & RDS DX',
            lab_adj_title: 'Adjacent-channel sensitivity (500..1500; higher = tighter skirt rejection)',
            lab_low_title: 'Low-level narrowing sensitivity (500..1500; higher = narrower IF on weak DX)',
            lab_nombw_title: 'Nominal Auto-BW ceiling (56..311 kHz TEF6686 filter table)',
            lab_atk_title: 'Dynamic IF filter attack time (100..400; lower = faster reaction)',
            lab_mod_title: 'FM_Set_Bandwidth_Options Cmd 86 modulation boost (400..1330)',
            lab_v205_only: 'FIR / LowCut Fix · V205 ONLY',
            lab_v205_lock_title: 'FIR HighCut & LowCut Fix require TEF6686A /V205 silicon (auto-unlocked when V205 is detected)',
            panel_af_eon_title: 'RDS AF / EON MATRIX',
            col_ps_name: 'PS NAME',
            col_mapped_freq: 'MAPPED FREQ',
            col_flags: 'FLAGS',
            eon_standby: '-- No live EON groups (14A/14B) --',
            rds_di_dynpty: 'Dynamic PTY',
            rds_di_artif: 'Artif. head',
            rds_di_comp: 'Compressed',
            rds_di_stereo: 'Has stereo',

            // Step 5b: DAB+ V2 Cockpit
            dab_usb_checking: 'USB: ...',
            dab_usb_none: 'USB: NONE',
            dab_usb_one: 'USB: RTL-SDR OK',
            dab_usb_many: 'USB: RTL-SDR',
            dab_usb_auto_opt: 'Auto RTL-SDR',
            dab_hw_drawer_title: 'RTL-SDR HARDWARE & ENGINE',
            dab_agc_sw_desc: 'Software AGC active — dynamic RF adaptation',
            dab_agc_hw_desc: 'RTL2832U Hardware AGC active',
            dab_agc_man_desc: 'Manual RF Gain active (adjust slider below)',
            dab_gain_short: 'Gain',
            dab_logs_toggle: 'ENGINE LOG',
            dab_scan_band: 'SCAN BAND III',
            dab_scan_stop: 'STOP SCAN',
            dab_biast_lbl: 'BIAS-T',
            dab_spec_title: 'BAND III RF SPECTRUM ANALYZER (174–240 MHz)',
            dab_spec_hint: 'DAB+ 1.536 MHz OFDM Profile · Click block to tune',
            dab_ofdm_title: 'OFDM SIGNAL ANALYSIS',
            dab_iq_lbl: 'DQPSK 4-CLUSTER IQ',
            dab_trace_lbl: 'SNR & FEC STABILITY TRACE',
            dab_matrix_title: 'MULTIPLEX SERVICE MATRIX',
            dab_tab_stations: 'Stations',
            dab_tab_muxes: 'Saved Muxes',
            dab_clear_cache_title: 'Clear saved DAB+ multiplex list (Admin)',
            dab_svc_empty_wait: 'Select a DAB+ block with signal or run Band III Scan...',
            dab_mux_none: 'No DAB+ multiplex saved yet.',
            dab_dls_waiting: 'Waiting for DLS / DL+ text...',
            dab_dls_pick: 'Select a DAB+ service to decode DLS / DL+...',
            dab_ens_no_mux: 'No ensemble locked on this block',
            dab_ens_inactive: 'DAB+ engine stopped (open Hardware drawer as Admin to start)',
            dab_svc_select: 'SELECT A DAB+ SERVICE',
            dab_svc_wait: 'WAITING FOR DAB+ SIGNAL',
            dab_audio_playing: 'Playing live DAB+ audio stream',
            dab_audio_stopped: 'DAB+ audio stopped',
            dab_admin_required: 'Admin login required for RTL-SDR hardware/engine changes',

            // Step 5c: Admin Console & Connected Clients Popover
            usr_pop_title: 'CONNECTED CLIENTS',
            usr_pop_banlist_btn: 'Banlist / Admin ->',
            adm_title: 'ADMIN CONSOLE',
            adm_tab_dash: 'Dashboard & Console',
            adm_tab_tuner: 'Tuner FM & Antennas',
            adm_tab_audio_dab: 'Audio & DAB+',
            adm_tab_station: 'Station, QTH & TX',
            adm_tab_security: 'Security & Users',
            adm_signout: 'Sign Out',
            adm_close: 'Close',
            adm_save: 'Save & Apply',

            // Maps preview
            panel_maps_title: 'LOCAL LEAFLET MAPS (TX MAP & NEXTGEN MAP)',
            panel_maps_meta: 'Coming in next Beta update (offline-safe, user-supplied TX & optional CARTO key)',

            // Settings & Auth modals
            settings_title: 'UI & AUDIO SETTINGS',
            settings_audio_mode: 'FM Audio Stream Mode',
            settings_audio_auto: 'AUTO (Low-latency Opus WS via WebCodecs / local WASM, MP3 fallback)',
            settings_audio_opus: 'Opus WS (/ws binary — WebCodecs / local WASM)',
            settings_audio_mp3: 'MP3 HTTP (/api/audio/mp3 — universal fallback stream)',
            settings_smeter_unit: 'S-Meter Signal Unit',
            settings_language: 'Interface Language',
            settings_close: 'Close',
            auth_title: 'AUTHENTICATION (ADMIN / TUNE)',
            auth_role_lbl: 'Current role',
            auth_password: 'Admin or Tune password',
            auth_signin: 'Sign In',
            auth_signout: 'Sign Out',
            auth_open_admin: 'Open Admin Console',

            // Status / Toast messages
            status_ws_conn: 'WebSocket connected',
            status_ws_disc: 'WebSocket disconnected — reconnecting...',
            status_locked: 'Tuner control locked (sign in required)',
            status_tune_unlocked: 'Tuner unlocked (Tune session active)',
            status_signed_out: 'Signed out',
            lock_guest_title: 'Tuner locked for guests (tuning & scan blocked) — click to enter Tune Password',
            lock_admin_only_title: 'Tuner locked to Admin only — click to sign in',
            lock_unlocked_admin_title: 'Tune Lock active for guests (unlocked as Admin — click for Security tab)',
            lock_unlocked_tune_title: 'Tuner unlocked (Tune session) — click to sign out',
            status_audio_stopped: 'Audio stopped',
            status_audio_playing_opus: 'Playing Opus WS (WebCodecs + DSP)',
            status_audio_playing_mp3: 'Playing MP3 HTTP (universal stream)',
            status_audio_fallback_mp3: 'AUTO selected MP3 HTTP (LAN HTTP / no WebCodecs Opus)',
            status_wakelock_on: 'Mobile Wake Lock active'
        },
        ro: {
            page_title: 'FM-DX // NEXTGEN — Consola Cyber-SDR Broadcast',
            tab_fm: 'TEF668x',
            tab_dab: 'DAB+',
            tab_maps: 'Harti',
            hdr_stop_audio: 'OPRESTE AUDIO',
            hdr_admin: 'Admin',
            hdr_settings: 'Setari',
            hdr_users_title: 'Ascultatori conectati acum (Admin: click pentru lista)',
            hdr_clock_title: 'Ora locala a statiei',
            mode_simple: 'SIMPLU',
            mode_pro: 'PRO',
            dial_bearing: 'AZIMUT',
            dsp_tag: 'DSP',
            audio_live: 'LIVE',
            audio_stop: 'STOP',
            btn_freq: '⌨ FREQUENCY',
            lbl_level_offset: 'LevelOffset',
            smeter_title: 'ANALIZOR SEMNAL RF',
            vu_audio: 'AUDIO',

            // Step 5b: Wideband RF Spectrum & Waterfall
            panel_spectrum_title: 'SPECTRU RF WIDEBAND & WATERFALL',
            spec_rbw_title: 'Mod afisare spectru: RBW 32k (echilibrat) -> NARROW -> RBW 56k (brut)',
            spec_auto_title: 'Activeaza / dezactiveaza alinierea automata a zgomotului de fond',
            spec_range_title: 'Schimba scala verticala dB (DYN / 80 / DX+)',
            spec_hold_title: 'Pastreaza / compara curba de referinta (HOLD)',
            spec_wf_title: 'Afiseaza / ascunde Waterfall termic',
            spec_pause_title: 'Pauza / reluare derulare Waterfall',
            spec_scan_title: 'Scanare hardware TEF6686 (87.5 - 108.0 MHz @ 50 kHz)',
            spec_idle_canvas: 'Apasa [ SCAN ] pentru scanarea hardware a benzii FM pe TEF6686',
            spec_scanning_lbl: 'SCANARE...',

            // Step 5e.3 + 5e.4: Real TEF6686 Hardware DX Telemetry, DSP LAB & Audio Analyzer + RDS AF / EON Matrix
            panel_mpx_title: 'TELEMETRIE DX & ANALIZOR AUDIO',
            panel_dx_title: 'TELEMETRIE DX & ANALIZOR AUDIO',
            panel_dx_rf_title: 'TELEMETRIE HARDWARE TEF6686',
            panel_dx_audio_title: 'SPECTRU AUDIO & FAZA STEREO',
            panel_dx_lab_title: 'LABORATOR DSP HARDWARE TEF6686',
            dx_audio_standby: 'AUDIO OPRIT · APASA ▶ LIVE PENTRU AUDIO 48 kHz',
            dx_audio_switch_title: 'Click pentru a schimba stilul: RTA 31-Benzi LED → Curba FFT → Osciloscop Stereo',
            agc_select_title: 'Prag RF AGC TEF6686 (92=STD · 84=Urban DX)',
            att_select_title: 'Atenuator RF manual antena (FM necesita TEF6686A /V205)',
            att_v205_only_title: 'ATT antena FM necesita cip TEF6686A /V205 (foloseste RF AGC pe V102)',
            nb_btn_title: 'Noise Blanker FM (Click: OFF/ON · Click-Dreapta: OFF/LOW/STD/MAX)',
            dx_prof_btn_title: 'Profil DX TEF6686 (Click: STD → URBAN → EXTREME)',
            rf_hc_card_title: 'Click pentru a schimba modul HighCut (AUTO → OFF → 4k → 3k → 2.2k)',
            rf_sm_card_title: 'Click pentru a schimba modul SoftMute (OFF 0 dB → DX 6 dB → STD 20 dB)',
            lab_col_pacs: 'PACS AUTO-BW',
            lab_col_dsp: 'DSP SEMNAL SLAB',
            lab_col_rf: 'RF & RDS DX',
            lab_adj_title: 'Sensibilitate canal adiacent (500..1500; mai mare = rejectie mai stransa)',
            lab_low_title: 'Sensibilitate ingustare semnal slab (500..1500; mai mare = filtru IF mai ingust)',
            lab_nombw_title: 'Plafon nominal Auto-BW (56..311 kHz tabel filtre TEF6686)',
            lab_atk_title: 'Timp de atac filtru IF dinamic (100..400; mai mic = reactie mai rapida)',
            lab_mod_title: 'Mod Boost Cmd 86 FM_Set_Bandwidth_Options (400..1330)',
            lab_v205_only: 'FIR / LowCut Fix · DOAR V205',
            lab_v205_lock_title: 'FIR HighCut si LowCut Fix necesita cip TEF6686A /V205 (se deblocheaza automat pe V205)',
            panel_af_eon_title: 'MATRICE RDS AF / EON',
            col_ps_name: 'NUME PS',
            col_mapped_freq: 'FRECV. MAPATE',
            col_flags: 'INDICATORI',
            eon_standby: '-- Fara grupuri EON live (14A/14B) --',
            rds_di_dynpty: 'PTY Dinamic',
            rds_di_artif: 'Cap artif.',
            rds_di_comp: 'Comprimat',
            rds_di_stereo: 'Are stereo',

            // Step 5b: DAB+ V2 Cockpit
            dab_usb_checking: 'USB: ...',
            dab_usb_none: 'USB: LIPSA',
            dab_usb_one: 'USB: RTL-SDR OK',
            dab_usb_many: 'USB: RTL-SDR',
            dab_usb_auto_opt: 'Auto RTL-SDR',
            dab_hw_drawer_title: 'HARDWARE RTL-SDR & MOTOR',
            dab_agc_sw_desc: 'AGC Software activ — adaptare RF dinamica',
            dab_agc_hw_desc: 'AGC Hardware RTL2832U activ',
            dab_agc_man_desc: 'Gain RF manual activ (ajusteaza slider-ul)',
            dab_gain_short: 'Gain',
            dab_logs_toggle: 'JURNAL MOTOR',
            dab_scan_band: 'SCAN BANDA III',
            dab_scan_stop: 'OPRESTE SCAN',
            dab_biast_lbl: 'BIAS-T',
            dab_spec_title: 'ANALIZOR SPECTRU RF BANDA III (174–240 MHz)',
            dab_spec_hint: 'Profil OFDM DAB+ 1.536 MHz · Click pe bloc pentru acord',
            dab_ofdm_title: 'ANALIZA SEMNAL OFDM',
            dab_iq_lbl: 'CONSTELATIE DQPSK IQ',
            dab_trace_lbl: 'TRASA STABILITATE SNR & FEC',
            dab_matrix_title: 'MATRICE SERVICII MULTIPLEX',
            dab_tab_stations: 'Posturi',
            dab_tab_muxes: 'Mux-uri Salvate',
            dab_clear_cache_title: 'Sterge lista multiplexurilor salvate (Admin)',
            dab_svc_empty_wait: 'Selecteaza un bloc DAB+ cu semnal sau porneste scanarea Benzii III...',
            dab_mux_none: 'Niciun multiplex DAB+ salvat inca.',
            dab_dls_waiting: 'Asteptare text DLS / DL+...',
            dab_dls_pick: 'Selecteaza un post DAB+ pentru decodare DLS / DL+...',
            dab_ens_no_mux: 'Niciun multiplex receptionat pe acest bloc',
            dab_ens_inactive: 'Motor DAB+ oprit (deschide sertarul Hardware ca Admin pentru pornire)',
            dab_svc_select: 'SELECTEAZA UN SERVICIU DAB+',
            dab_svc_wait: 'ASTEPTARE SEMNAL DAB+',
            dab_audio_playing: 'Redare stream audio DAB+ live',
            dab_audio_stopped: 'Audio DAB+ oprit',
            dab_admin_required: 'Autentificare Admin necesara pentru setarile RTL-SDR / motor',

            // Step 5c: Admin Console & Connected Clients Popover
            usr_pop_title: 'CLIENTI CONECTATI',
            usr_pop_banlist_btn: 'Banlist / Admin ->',
            adm_title: 'CONSOLA ADMIN',
            adm_tab_dash: 'Dashboard & Consola',
            adm_tab_tuner: 'Tuner FM & Antene',
            adm_tab_audio_dab: 'Audio & DAB+',
            adm_tab_station: 'Statie, QTH & TX',
            adm_tab_security: 'Securitate & Utilizatori',
            adm_signout: 'Deconectare',
            adm_close: 'Inchide',
            adm_save: 'Salveaza & Aplica',

            // Maps preview
            panel_maps_title: 'HARTI LOCALE LEAFLET (TX MAP & NEXTGEN MAP)',
            panel_maps_meta: 'Vine in urmatorul update Beta (offline-safe, baza TX proprie & cheie CARTO optionala)',

            // Settings & Auth modals
            settings_title: 'SETARI INTERFATA & AUDIO',
            settings_audio_mode: 'Mod Stream Audio FM',
            settings_audio_auto: 'AUTO (Opus WS latenta minima via WebCodecs / WASM local, fallback MP3)',
            settings_audio_opus: 'Opus WS (/ws binar — WebCodecs / WASM local)',
            settings_audio_mp3: 'MP3 HTTP (/api/audio/mp3 — stream fallback universal)',
            settings_smeter_unit: 'Unitate S-Meter',
            settings_language: 'Limba Interfetei',
            settings_close: 'Inchide',
            auth_title: 'AUTENTIFICARE (ADMIN / TUNE)',
            auth_role_lbl: 'Rol curent',
            auth_password: 'Parola Admin sau Tune',
            auth_signin: 'Autentificare',
            auth_signout: 'Deconectare',
            auth_open_admin: 'Deschide Consola Admin',

            // Status / Toast messages
            status_ws_conn: 'WebSocket conectat',
            status_ws_disc: 'WebSocket deconectat — reconectare...',
            status_locked: 'Control tuner blocat (necesita autentificare)',
            status_tune_unlocked: 'Tuner deblocat (sesiune Tune activa)',
            status_signed_out: 'Deconectat',
            lock_guest_title: 'Tuner blocat pentru vizitatori (acord si scanare blocate) — click pentru parola Tune',
            lock_admin_only_title: 'Tuner blocat doar pentru Admin — click pentru autentificare',
            lock_unlocked_admin_title: 'Blocare Tune activa pentru vizitatori (deblocat ca Admin — click pentru Securitate)',
            lock_unlocked_tune_title: 'Tuner deblocat (sesiune Tune) — click pentru deconectare',
            status_audio_stopped: 'Audio oprit',
            status_audio_playing_opus: 'Redare Opus WS (WebCodecs + DSP)',
            status_audio_playing_mp3: 'Redare MP3 HTTP (stream universal)',
            status_audio_fallback_mp3: 'AUTO a selectat MP3 HTTP (LAN HTTP / fara WebCodecs Opus)',
            status_wakelock_on: 'Wake Lock mobil activ'
        }
    };

    let currentLang = 'en';
    try {
        const saved = localStorage.getItem('ng_lang');
        if (saved === 'ro' || saved === 'en') currentLang = saved;
    } catch (e) {}

    function t(key) {
        const table = DICT[currentLang] || DICT.en;
        return table[key] !== undefined ? table[key] : (DICT.en[key] !== undefined ? DICT.en[key] : key);
    }

    function applyI18n() {
        if (typeof document === 'undefined') return;
        document.documentElement.lang = currentLang;
        document.title = t('page_title');

        document.querySelectorAll('[data-i18n]').forEach((node) => {
            const k = node.getAttribute('data-i18n');
            if (k) node.textContent = t(k);
        });
        document.querySelectorAll('[data-i18n-title]').forEach((node) => {
            const k = node.getAttribute('data-i18n-title');
            if (k) node.setAttribute('title', t(k));
        });
        document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
            const active = btn.getAttribute('data-lang-choice') === currentLang;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    function setLang(lang, persist = true) {
        if (lang !== 'en' && lang !== 'ro') return;
        currentLang = lang;
        if (persist) {
            try { localStorage.setItem('ng_lang', currentLang); } catch (e) {}
        }
        applyI18n();
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ng:langchange', { detail: { lang: currentLang } }));
        }
    }

    const api = {
        t,
        setLang,
        applyI18n,
        getLang: () => currentLang,
        hasSavedLang: () => {
            try { return Boolean(localStorage.getItem('ng_lang')); } catch (e) { return false; }
        }
    };

    if (typeof window !== 'undefined') window.NextGenI18n = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
