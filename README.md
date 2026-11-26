# FM-DX // NEXTGEN (`v0.6.0-beta.2`) — Ghid Complet de Instalare și Utilizare

> Limbă / Language: **Română** | [English](README.md)

**FM-DX // NEXTGEN** este un webserver modern, rapid și independent pentru recepția radio **FM DX (TEF668x)** și **DAB+ (RTL-SDR / AbracaDABra)** direct din browser, pe PC sau telefon. Funcționează 100% **offline-first** (fonturi locale, decodor audio Opus WASM local, logo-uri locale, bază TX locală), fără plugin-uri externe și pe orice platformă (**Windows, Linux, Armbian, Raspberry Pi, LibreELEC, macOS**).

---

## 1. Noutăți și Funcții Principale (`v0.6.0-beta.2`)

- **Panou 100% real `DX TELEMETRY & AUDIO ANALYZER` (3 moduri: `SPLIT VIEW`, `RF DX`, `AUDIO FFT`):**
  - Citește direct datele hardware din registrii NXP TEF668x (cu firmware-ul companion **Konrad MOD v2** activ $\rightarrow$ badge verde **`TEF668x · HW`**): **IF Carrier Offset** (`-12..+12 kHz`), **FM Modulation / Deviation** (`0..100 kHz` + marcaj `75 kHz` + peak-hold), **Live IF Bandwidth** real (`56–311 kHz`), **RF AGC** separat pe `IN` / `FB`, **DSP Engine** (**Stereo Blend %**, **HighCut %**, **SoftMute %**, **StHiBlend %**), evoluție 60s **Multipath (WAM) + Dynamic IF Filter + RDS ERR** și erorile hardware pe fiecare bloc **RDS (`A / B / C / D`)**.
  - Compatibil 100% și cu firmware-uri TEF668x / XDR-GTK standard (comută automat curat în modul **`TEF668x · STD`** fără valori inventate).
- **3 stiluri interactive pentru analizorul Audio 48 kHz (Click-to-Switch direct pe grafic):**
  1. **`1/3 · RTA 31-BAND LED`** — 31 benzi ISO 1/3 octavă (`20 Hz – 16 kHz`), bare LED segmentate + peak-hold alb plutitor.
  2. **`2/3 · PRO FFT CURVE`** — curbă logaritmică fină cu anvelopă albă punctată de peak-hold, marcaj `FM 15k` și afișaj live al frecvenței dominante (`PK`).
  3. **`3/3 · STEREO SCOPE`** — osciloscop stereo real 48 kHz PCM declanșat pe zero-crossing (`L` cyan, `R` verde) cu grilă `±1.0 CLIP`.
  - Include și **Stereo Phase Goniometer (`L/R/+M/-S`)** + **Phase Correlation (`-1..+1`)** reale din fluxul stereo (Opus & MP3).
- **Audio Input Level & Hardware Mixer live din `Admin -> 03 Audio & DAB+` (fără `alsamixer` în consolă):**
  - Mini VU-meter L/R în timp real (20 Hz, `dBFS` + LED `CLIP`).
  - **TEF668x Hardware Output (`Y0–Y100`, implicit `100` / `0.0 dB`)** — reglaj direct pe DAC-ul tunerului.
  - **Digital Input Trim (`-12.0 .. +18.0 dB`)** aplicat live pe PCM cu soft-limiter anti-clipping (cross-platform, ideal pentru plăci USB cu ADC fix precum TI PCM2902 sau Windows).
  - **Linux ALSA Hardware Capture Mixer (`amixer`)** — detectează automat `Capture Source` și `Capture Gain (%/dB)` pe plăci compatibile (ex. C-Media CM106), aplică live fără întreruperea audio și reaplică automat setările la fiecare pornire/reboot.
- **Spectru RF Wideband + Thermal Waterfall**, matrice **RDS AF / EON + DI LEDs**, cockpit **DAB+**, **Tune Password Lock**, **Visitor Time Limit**, **IP Banlist** și interfață bilingvă **EN / RO** cu mod mobil **SIMPLU / PRO**.

---

## 2. Cerinte Hardware și Software

