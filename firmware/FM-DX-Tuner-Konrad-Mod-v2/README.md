# FM-DX-Tuner — Konrad Mod v2 (`NextGen HW Telemetry`)

Modified fork of **Konrad Kosmatka's [FM-DX-Tuner](https://github.com/kkonradpl/FM-DX-Tuner)** (licensed under **GPL-3.0-or-later**) extending the TEF6686 serial protocol with 100% real hardware register telemetry while remaining fully backward-compatible with `XDR-GTK` and standard FM-DX webservers.

## Original Author & License
- **Upstream Author:** Konrad Kosmatka (`Copyright (C) 2023-2025 Konrad Kosmatka`)
- **License:** GNU General Public License v3.0 or later (see [LICENSE](LICENSE))
- **NextGen Telemetry Mod:** Marsel90 (2026)

## What Changed vs Upstream `FM-DX-Tuner`
1. **New Extended Hardware Telemetry Command & Stream (`K`):**
   - Emits `K<usn_01>,<wam_01>,<offset_01khz>,<bw_khz>,<mod_01>,<softmute_01>,<highcut_01>,<stereo_01>,<sthiblend_01>` at ~7.5 Hz (automatically paused during active FM band scans) and on explicit `K` request.
   - Reads directly from NXP TEF6686 registers:
     - `FM_Get_Quality_Status` (`cmd 128`): USN (`0..1000`), WAM (`0..1000`), signed IF Carrier Offset (`-1200..+1200`, 0.1 kHz), real IF Bandwidth (`56..311` kHz), FM Modulation (`0..2000`, where `1000 = 100% = 75 kHz`).
     - `FM_Get_Processing_Status` (`cmd 134`): SoftMute (`0..1000`), HighCut (`0..1000`), Stereo attenuation (`0..1000`), Stereo Hi-Blend (`0..1000`).
2. **Real Dynamic IF Bandwidth in `S` line:**
   - Field 4 of the standard `S` line reports the true active IF filter bandwidth in kHz (`56..311`) instead of `-1`.
3. **Scan-safe `U` (RF AGC) & `K` guards:**
   - Both `cbAgcRead` (`U`) and `cbTelemetryRead` (`K`) skip cleanly during wideband spectrum scans so scan responses are never interleaved.

## Build Target
- **Board FQBN:** `esp32:esp32:esp32doit-devkit-v1`
- **Arduino-ESP32 Core:** `esp32:esp32@3.3.12`
- **Prebuilt ready-to-flash package:** download `FM-DX-Tuner-Konrad-Mod-v2-ESP32.zip` from the [GitHub Releases](../../releases) page and run `flash.bat` (Windows) or `./flash.sh` (Linux).
