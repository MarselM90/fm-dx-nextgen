# FM-DX // NEXTGEN (`v0.6.0-beta.3`) — Ghid Complet de Instalare și Utilizare

[![Release](https://img.shields.io/github/v/release/MarselM90/fm-dx-nextgen?include_prereleases&style=flat-square&color=00d4ff)](https://github.com/MarselM90/fm-dx-nextgen/releases)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-28f78d?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-38f5ff?style=flat-square)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-Linux%20%7C%20RPi%20%7C%20Windows%20%7C%20macOS-1e90ff?style=flat-square)](#3-instalare-pas-cu-pas-pe-linux--armbian--raspberry-pi)
[![Companion Firmware](https://img.shields.io/badge/Firmware%20ESP32-FM--DX--Tuner%20v3.0.0-ffb703?style=flat-square)](https://github.com/MarselM90/FM-DX-Tuner/releases)

> Limba / Language: [English](README.md) | **Română** · Descărcări: **[GitHub Releases (`v0.6.0-beta.3`)](https://github.com/MarselM90/fm-dx-nextgen/releases/tag/v0.6.0-beta.3)** · Firmware Companion ESP32: **[MarselM90/FM-DX-Tuner (`v3.0.0`)](https://github.com/MarselM90/FM-DX-Tuner)**

**FM-DX // NEXTGEN** este un webserver modern, rapid și independent pentru recepția radio **FM DX (NXP TEF668x)** și **DAB+ (RTL-SDR / AbracaDABra)** direct din browser, pe PC sau telefon. Funcționează 100% **offline-first** (fonturi locale, decodor audio Opus WASM local, logo-uri locale, baza TX locală), fără plugin-uri externe și pe orice platformă (**Linux, Armbian, Raspberry Pi, LibreELEC, Windows, macOS**).

---

## Capturi Live (Telemetrie Hardware TEF6686 + DSP LAB + Audio Opus 48 kHz)

### Modul DSP LAB — Slidere PACS Auto-BW, DSP Semnal Slab, RF AGC, Noise Blanker & Profiluri DX
![FM-DX NextGen DSP LAB](docs/screenshots/cockpit-dsp-lab.png)

### Modul RF DX — Carrier Offset, FM Deviation, Multipath & Filtru IF Dinamic, HighCut/SoftMute Clicabile & Blocuri RDS
![FM-DX NextGen RF DX Hardware Telemetry](docs/screenshots/cockpit-rf-dx.png)

### Split View — Banda Hardware TEF6686 + Audio RTA 31-Band + Multipath/BW + Faza Stereo
![FM-DX NextGen Split View](docs/screenshots/cockpit-split-view.png)

### Modul Audio FFT — 3 Stiluri Click-to-Switch (RTA LED / FFT Curve / Stereo Scope) + Goniometru
![FM-DX NextGen Audio RTA si Goniometru Stereo](docs/screenshots/cockpit-audio-rta.png)

---

## 1. Noutăți în `v0.6.0-beta.3` (Extreme DX & DSP LAB Live)

- **Al 4-lea tab în panoul de telemetrie — `DSP LAB` (control live direct pe registrii TEF668x):**
  - **`PACS AUTO-BW`:** 5 slidere live cu actualizare lină (`Adj Sens 500–1500`, `Low Sens 500–1500`, `Nominal BW 56–311 kHz`, `Attack 100–400`, `Mod Boost 400–1330` Cmd 86).
  - **`DSP SEMNAL SLAB`:** comutatoare rapide pentru `SOFTMUTE` (`OFF 0 dB` / `6 dB` / `20 dB`), `HIGHCUT` (`AUTO` / `OFF 15k` / `4k` / `3k` / `2.2k`), `StHiBlend` (`ON` / `OFF`), plus deblocare automată pe `/V205` pentru **`FIR / DeEmph / IIR` HighCut** și **`LowCut Fix`** (afișate blocat `DOAR V205` pe cipurile `/V102`).
  - **`RF & RDS DX`:** `RF AGC` (`92 / 89 / 87 / 84 dBµV` — funcționează atât pe `/V102`, cât și pe `/V205`), `Noise Blanker` (`OFF / LOW / STD / MAX`), `RDS 1st-PI` + indicator `18-char RAW` și profiluri DX cu un click (**`STD`**, **`URBAN`**, **`EXTREME`**).
- **Controale noi în Cockpit (cu lățime fixă fără deplasare):**
  - **Coloana stângă (`ANT` | `AGC` | `ATT`):** selector `AGC 92 / 89 / 87 / 84 dB`; pe siliciul `/V102`, `ATT` se dezactivează automat ca **`ATT (V205)`** (deoarece NXP nu implementează `Cmd 12` pe FM la `/V102`).
  - **Bara centrală DSP:** butoane rapide cu lățime fixă **`NB`** (click = `OFF/ON`, click-dreapta = ciclu `OFF/LOW/STD/MAX`) și **`DX: STD / URBAN / EXTREME / CUSTOM`**.
  - **Carduri interactive în `RF DX`:** `HIGHCUT DSP` și `SOFTMUTE` pot fi comutate direct prin click pe pill-ul cardului.
- **Badge dinamic de cip hardware:** afișează exact cipul și patch-ul detectate (`TEF6686 · V102 · p2.24` / `TEF6686A · V205 · p5.14`), sau curat `TEF6686 · HW LIVE` / `TEF6686 · STD` pe firmware-uri standard.
- **Îmbunătățiri driver (`src/fm/tef-driver.js`):** suport complet pentru protocolul v3 (`H`, `A`, `N`, `L`, `J*`), respectarea limitei reale a cipului (`65.0 MHz` V102 / `64.0 MHz` V205), revenire automată după 750 ms dacă un acord e respins, și alinierea conversiei `dBµV` (`dBf - 11.25`).
- **Separare curată a firmware-ului ESP32:** firmware-ul are acum propriul său fork dedicat GPL-3.0 la **[MarselM90/FM-DX-Tuner](https://github.com/MarselM90/FM-DX-Tuner)**.

---

## 2. Cerințe Hardware și Software

- **Calculator / mini-PC / TV-box:** Linux (Ubuntu, Debian, Armbian, LibreELEC), **Raspberry Pi** (3 / 4 / 5), Windows 10/11 sau macOS.
- **Tuner FM NXP TEF668x** (`V102` / `V205`) pe USB (ESP32 / Arduino / STM32) sau în rețea prin `xdrd`.
- **Intrare audio** (placă USB precum TI PCM2902, C-Media CM106 sau Line-In) + *(opțional DAB+)* stick **RTL-SDR** + **AbracaDABra (`--cli`)**.
- **Software:** **Node.js 18+** (recomandat 20/22 LTS), **FFmpeg** și (pe Linux) **`alsa-utils`** (`arecord` + `amixer`).

---

## 3. Instalare pas cu pas pe Linux / Armbian / Raspberry Pi

1. **Instalează Git, Node.js, FFmpeg și ALSA:**
   ```bash
   sudo apt update
   sudo apt install -y git nodejs npm ffmpeg alsa-utils
   ```
2. **Permisiuni serial & audio** *(dacă nu rulezi ca `root`)*:
   ```bash
   sudo usermod -aG dialout,audio $USER
   ```
3. **Clonează repo-ul și instalează dependențele:**
   ```bash
   git clone https://github.com/MarselM90/fm-dx-nextgen.git
   cd fm-dx-nextgen
   npm install --omit=dev
   node index.js
   ```
   Deschide `http://<IP-Linux>:8090/`, introdu codul **SETUP PIN** și salvează configurarea.
4. **Serviciu permanent (`systemd`):**
   ```ini
   [Unit]
   Description=FM-DX NextGen Webserver (TEF668x HW Telemetry)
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
   ```
   *(La actualizare: `git pull && sudo systemctl restart fmdx-nextgen.service`, apoi `Ctrl+F5` în browser.)*

---

## 4. Instalare pe Windows

1. Instalează **Node.js LTS** (https://nodejs.org) și driverul USB-Serial (**CP210x** sau **CH340**).
2. Descarcă `FM-DX-NextGen-v0.6.0-beta.3.zip` din **[Releases](https://github.com/MarselM90/fm-dx-nextgen/releases)**, dezarhivează și rulează:
   ```powershell
   npm install
   node .
   ```
3. Deschide `http://localhost:8090/` și finalizează Setup Wizard-ul.

---

## 5. Firmware Companion ESP32 (`FM-DX-Tuner v3.0.0`)

Pentru detecția automată a cipului (`TEF6686 · V102 · p2.24` / `TEF6686A · V205 · p5.14`), telemetria hardware live (`K`), RDS nativ `18-char RAW` și toate controalele din **`DSP LAB`**, folosește fork-ul dedicat:

- **Repository & listă completă de modificări:** **[https://github.com/MarselM90/FM-DX-Tuner](https://github.com/MarselM90/FM-DX-Tuner)**
- **Binare gata de scris pe ESP32:** descarcă **`FM-DX-Tuner-v3.0.0-ESP32.zip`** din **[FM-DX-Tuner Releases](https://github.com/MarselM90/FM-DX-Tuner/releases/tag/v3.0.0)** și rulează `flash.bat` (Windows) sau `./flash.sh` (Linux).

---

## Licență & Credite

- Licențiat sub **GNU General Public License v3.0 (GPL-3.0)** — vezi [LICENSE](LICENSE).
- Atribuiri componente open-source (`wasm-audio-decoders`, fonturi SIL OFL 1.1, `FM-DX-Tuner` de Konrad Kosmatka) — vezi [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
