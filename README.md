# FM-DX // NEXTGEN (`v0.6.0-beta.3`)

[![Release](https://img.shields.io/github/v/release/MarselM90/fm-dx-nextgen?include_prereleases&style=flat-square&color=00d4ff)](https://github.com/MarselM90/fm-dx-nextgen/releases)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-28f78d?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-38f5ff?style=flat-square)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-Linux%20%7C%20RPi%20%7C%20Windows%20%7C%20macOS-1e90ff?style=flat-square)](#3-step-by-step-installation-on-linux--armbian--raspberry-pi)
[![Companion Firmware](https://img.shields.io/badge/ESP32%20Firmware-FM--DX--Tuner%20v3.0.0-ffb703?style=flat-square)](https://github.com/MarselM90/FM-DX-Tuner/releases)

> Language / Limba: **English** | [Română](README.ro.md) · Downloads: **[GitHub Releases (`v0.6.0-beta.3`)](https://github.com/MarselM90/fm-dx-nextgen/releases/tag/v0.6.0-beta.3)** · Companion ESP32 Firmware: **[MarselM90/FM-DX-Tuner (`v3.0.0`)](https://github.com/MarselM90/FM-DX-Tuner)**

**FM-DX // NEXTGEN** is a fast, standalone, modern Cyber-SDR webserver for **FM DX (NXP TEF668x)** and **DAB+ (RTL-SDR / AbracaDABra)** radio reception directly in your browser on desktop or mobile. It is 100% **offline-first** (bundled local fonts, local Opus WASM audio decoder, local station logos, local TX database), plugin-free, and cross-platform (**Linux, Armbian, Raspberry Pi, LibreELEC, Windows, macOS**).

---

## Live Screenshots (TEF6686 Hardware Telemetry + Live DSP LAB + 48 kHz Opus Audio)

### DSP LAB Mode — Live PACS Auto-BW Sliders, Weak-Signal DSP, RF AGC, Noise Blanker & DX Profiles
![FM-DX NextGen DSP LAB](docs/screenshots/cockpit-dsp-lab.png)

### RF DX Mode — Carrier Offset, FM Deviation, Multipath & Dynamic IF Filter, Interactive HighCut/SoftMute & RDS Blocks
![FM-DX NextGen RF DX Hardware Telemetry](docs/screenshots/cockpit-rf-dx.png)

### Split View — TEF6686 Hardware Strip + 31-Band Audio RTA + Multipath/BW Trace + Stereo Phase
![FM-DX NextGen Split View](docs/screenshots/cockpit-split-view.png)

### Audio Analyzer Mode — Click-to-Switch Real 48 kHz Audio RTA / FFT Curve / Stereo Scope + Goniometer
![FM-DX NextGen Audio RTA and Stereo Phase Goniometer](docs/screenshots/cockpit-audio-rta.png)

---

## 1. What's New in `v0.6.0-beta.3` (Extreme DX & Live DSP LAB)

- **New 4th Telemetry View — `DSP LAB` (Live TEF668x Register Control):**
  - **`PACS AUTO-BW` Live Sliders** (debounced real-time control): `Adj Sens` (`500–1500`), `Low Sens` (`500–1500`), `Nominal BW` (`56–311 kHz`, 16-step TEF668x filter table), `Attack` (`100–400`), and `Mod Boost` (`400–1330`, `FM_Set_Bandwidth_Options` Cmd 86).
  - **`WEAK-SIGNAL DSP`:** instant pill switches for `SOFTMUTE` (`OFF 0 dB` / `6 dB` / `20 dB`), `HIGHCUT` (`AUTO` / `OFF 15k` / `4k` / `3k` / `2.2k`), `StHiBlend` (`ON` / `OFF`), plus automatic `/V205` lock/unlock for **`FIR / DeEmph / IIR` HighCut** and **`LowCut Fix`** (safely locked as `V205 ONLY` on `/V102` silicon and unlocked automatically when a `/V205` tuner is detected).
  - **`RF & RDS DX`:** `RF AGC` threshold (`92 / 89 / 87 / 84 dBµV` — works on **both `/V102` and `/V205`**), `Noise Blanker` (`OFF / LOW / STD / MAX`), `RDS First-PI` toggle + live `18-char RAW` frame status indicator, and one-click **`STD` / `URBAN` / `EXTREME`** DX presets.
- **Upgraded Main Cockpit Controls (Zero-Jitter Fixed Geometry):**
  - **Left RF Stack (`ANT` | `AGC` | `ATT`):** added a dedicated `AGC 92 / 89 / 87 / 84 dB` selector; `ATT` automatically disables as **`ATT (V205)`** on `/V102` chips (where NXP does not implement FM `Cmd 12`).
  - **Center DSP Bar:** added fixed-width **`NB`** (left-click `OFF/ON`, right-click cycles `OFF/LOW/STD/MAX`) and **`DX: STD / URBAN / EXTREME / CUSTOM`** controls that never shift neighboring widgets when changing labels.
  - **Clickable `RF DX` Cards:** `HIGHCUT DSP` and `SOFTMUTE` telemetry cards now feature interactive mode pills to cycle modes live.
- **Dynamic Hardware Silicon Identity Badge:** displays exact detected NXP chip & patch (e.g., **`TEF6686 · V102 · p2.24`** or **`TEF6686A · V205 · p5.14`**), falling back cleanly to `TEF6686 · HW LIVE` or `TEF6686 · STD` on older/stock firmwares.
- **Driver Hardening (`src/fm/tef-driver.js`):** full validation for extended v3 commands (`H`, `A`, `N`, `L`, `J*`), hardware-enforced tuning bounds (`65.0 MHz` floor on `/V102`, `64.0 MHz` on `/V205`), automatic **750 ms frequency confirmation revert** on rejected tunes, removal of legacy `F-1` startup command, and aligned `dBµV` conversion (`dBf - 11.25`).
- **Clean Repo Separation:** the companion ESP32 firmware now lives in its own dedicated GPL-3.0 fork at **[MarselM90/FM-DX-Tuner](https://github.com/MarselM90/FM-DX-Tuner)** (forked from `kkonradpl/FM-DX-Tuner`), keeping `fm-dx-nextgen` 100% pure webserver code.

### Core Platform Features
- **100% Real Hardware Telemetry (`RF DX` / `SPLIT VIEW`):** IF Carrier Offset, FM Modulation / Deviation (`0–100 kHz` + `75 kHz` guide + peak hold), true Live IF Bandwidth (`56–311 kHz`), split RF AGC (`IN` / `FB`), DSP Engine (`Stereo Blend %`, `HighCut %`, `SoftMute %`, `StHiBlend %`), 60s Multipath (WAM) + Dynamic IF Filter + RDS ERR trace, and 2-bit per-block RDS Block Errors (`A/B/C/D`).
- **3 Click-to-Switch Real 48 kHz Audio Visualizers:** `1/3 · RTA 31-BAND LED`, `2/3 · PRO FFT CURVE`, and `3/3 · STEREO SCOPE`, paired with a real **Stereo Phase Goniometer** and Pearson **Phase Correlation (`-1..+1`)**.
- **Live Audio Input Level & Hardware Mixer (`Admin -> 03 Audio & DAB+`):** 20 Hz L/R `dBFS` VU + `CLIP` LED, TEF668x Hardware Output (`Y0–Y100`), Digital Input Trim (`-12..+18 dB`) with soft limiter, and Linux ALSA Hardware Capture Mixer (`amixer`).
- **Wideband RF Spectrum + Thermal Waterfall**, **RDS AF / EON Matrix + DI LEDs**, **DAB+ Cockpit**, **Tune Password Lock**, **Visitor Time Limit**, **IP Banlist**, bilingual **EN / RO** UI, and **SIMPLE / PRO** mobile layout.

---

## 2. Hardware & Software Requirements

### Hardware
- **Computer / mini-PC / SBC:** Linux (Ubuntu, Debian, Armbian, LibreELEC), **Raspberry Pi** (3 / 4 / 5), Windows 10/11, or macOS.
- **NXP TEF668x FM tuner** (`TEF6686 /V102`, `TEF6686A /V205`, `TEF6687 /V205`, etc.) connected via USB (ESP32 / Arduino / STM32) or network `xdrd`.
- **Audio capture input** (USB sound card such as TI PCM2902, C-Media CM106, or Line-In) wired from your TEF668x audio output.
- *(Optional, for DAB+)* **RTL-SDR USB stick** (RTL2832U / R820T2 / Blog V3/V4) + **AbracaDABra (`--cli`)**.

### Software
- **Node.js 18 or newer** (**Node.js 20 LTS** or **22 LTS** recommended from https://nodejs.org).
- **FFmpeg** (low-latency Opus streaming and MP3 fallback; system `ffmpeg` recommended on Linux/RPi).
- On Linux: **`alsa-utils`** (`arecord` + `amixer`).

---

## 3. Step-by-Step Installation on Linux / Armbian / Raspberry Pi

1. **Install Git, Node.js, FFmpeg, and ALSA utilities:**
   ```bash
   sudo apt update
   sudo apt install -y git nodejs npm ffmpeg alsa-utils
   node -v
   ```
2. **Grant USB serial and audio permissions** *(if running as a non-root user)*:
   ```bash
   sudo usermod -aG dialout,audio $USER
   ```
   Log out and back in (or `sudo reboot`) so `/dev/ttyUSB0` permissions apply.
3. **If migrating from an older FM-DX Webserver on the same port (e.g., `8080`):**
   ```bash
   sudo systemctl disable --now fmdx.service
   ```
4. **Clone the repository (or extract the Release ZIP) and install dependencies:**
   ```bash
   git clone https://github.com/MarselM90/fm-dx-nextgen.git
   cd fm-dx-nextgen
   npm install --omit=dev
   ```
5. **Initial run & browser setup:**
   ```bash
   node index.js
   ```
   - Note the 8-character **SETUP PIN** printed in the terminal.
   - Open `http://<Linux-IP>:8090/` in your browser and complete the Setup Wizard.
6. **Permanent background auto-start (`systemd`):**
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
   Enable and start:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now fmdx-nextgen.service
   journalctl -u fmdx-nextgen.service -f
   ```
   *(When updating an existing installation: `git pull && sudo systemctl restart fmdx-nextgen.service`, then `Ctrl+F5` in your browser.)*

---

## 4. Step-by-Step Installation on Windows

1. **Install Node.js LTS** from https://nodejs.org (*Add to PATH* enabled) and your USB-Serial driver (**CP210x** or **CH340**).
2. **Download `FM-DX-NextGen-v0.6.0-beta.3.zip` from [Releases](https://github.com/MarselM90/fm-dx-nextgen/releases)** (or `git clone`), extract to `C:\fm-dx-nextgen\`, and run:
   ```powershell
   cd C:\fm-dx-nextgen
   npm install
   node .
   ```
3. Open **`http://localhost:8090/`** and enter the **SETUP PIN** printed in the console.

---

## 5. First-Time Setup, Admin Console & Local Logos

- **Setup Wizard:** auto-detects serial ports, audio devices, and RTL-SDR sticks; hashes Admin/Tune passwords strictly with `scrypt`.
- **Admin Console (5 Live Tabs):**
  - **01 Dashboard & Console:** live tuner/audio/DAB+ health & server log console.
  - **02 Tuner FM & Antennas:** serial / `xdrd`, band limits, de-emphasis, LevelOffset, up to 4 antennas.
  - **03 Audio & DAB+:** capture device, Opus bitrate (`128–510 kbps`), MP3 fallback, live `TEF668x Output (Y0–Y100)`, `Digital Input Trim`, Linux `ALSA Hardware Mixer`, and `AbracaDABra --cli`.
  - **04 Station, QTH & TX:** station identity, QTH coordinates, default UI language (`EN`/`RO`), local TX CSV/JSON import.
  - **05 Security & Users:** `LAN-only`, HTTP port, Visitor Time Limit, Tune Password Lock, connected clients, IP Banlist.
- **Local FM Station Logos:** place `.svg`, `.png`, or `.webp` files in `public/logos/custom/` (named by RDS PI code such as `EE01.svg`, `515A.png`, or station name).

---

## 6. Companion ESP32 Firmware (`FM-DX-Tuner v3.0.0`)

FM-DX NextGen works out of the box with any stock TEF668x / XDR-GTK firmware (`TEF6686 · STD`).  
To unlock automatic silicon & patch detection (`TEF6686 · V102 · p2.24` / `TEF6686A · V205 · p5.14`), live `K` hardware register telemetry, `18-char RAW RDS`, and full **`DSP LAB`** live register tuning, install our dedicated companion firmware fork:

- **Repository & Full Changelog:** **[https://github.com/MarselM90/FM-DX-Tuner](https://github.com/MarselM90/FM-DX-Tuner)** *(forked from [kkonradpl/FM-DX-Tuner](https://github.com/kkonradpl/FM-DX-Tuner))*
- **Pre-Compiled ESP32 Flash Package:** download **`FM-DX-Tuner-v3.0.0-ESP32.zip`** from **[FM-DX-Tuner Releases](https://github.com/MarselM90/FM-DX-Tuner/releases/tag/v3.0.0)**, connect the ESP32 via USB, and run `flash.bat` (Windows) or `./flash.sh` (Linux).

---

## 7. Quick Troubleshooting

| Issue | Likely Cause | Quick Fix |
| :--- | :--- | :--- |
| **`ATT` dropdown shows `ATT (V205)` and is disabled** | Tuner uses NXP **`/V102`** silicon (`FM_Set_Antenna` Cmd 12 only exists on `/V205`). | Expected hardware behavior. Use **`AGC 89 / 87 / 84 dB`** right next to it to prevent front-end overload on `/V102`. |
| **New `DSP LAB` / `DX` commands do nothing after updating files** | Old Node.js process is still running in RAM. | Restart the service (`sudo systemctl restart fmdx-nextgen.service`) and press **`Ctrl+F5`**. |
| **Audio too quiet on fixed-ADC USB sound cards (e.g., TI PCM2902)** | Card has no ALSA capture slider or `TEF Output` is below 100. | Open **Admin -> 03 Audio & DAB+ -> AUDIO INPUT LEVEL**, set **TEF668x Output** to **`100 (0.0 dB)`**, and raise **Digital Input Trim** (`+4..+8 dB`) until peaks sit around `-4..-1 dBFS`. |
| **Badge shows `TEF6686 · STD` instead of chip/patch** | Tuner runs stock firmware without `H` / `K` / `J` extensions. | Expected on stock firmware. Flash **[MarselM90/FM-DX-Tuner v3.0.0](https://github.com/MarselM90/FM-DX-Tuner/releases)** (Section 6) to unlock full hardware telemetry & `DSP LAB`. |
| **UI looks stale after updating CSS/JS** | Browser cache holds older assets. | Press **`Ctrl+F5`** (Hard Refresh). |

---

## License & Credits

- Licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [LICENSE](LICENSE).
- Third-party attributions (`wasm-audio-decoders`, SIL OFL 1.1 fonts, Konrad Kosmatka's `FM-DX-Tuner`) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
