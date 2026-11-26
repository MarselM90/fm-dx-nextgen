# FM-DX // NEXTGEN (`v0.6.0-beta.2`) — Ghid Complet de Instalare si Utilizare

[![Release](https://img.shields.io/github/v/release/MarselM90/fm-dx-nextgen?include_prereleases&style=flat-square&color=00d4ff)](https://github.com/MarselM90/fm-dx-nextgen/releases)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-28f78d?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-38f5ff?style=flat-square)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-Linux%20%7C%20RPi%20%7C%20Windows%20%7C%20macOS-1e90ff?style=flat-square)](#3-instalare-pas-cu-pas-pe-linux--armbian--raspberry-pi)

> Limba / Language: [English](README.md) | **Romana** · Arhive gata de instalat & firmware ESP32: **[GitHub Releases (`v0.6.0-beta.2`)](https://github.com/MarselM90/fm-dx-nextgen/releases/tag/v0.6.0-beta.2)**

**FM-DX // NEXTGEN** este un webserver modern, rapid si independent pentru receptia radio **FM DX (NXP TEF6686)** si **DAB+ (RTL-SDR / AbracaDABra)** direct din browser, pe PC sau telefon. Functioneaza 100% **offline-first** (fonturi locale, decodor audio Opus WASM local, logo-uri locale, baza TX locala), fara plugin-uri externe si pe orice platforma (**Linux, Armbian, Raspberry Pi, LibreELEC, Windows, macOS**).

---

## Capturi Live (TEF6686 Real + Audio Opus 48 kHz)

### Split View — Banda Hardware TEF6686 + Audio RTA 31-Band + Multipath/BW + Faza Stereo
![FM-DX NextGen Split View](docs/screenshots/cockpit-split-view.png)

### Modul RF DX — Carrier Offset, FM Deviation, Multipath & Filtru IF Dinamic, DSP Engine & Blocuri RDS
![FM-DX NextGen RF DX Hardware Telemetry](docs/screenshots/cockpit-rf-dx.png)

### Modul Audio FFT — 3 Stiluri Click-to-Switch (RTA LED / FFT Curve / Stereo Scope) + Goniometru
![FM-DX NextGen Audio RTA si Goniometru Stereo](docs/screenshots/cockpit-audio-rta.png)

---

## 1. Noutati si Functii Principale (`v0.6.0-beta.2`)

- **Panou 100% real `DX TELEMETRY & AUDIO ANALYZER` (3 moduri: `SPLIT VIEW`, `RF DX`, `AUDIO FFT`):**
  - Citeste direct datele hardware din registrii NXP TEF6686 (cu firmware-ul companion **[Konrad MOD v2](firmware/FM-DX-Tuner-Konrad-Mod-v2/)** activ -> badge verde **`100% REAL · TEF6686`** / **`KONRAD MOD · LIVE`**): **IF Carrier Offset** (`-12..+12 kHz`), **FM Modulation / Deviation** (`0..100 kHz` + marcaj `75 kHz` + peak-hold), **Live IF Bandwidth** real (`56–311 kHz`), **RF AGC** separat pe `IN` / `FB`, **DSP Engine** (**Stereo Blend %**, **HighCut %**, **SoftMute %**, **StHiBlend %**), evolutie 60s **Multipath (WAM) + Dynamic IF Filter + RDS ERR** si erorile hardware pe fiecare bloc **RDS (`A / B / C / D`)**.
  - Compatibil 100% si cu firmware-uri TEF6686 / XDR-GTK standard (comuta automat curat in modul **`TEF6686 · STD`** fara valori inventate).
- **3 stiluri interactive pentru analizorul Audio 48 kHz (Click-to-Switch direct pe grafic):**
  1. **`1/3 · RTA 31-BAND LED`** — 31 benzi ISO 1/3 octava (`20 Hz – 16 kHz`), bare LED segmentate + peak-hold alb plutitor.
  2. **`2/3 · PRO FFT CURVE`** — curba logaritmica fina cu anvelopa alba punctata de peak-hold, marcaj `FM 15k` si afisaj live al frecventei dominante (`PK`).
  3. **`3/3 · STEREO SCOPE`** — osciloscop stereo real 48 kHz PCM declansat pe zero-crossing (`L` cyan, `R` verde) cu grila `±1.0 CLIP`.
  - Include si **Stereo Phase Goniometer (`L/R/+M/-S`)** + **Phase Correlation (`-1..+1`)** reale din fluxul stereo (Opus & MP3).
- **Audio Input Level & Hardware Mixer live din `Admin -> 03 Audio & DAB+` (fara `alsamixer` in consola):**
  - Mini VU-meter L/R in timp real (20 Hz, `dBFS` + LED `CLIP`).
  - **TEF6686 Hardware Output (`Y0–Y100`, implicit `100` / `0.0 dB`)** — reglaj direct pe DAC-ul tunerului.
  - **Digital Input Trim (`-12.0 .. +18.0 dB`)** aplicat live pe PCM cu soft-limiter anti-clipping (cross-platform, ideal pentru placi USB cu ADC fix precum TI PCM2902 sau Windows).
  - **Linux ALSA Hardware Capture Mixer (`amixer`)** — detecteaza automat `Capture Source` si `Capture Gain (%/dB)` pe placi compatibile (ex. C-Media CM106), aplica live fara intreruperea audio si reaplica automat setarile la fiecare pornire/reboot.
- **Spectru RF Wideband + Thermal Waterfall**, matrice **RDS AF / EON + DI LEDs**, cockpit **DAB+**, **Tune Password Lock**, **Visitor Time Limit**, **IP Banlist** si interfata bilingva **EN / RO** cu mod mobil **SIMPLU / PRO**.

---

## 2. Cerinte Hardware si Software

### Hardware
- **Calculator / mini-PC / TV-box:** Linux (Ubuntu, Debian, Armbian, LibreELEC), **Raspberry Pi** (3 / 4 / 5), Windows 10/11 sau macOS.
- **Tuner FM TEF6686** conectat prin USB (ESP32 / Arduino / STM32) sau in retea prin `xdrd`.
- **Intrare audio** (placa de sunet USB precum TI PCM2902, C-Media CM106 sau Line-In) conectata la iesirea audio a tunerului TEF6686.
- *(Optional, pentru DAB+)* **Stick USB RTL-SDR** (RTL2832U / R820T2 / Blog V3/V4) + binar **AbracaDABra (`--cli`)**.

### Software
- **Node.js 18 sau mai nou** (recomandat **Node.js 20 LTS** sau **22 LTS** de pe https://nodejs.org).
- **FFmpeg** (pentru streaming Opus cu latenta minima si fallback MP3).
- Pe Linux: **`alsa-utils`** (`arecord` + `amixer` pentru captura PCM si mixerul hardware ALSA).

---

## 3. Instalare pas cu pas pe Linux / Armbian / Raspberry Pi

1. **Instaleaza Git, Node.js, FFmpeg si utilitarele ALSA:**
   ```bash
   sudo apt update
   sudo apt install -y git nodejs npm ffmpeg alsa-utils
   node -v
   ```
2. **Permisiuni USB serial & audio** *(daca nu rulezi ca `root`)*:
   ```bash
   sudo usermod -aG dialout,audio $USER
   ```
   *(Apoi logout/login sau `sudo reboot`.)*
3. **Daca ai un webserver FM-DX vechi pe acelasi port:**
   ```bash
   sudo systemctl disable --now fmdx.service
   ```
4. **Cloneaza repo-ul si instaleaza dependentele:**
   ```bash
   git clone https://github.com/MarselM90/fm-dx-nextgen.git
   cd fm-dx-nextgen
   npm install --omit=dev
   ```
5. **Prima pornire si Setup Wizard:**
   ```bash
   node index.js
   ```
   Deschide `http://<IP-Linux>:8090/`, introdu codul **SETUP PIN** din terminal si configureaza tunerul + audio.
6. **Pornire automata permanenta la boot / reboot (`systemd`):**
   ```bash
   sudo nano /etc/systemd/system/fmdx-nextgen.service
   ```
   ```ini
   [Unit]
   Description=FM-DX NextGen Webserver (TEF6686 HW Telemetry)
   After=network-online.target sound.target
   Wants=network-online.target

   [Service]
   Type=simple
   User=root
   WorkingDirectory=/root/fm-dx-nextgen
   Environment=NODE_ENV=production
   Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
   ExecStart=/usr/local/bin/node /root/fm-dx-nextgen/index.js
   Restart=always
   RestartSec=3
   KillSignal=SIGTERM
   TimeoutStopSec=10
   StandardOutput=journal
   StandardError=journal
   SyslogIdentifier=fmdx-nextgen

   [Install]
   WantedBy=multi-user.target
   ```
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now fmdx-nextgen.service
   journalctl -u fmdx-nextgen.service -f
   ```

---

## 4. Instalare pe Windows

1. Instaleaza **Node.js LTS** de pe https://nodejs.org (cu *Add to PATH*).
2. Daca portul COM nu apare: instaleaza driverul **CP2102** (Silicon Labs `CP210x_Universal_Windows_Driver.zip` -> click dreapta `silabser.inf` -> *Install*) sau **CH340** (`CH341SER`).
3. Descarca `FM-DX-NextGen-v0.6.0-beta.2.zip` din [Releases](https://github.com/MarselM90/fm-dx-nextgen/releases), dezarhiveaza in `C:\fm-dx-nextgen\` si ruleaza:
   ```powershell
   cd C:\fm-dx-nextgen
   npm install
   node .
   ```
4. Deschide `http://localhost:8090/` si introdu codul **SETUP PIN**.

---

## 5. Firmware Companion ESP32 (`Konrad MOD v2`)

Descarca **`FM-DX-Tuner-Konrad-Mod-v2-ESP32.zip`** din **[Releases](https://github.com/MarselM90/fm-dx-nextgen/releases/tag/v0.6.0-beta.2)**, conecteaza ESP32-ul pe USB, ruleaza `flash.bat` (Windows) sau `./flash.sh` (Linux), alege portul COM si apasa `n` (daca asteapta la `Connecting.....`, tine apasat butonul `BOOT` 1–2 secunde pana porneste scrierea).

---

## Licenta & Credite

- Licentiat sub **GNU General Public License v3.0 (GPL-3.0)** — vezi [LICENSE](LICENSE).
- Atribuiri componente open-source (`wasm-audio-decoders`, fonturi SIL OFL 1.1, `FM-DX-Tuner` de Konrad Kosmatka, Espressif `esptool`) — vezi [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