### Hardware
- **Calculator / mini-PC / TV-box:** Windows 10/11, Linux (Ubuntu, Debian, Armbian, LibreELEC) sau **Raspberry Pi** (3 / 4 / 5).
- **Tuner FM TEF668x** (TEF6686 v102/v205, TEF6687 v205 etc.) conectat prin USB (ESP32 / Arduino / STM32) sau în rețea prin `xdrd`.
- **Intrare audio** (placă de sunet USB precum TI PCM2902, C-Media CM106 sau Line-In) conectată la ieșirea audio a tunerului TEF668x.
- *(Opțional, pentru DAB+)* **Stick USB RTL-SDR** (RTL2832U / R820T2 / Blog V3/V4) + binar **AbracaDABra (`--cli`)**.

### Software
- **Node.js 18 sau mai nou** (recomandat **Node.js 20 LTS** sau **22 LTS** de pe https://nodejs.org).
- **FFmpeg** (pentru streaming Opus cu latență minimă și fallback MP3; `npm install` descarcă opțional `ffmpeg-static`, iar pe Linux/RPi recomandăm instalarea pachetului de sistem `ffmpeg`).
- Pe Linux: **`alsa-utils`** (`arecord` + `amixer` pentru captura PCM cu latență redusă și mixerul hardware ALSA).

---

## 3. Instalare pas cu pas pe Linux / Armbian / Raspberry Pi

1. **Instalează Node.js, FFmpeg și utilitarele ALSA:**
   ```bash
   sudo apt update
   sudo apt install -y nodejs npm ffmpeg alsa-utils
   node -v
   ```
   *(Verifică să ai cel puțin `v18.x`; dacă distribuția are o versiune mai veche, instalează Node 20 LTS de pe https://nodejs.org sau NodeSource.)*

2. **Acordă permisiuni pentru portul USB serial și audio** *(necesar când rulezi ca user normal, nu `root`)*:
   ```bash
   sudo usermod -aG dialout,audio $USER
   ```
   Fă **logout/login** sau `sudo reboot` ca permisiunile pe `/dev/ttyUSB0` să intre în vigoare.

3. **Dacă ai un webserver FM-DX vechi pe același port (ex. `8080`):**
   Oprește-l și dezactivează-l la boot înainte să pornești NextGen:
   ```bash
   sudo systemctl disable --now fmdx.service
   ```

4. **Copiază fișierele și instalează dependențele:**
   ```bash
   mkdir -p ~/fm-dx-nextgen
   # Copiază conținutul folderului FM-DX-NextGen-v0.6.0-beta.2 în ~/fm-dx-nextgen
   cd ~/fm-dx-nextgen
   npm install --omit=dev
   ```

5. **Prima pornire și configurare din browser:**
   ```bash
   node index.js
   ```
   - Notează codul **SETUP PIN** din 8 caractere afișat în terminal.
   - Deschide browserul la `http://<IP-Linux>:8090/` și parcurge Setup Wizard (secțiunea 5).

6. **Rulare permanentă automată la pornire / reboot (`systemd`):**
   După ce salvezi configurația în Setup Wizard, oprește procesul manual cu `Ctrl+C` și creează serviciul:
   ```bash
   sudo nano /etc/systemd/system/fmdx-nextgen.service
   ```
   Lipește conținutul (înlocuiește `pi` și `/home/pi` cu numele tău de utilizator Linux dacă diferă și verifică calea `node` cu `which node`):
   ```ini
   [Unit]
   Description=FM-DX NextGen Webserver (TEF668x HW Telemetry)
   After=network-online.target sound.target
   Wants=network-online.target

   [Service]
   Type=simple
   User=pi
   WorkingDirectory=/home/pi/fm-dx-nextgen
   Environment=NODE_ENV=production
   Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
   ExecStart=/usr/bin/node /home/pi/fm-dx-nextgen/index.js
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
   *(Notă: Pe distribuții embedded minimale care folosesc doar `root`, setează `User=root`, `WorkingDirectory=/root/fm-dx-nextgen` și `ExecStart=/usr/local/bin/node /root/fm-dx-nextgen/index.js`.)*

   Activează și pornește serviciul:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now fmdx-nextgen.service
   sudo systemctl status fmdx-nextgen.service
   ```
   Log live oricând:
   ```bash
   journalctl -u fmdx-nextgen.service -f
   ```

---

## 4. Instalare pas cu pas pe Windows

1. **Instalează Node.js LTS** de pe https://nodejs.org (lasă bifat *Add to PATH*).
2. **Driver USB-Serial (dacă portul COM nu apare în Device Manager):**
   - Pentru plăci ESP32 cu **CP2102**: descarcă driverul oficial Silicon Labs `CP210x_Universal_Windows_Driver.zip`, dezarhivează și fă click dreapta pe `silabser.inf` $\rightarrow$ **Install**.
   - Pentru plăci cu **CH340**: instalează driverul WCH `CH341SER`.
3. **Copiază folderul și instalează dependențele:**
   ```powershell
   cd C:\fm-dx-nextgen
   npm install
   ```
   *(Opțional, pentru `ffmpeg` global în Windows: `winget install Gyan.FFmpeg` și redeschide terminalul.)*
4. **Porneste serverul:**
   ```powershell
   node .
   ```
5. Deschide browserul la **`http://localhost:8090/`** și introdu codul **SETUP PIN** afișat în terminal.

---

## 5. Configurare Inițială și Panoul Admin

### 5.1. Setup Wizard (la prima pornire)
1. Introdu codul **SETUP PIN** și apasă **Verify PIN & Detect Hardware** — serverul detectează automat porturile seriale, plăcile audio și stick-urile RTL-SDR.
2. **Parola Admin:** minim 8 caractere (salvată exclusiv ca hash `scrypt` în `data/config.json`, niciodată în clar).
3. **Portul serverului:** implicit `8090` (poți alege orice port liber între `1024` și `65535`, ex. `8080` sau `8095`).
4. **Tuner FM (TEF668x):** selectează **Direct USB Serial**, portul detectat (`COMx` pe Windows, `/dev/ttyUSB0` pe Linux) și `115200 baud`.
5. **Placa Audio:** alege intrarea audio a tunerului (pe Linux ex. `hw:CODEC` sau `hw:Device`; pe Windows numele DirectShow) și bitrate Opus **256–320 kbps**.
6. Apasă **Save Configuration & Launch FM-DX NextGen**.

### 5.2. Consola Admin (5 taburi live)
Apasă **Admin** în dreapta-sus și autentifică-te:
- **01 Dashboard & Console:** status live tuner/audio/DAB+, reconectare rapida, log live server.
- **02 Tuner FM & Antennas:** port serial / `xdrd`, limite de bandă, de-emphasis, LevelOffset și până la 4 antene.
- **03 Audio & DAB+:**
  - Configurare placă de captură, bitrate Opus (`128–510 kbps`) și fallback MP3 HTTP (`/api/audio/mp3`).
  - **AUDIO INPUT LEVEL & HARDWARE MIXER (LIVE):** reglezi în timp real fără întrerupere **TEF668x Output (`Y0–Y100`)**, **Digital Input Trim (`-12 .. +18 dB`)** și (pe plăci Linux compatibile) **ALSA Capture Source / Gain**, privind direct barele live L/R `dBFS` (ținta ideală pe vârfuri: **`-6 .. -1 dBFS`** fără LED `CLIP`).
  - Configurare și pornire/oprire **DAB+ (`AbracaDABra --cli`)**.
- **04 Station, QTH & TX:** identitatea stației, coordonate QTH, limba implicită (`EN`/`RO`) și import bază locală emițătoare (CSV/JSON).
- **05 Security & Users:** `LAN-only`, port HTTP, **Visitor Time Limit**, **Tune Password Lock** (lacăt pentru acord/scanare cu ascultare liberă), lista clienți conectati și **IP Banlist**.

### 5.3. Logo-uri locale pentru posturi FM
1. Creează folderul `public/logos/custom/` (sau subfoldere de țară: `RO/`, `SRB/`, `BUL/`, `HU/`, `MD/` etc.).
2. Adaugă fișiere `.svg`, `.png` sau `.webp` (max. 2 MB) denumite după **codul PI RDS** (ex. `EE00.svg`, `515A.png`) sau numele stației (`EUROPAFM.png`).
3. Apar automat la recepție, fără restart.

---

## 6. Firmware Companion ESP32 (`Konrad MOD v2` — Opțional pentru `TEF668x · HW`)

FM-DX NextGen funcționează pe orice tuner TEF668x standard (`TEF668x · STD`), dar pentru a debloca telemetria hardware completă (**`TEF668x · HW`** — `IF Carrier Offset`, `FM Deviation` kHz, `Live IF BW` real și engine-ul `DSP: Stereo Blend / HighCut / SoftMute / StHiBlend`), poți scrie pe ESP32 firmware-ul nostru modificat **`Konrad MOD v2`** — bazat pe proiectul open-source [kkonradpl/FM-DX-Tuner](https://github.com/kkonradpl/FM-DX-Tuner) și extins pentru a trimite în timp real registrii hardware suplimentari către FM-DX NextGen (100% compatibil înapoi și cu `XDR-GTK`):

1. Conectează ESP32-ul pe USB la PC (cu Windows) și intră în folderul `Konrad MOD\build\`.
2. Rulează **`flash.bat`** (pe Windows) sau **`./flash.sh`** (pe Linux).
3. Alege numărul portului `COM` al plăcii.
4. La întrebarea despre butonul `BOOT`, apasă `n` (dacă rămâne la `Connecting.....`, ține apăsat butonul `BOOT` de pe ESP32 1–2 secunde până pornește scrierea).
5. La reconectarea tunerului pe server, FM-DX NextGen detectează automat linia `K...` și comută badge-ul pe verde (**`TEF668x · HW`**).

---

## 7. Acces de pe Telefon și din Internet

- **În rețeaua locală (Wi-Fi / LAN):** deschide `http://<IP-local>:<port>/` pe telefon; interfața pornește automat în modul compact **SIMPLU** (comutabil oricând cu **PRO**).
- **Din internet pe IP public:** debifează **LAN-only safe mode** în `Admin -> 05 Security & Users`, fă **Port Forwarding TCP** pe portul ales din router către IP-ul intern al serverului și permite portul în firewall (`sudo ufw allow 8090/tcp`).
- **HTTPS cu domeniu propriu:** recomandat **Cloudflare Tunnel** (fără porturi deschise în router) sau **Caddy Reverse Proxy** (certificat Let's Encrypt automat + suport WebSocket `wss://`).

---

## 8. Rezolvarea Rapidă a Problemelor Frecvente

| Problemă | Cauză probabilă | Rezolvare rapidă |
| :--- | :--- | :--- |
| **Audio prea încet pe placa USB (ex. TI PCM2902)** | Placa are ADC hardware fix fără mixer ALSA sau `TEF Output` e sub 100. | Deschide **Admin -> 03 Audio & DAB+ -> AUDIO INPUT LEVEL**, pune **TEF668x Output** la **`100 (0.0 dB)`** și urcă **Digital Input Trim** (`+4 .. +8 dB`) până când vârfurile stau la `-4 .. -1 dBFS` fără `CLIP`. |
| **Portul serial ocupat / `Access denied` / `Busy`** | Alt program ține portul (`fmdx.service`, XDR-GTK) sau lipsesc permisiuni. | Oprește vechiul server (`sudo systemctl disable --now fmdx.service`). Pe Linux adaugă userul în `dialout` și fă reboot. |
| **Lipsă sunet în browser** | Dispozitiv de captură greșit sau intrare ALSA pe Mute. | În **Admin -> 03 Audio & DAB+**, apasă **Detect Audio Devices**, alege placa corectă, verifică în **ALSA Hardware Mixer** că `Capture ON` este bifat, apoi `Ctrl+F5` și **PLAY**. |
| **`TEF668x · STD` în loc de `TEF668x · HW`** | Tunerul rulează firmware stock fără extensia de telemetrie `K`. | Normal pentru firmware stock (datele de bază și Audio FFT merg complet). Pentru `TEF668x · HW` scrie firmware-ul `Konrad MOD v2` (secțiunea 6). |
| **Interfața pare veche după update** | Cache-ul browserului păstrează vechiul JS/CSS. | Apasă **`Ctrl+F5`** (Hard Refresh) în browser. |