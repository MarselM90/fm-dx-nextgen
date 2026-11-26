# FM-DX // NEXTGEN (`v0.6.0-beta.2`)

[![Release](https://img.shields.io/github/v/release/MarselM90/fm-dx-nextgen?include_prereleases&style=flat-square&color=00d4ff)](https://github.com/MarselM90/fm-dx-nextgen/releases)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-28f78d?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-38f5ff?style=flat-square)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-Linux%20%7C%20RPi%20%7C%20Windows%20%7C%20macOS-1e90ff?style=flat-square)](#3-step-by-step-installation-on-linux--armbian--raspberry-pi)
[![Tuner](https://img.shields.io/badge/Tuner-TEF6686%20%2B%20DAB%2B-ffb703?style=flat-square)](#1-key-features--whats-new-v060-beta2)

> Language / Limba: **English** | [Romana](README.ro.md) · Ready-to-run downloads & ESP32 firmware: **[GitHub Releases (`v0.6.0-beta.2`)](https://github.com/MarselM90/fm-dx-nextgen/releases/tag/v0.6.0-beta.2)**

**FM-DX // NEXTGEN** is a fast, standalone, modern Cyber-SDR webserver for **FM DX (NXP TEF6686)** and **DAB+ (RTL-SDR / AbracaDABra)** radio reception directly in your browser on desktop or mobile. It is 100% **offline-first** (bundled local fonts, local Opus WASM audio decoder, local station logos, local TX database), plugin-free, and cross-platform (**Linux, Armbian, Raspberry Pi, LibreELEC, Windows, macOS**).

---

## Live Screenshots (Real TEF6686 Hardware + 48 kHz Opus Audio)

### Split View — TEF6686 Hardware Strip + 31-Band Audio RTA + Multipath/BW Trace + Stereo Phase
![FM-DX NextGen Split View](docs/screenshots/cockpit-split-view.png)

### RF DX Mode — Carrier Offset, FM Deviation, Multipath & Dynamic IF Filter, DSP Engine & RDS Blocks
![FM-DX NextGen RF DX Hardware Telemetry](docs/screenshots/cockpit-rf-dx.png)

### Audio Analyzer Mode — Click-to-Switch Real 48 kHz Audio RTA / FFT Curve / Stereo Scope + Goniometer
![FM-DX NextGen Audio RTA and Stereo Phase Goniometer](docs/screenshots/cockpit-audio-rta.png)

---

## 1. Key Features & What's New (`v0.6.0-beta.2`)

- **100% Real `DX TELEMETRY & AUDIO ANALYZER` Panel (3 View Modes: `SPLIT VIEW`, `RF DX`, `AUDIO FFT`):**
  - Reads live hardware registers directly from NXP TEF6686 silicon (when paired with companion **[Konrad MOD v2](firmware/FM-DX-Tuner-Konrad-Mod-v2/)** firmware -> green **`100% REAL · TEF6686`** / **`KONRAD MOD · LIVE`** badge): **IF Carrier Offset** (`-12..+12 kHz`), **FM Modulation / Deviation** (`0..100 kHz` LED meter + `75 kHz` guide + peak hold), true **Live IF Bandwidth** (`56–311 kHz`), split **RF AGC** (`IN` / `FB`), **DSP Engine** (**Stereo Blend %**, **HighCut %**, **SoftMute %**, **StHiBlend %**), 60-second **Multipath (WAM) + Dynamic IF Filter + RDS ERR** trace, and real 2-bit per-block **RDS Block Errors (`A / B / C / D`)**.
  - 100% backward-compatible with stock TEF6686 / XDR-GTK firmwares (automatically falls back cleanly to **`TEF6686 · STD`** mode with zero fabricated data).
- **3 Click-to-Switch Real 48 kHz Audio Visualizers (click directly on the graph to cycle):**
  1. **`1/3 · RTA 31-BAND LED`** — 31 ISO 1/3-octave bands (`20 Hz – 16 kHz`), segmented broadcast LED columns + floating white peak-hold caps.
  2. **`2/3 · PRO FFT CURVE`** — high-resolution logarithmic FFT spectrum with white dotted peak envelope, `FM 15k` broadcast cutoff guide, and live dominant peak (`PK`) readout.
  3. **`3/3 · STEREO SCOPE`** — zero-crossing triggered real 48 kHz L/R stereo PCM oscilloscope (`L` cyan, `R` phosphor green) with `±1.0 CLIP` graticule.
  - Paired with a real **Stereo Phase Goniometer (`L/R/+M/-S`)** and true Pearson **Phase Correlation (`-1..+1`)** on both Opus and MP3 streams.
- **Live Audio Input Level & Hardware Mixer in `Admin -> 03 Audio & DAB+` (no `alsamixer` SSH needed):**
  - Real-time 20 Hz L/R mini VU-meter (`dBFS` readout + `CLIP` LED).
  - **TEF6686 Hardware Output (`Y0–Y100`, default `100` / `0.0 dB`)** — adjusts the TEF6686 DAC level live without restart.
  - **Digital Input Trim (`-12.0 .. +18.0 dB`)** applied live on PCM with broadcast soft-limiter anti-clipping (cross-platform; ideal for fixed-ADC USB cards like TI PCM2902, Windows, and macOS).
  - **Linux ALSA Hardware Capture Mixer (`amixer`)** — auto-detects `Capture Source` and `Capture Gain (%/dB)` on supported cards (e.g., C-Media CM106), applies live with zero audio drop, and auto-reapplies saved levels on every server startup/reboot.
- **Wideband RF Spectrum + Thermal Waterfall**, **RDS AF / EON Matrix + DI LEDs**, **DAB+ Cockpit**, **Tune Password Lock**, **Visitor Time Limit**, **IP Banlist**, bilingual **EN / RO** UI, and **SIMPLE / PRO** mobile layout.

---

## 2. Hardware & Software Requirements

### Hardware
- **Computer / mini-PC / SBC:** Linux (Ubuntu, Debian, Armbian, LibreELEC), **Raspberry Pi** (3 / 4 / 5), Windows 10/11, or macOS.
- **TEF6686 FM tuner** connected via USB (ESP32 / Arduino / STM32) or over the network via `xdrd`.
- **Audio capture input** (USB sound card such as TI PCM2902, C-Media CM106, or Line-In) wired from your TEF6686 audio output.
- *(Optional, for DAB+)* **RTL-SDR USB stick** (RTL2832U / R820T2 / Blog V3/V4) + **AbracaDABra (`--cli`)**.

### Software
- **Node.js 18 or newer** (**Node.js 20 LTS** or **22 LTS** recommended from https://nodejs.org).
- **FFmpeg** (for low-latency Opus streaming and MP3 fallback; `npm install` optionally fetches `ffmpeg-static`, and installing the system `ffmpeg` package is recommended on Linux/RPi).
- On Linux: **`alsa-utils`** (`arecord` + `amixer` for low-latency PCM capture and the built-in ALSA Hardware Capture Mixer).

---

## 3. Step-by-Step Installation on Linux / Armbian / Raspberry Pi

1. **Install Node.js, FFmpeg, and ALSA utilities:**
   ```bash
   sudo apt update
   sudo apt install -y git nodejs npm ffmpeg alsa-utils
   node -v
   ```
   *(Verify Node is `>= v18`; if your distro provides an older version, install Node 20 LTS from https://nodejs.org or NodeSource.)*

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
   - Open `http://<Linux-IP>:8090/` in your browser and complete the Setup Wizard (Section 5).

6. **Permanent background auto-start on boot / reboot (`systemd`):**
   After saving the Setup Wizard, stop the foreground process with `Ctrl+C` and create a service unit:
   ```bash
   sudo nano /etc/systemd/system/fmdx-nextgen.service
   ```
   Paste the following (adjust `User`, `WorkingDirectory`, and the `node` path from `which node`):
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
   *(On Raspberry Pi / Debian as a standard user, use e.g. `User=pi`, `WorkingDirectory=/home/pi/fm-dx-nextgen`, `ExecStart=/usr/bin/node /home/pi/fm-dx-nextgen/index.js`.)*

   Enable and start the service:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now fmdx-nextgen.service
   sudo systemctl status fmdx-nextgen.service
   ```
   View live logs anytime:
   ```bash
   journalctl -u fmdx-nextgen.service -f
   ```

---

## 4. Step-by-Step Installation on Windows

1. **Install Node.js LTS** from https://nodejs.org (keep *Add to PATH* enabled).
2. **USB-Serial driver (if no COM port appears in Device Manager):**
   - For **CP2102** ESP32 boards: download Silicon Labs `CP210x_Universal_Windows_Driver.zip`, extract it, right-click `silabser.inf` -> **Install**.
   - For **CH340** boards: install the WCH `CH341SER` driver.
3. **Download `FM-DX-NextGen-v0.6.0-beta.2.zip` from [Releases](https://github.com/MarselM90/fm-dx-nextgen/releases)** (or `git clone`), extract to `C:\fm-dx-nextgen\`, and install dependencies:
   ```powershell
   cd C:\fm-dx-nextgen
   npm install
   ```
   *(Optional global FFmpeg on Windows: `winget install Gyan.FFmpeg`, then reopen your terminal.)*
4. **Start the server:**
   ```powershell
   node .
   ```
5. Open **`http://localhost:8090/`** in your browser and enter the **SETUP PIN** shown in the console.

---

## 5. First-Time Setup & Admin Console

### 5.1. Setup Wizard (First Run)
1. Enter the **SETUP PIN** from the terminal and click **Verify PIN & Detect Hardware** — automatically detects serial ports, audio capture devices, and RTL-SDR USB sticks.
2. **Admin Password:** minimum 8 characters (stored strictly as a `scrypt` hash in `data/config.json`, never plaintext).
3. **Server Port:** default `8090` (any free port `1024–65535`, e.g., `8080` or `8095`).
4. **FM Tuner (TEF6686):** choose **Direct USB Serial**, select your port (`COMx` on Windows, `/dev/ttyUSB0` on Linux), and `115200 baud`.
5. **Audio Device:** pick the capture device wired to your TEF6686 (`hw:CODEC` / `hw:Device` on Linux, DirectShow name on Windows) and Opus bitrate **256–320 kbps**.
6. Click **Save Configuration & Launch FM-DX NextGen**.

### 5.2. Admin Console (5 Live Tabs)
Click **Admin** in the top-right corner and sign in:
- **01 Dashboard & Console:** live tuner/audio/DAB+ health, quick reconnect, and live server log console.
- **02 Tuner FM & Antennas:** serial / `xdrd` settings, band limits, de-emphasis, LevelOffset, and up to 4 antennas.
- **03 Audio & DAB+:**
  - Capture device, Opus bitrate (`128–510 kbps`), and MP3 HTTP fallback (`/api/audio/mp3`).
  - **AUDIO INPUT LEVEL & HARDWARE MIXER (LIVE):** adjust **TEF6686 Output (`Y0–Y100`)**, **Digital Input Trim (`-12 .. +18 dB`)**, and (on supported Linux cards) **ALSA Capture Source / Gain** live with zero audio drop while watching the real-time L/R `dBFS` meter (aim for **`-6 .. -1 dBFS`** peaks without lighting `CLIP`).
  - **DAB+ (`AbracaDABra --cli`)** configuration and engine start/stop/restart.
- **04 Station, QTH & TX:** station identity, QTH coordinates, default UI language (`EN`/`RO`), and local transmitter CSV/JSON import.
- **05 Security & Users:** `LAN-only`, HTTP port, **Visitor Time Limit**, **Tune Password Lock** (locks tuning/scanning while allowing free listening), connected clients, and **IP Banlist**.

### 5.3. Local FM Station Logos
1. Create `public/logos/custom/` (or 1-level country folders such as `RO/`, `DE/`, `SRB/`, `BUL/`, `HU/`).
2. Add `.svg`, `.png`, or `.webp` files (max 2 MB) named by **RDS PI code** (e.g., `EE00.svg`, `515A.png`) or station name (`EUROPAFM.png`).
3. Logos appear automatically on tune with no restart required.

---

## 6. Optional Companion ESP32 Firmware (`Konrad MOD v2` for `TEF6686 · HW`)

FM-DX NextGen works out of the box with any stock TEF6686 firmware (`TEF6686 · STD`). To unlock full hardware register telemetry (**`100% REAL · TEF6686`** / **`KONRAD MOD · LIVE`** — `IF Carrier Offset`, `FM Deviation` kHz, real `Live IF BW`, and `DSP Engine: Stereo Blend / HighCut / SoftMute / StHiBlend`), flash the companion **[Konrad MOD v2](firmware/FM-DX-Tuner-Konrad-Mod-v2/)** firmware onto your ESP32 (derived from Konrad Kosmatka's GPL-3.0 `FM-DX-Tuner`, 100% backward-compatible with `XDR-GTK`):

1. Download **`FM-DX-Tuner-Konrad-Mod-v2-ESP32.zip`** from **[Releases](https://github.com/MarselM90/fm-dx-nextgen/releases/tag/v0.6.0-beta.2)** and extract it.
2. Connect the ESP32 via USB and run **`flash.bat`** (Windows) or **`./flash.sh`** (Linux).
3. Enter the ESP32 COM port number.
4. Answer `n` to the BOOT-button prompt (if `Connecting.....` keeps waiting, hold the `BOOT` button on the ESP32 for 1–2 seconds until writing starts).
5. Once reconnected to the server, FM-DX NextGen detects the `K...` telemetry stream automatically and turns the badge green.

---

## 7. Mobile & External Internet Access

- **Local Wi-Fi / LAN:** open `http://<LAN-IP>:<port>/` on your phone — it automatically uses the clean **SIMPLE** mobile view (toggle **PRO / SIMPLE** anytime in the top bar).
- **Public Internet via Public IP:** uncheck **LAN-only safe mode** in `Admin -> 05 Security & Users`, create a TCP **Port Forwarding** rule in your router pointing to the server's LAN IP, and open the TCP port in your OS firewall (`sudo ufw allow 8090/tcp`).
- **Clean HTTPS with your own domain:** use **Cloudflare Tunnel** (zero open router ports) or **Caddy Reverse Proxy** (automatic Let's Encrypt SSL + `wss://` WebSockets).

---

## 8. Quick Troubleshooting

| Issue | Likely Cause | Quick Fix |
| :--- | :--- | :--- |
| **Audio too quiet on USB sound card (e.g., TI PCM2902)** | Card has a fixed hardware ADC (no ALSA capture slider) or `TEF Output` is below 100. | Open **Admin -> 03 Audio & DAB+ -> AUDIO INPUT LEVEL**, set **TEF6686 Output** to **`100 (0.0 dB)`**, and raise **Digital Input Trim** (`+4 .. +8 dB`) until peaks sit around `-4 .. -1 dBFS` with `CLIP` off. |
| **Serial port busy / `Access denied`** | Another process holds the port (`fmdx.service`, XDR-GTK) or missing Linux permissions. | Stop legacy server (`sudo systemctl disable --now fmdx.service`). On Linux add your user to `dialout` and reboot. |
| **No audio in browser** | Wrong capture device selected or ALSA capture muted. | In **Admin -> 03 Audio & DAB+**, click **Detect Audio Devices**, choose the right device, verify `Capture ON` in the **ALSA Hardware Mixer**, then press `Ctrl+F5` and **PLAY**. |
| **Badge shows `TEF6686 · STD` instead of `KONRAD MOD · LIVE`** | Tuner runs stock firmware without extended `K` telemetry. | Expected on stock firmware (base RF metrics & Audio FFT still work fully). Flash `Konrad MOD v2` (Section 6) to unlock full hardware telemetry. |
| **UI looks stale after updating files** | Browser cache holds older JS/CSS assets. | Press **`Ctrl+F5`** (Hard Refresh) in your browser. |

---

## License & Credits

- Licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [LICENSE](LICENSE).
- Third-party attributions (`wasm-audio-decoders`, SIL OFL 1.1 fonts, Konrad Kosmatka's `FM-DX-Tuner`, Espressif `esptool`) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
