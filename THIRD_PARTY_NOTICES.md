# Third-Party Notices & Attributions

FM-DX // NEXTGEN (`v0.6.0-beta.2`) is licensed under the **GNU General Public License v3.0 (GPL-3.0)** (see `LICENSE`).
This repository bundles or builds upon the following open-source projects, whose original licenses and copyright notices are preserved:

---

## 1. `public/js/opus-decoder.min.js` — `wasm-audio-decoders`
- **Project:** https://github.com/eshaz/wasm-audio-decoders
- **Copyright:** Copyright (c) 2021-2025 Ethan Halsall
- **License:** MIT License (with embedded `libopus` under the BSD 3-Clause License — Copyright 2001-2023 Xiph.Org, Skype Limited, Octasic, Jean-Marc Valin, Timothy B. Terriberry, CSIRO, Gregory Maxwell, Mark Borgerding, Erik de Castro Lopo).

```text
MIT License

Copyright (c) 2021-2025 Ethan Halsall

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. `public/fonts/*.woff2` — Self-Hosted Offline Fonts
All bundled `.woff2` fonts are licensed under the **SIL Open Font License 1.1 (OFL-1.1)** (see `public/fonts/OFL-NOTICE.txt`):
- **Orbitron** (SIL OFL 1.1)
- **Rajdhani** (SIL OFL 1.1)
- **JetBrains Mono** (SIL OFL 1.1)
- **Chakra Petch** (SIL OFL 1.1)
- **Exo 2** (SIL OFL 1.1)

---

## 3. `firmware/FM-DX-Tuner-Konrad-Mod-v2/` — Companion ESP32 TEF6686 Firmware
- **Upstream Project:** `FM-DX-Tuner` by **Konrad Kosmatka** (https://github.com/kkonradpl/FM-DX-Tuner)
- **Copyright:** Copyright (C) 2023-2025 Konrad Kosmatka (with extended `K` hardware telemetry modifications for FM-DX NextGen by Marsel90, 2026)
- **License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`, see `firmware/FM-DX-Tuner-Konrad-Mod-v2/LICENSE`).

---

## 4. Runtime npm Dependencies (installed via `npm install`, not bundled in Git)
- `ws` — MIT License
- `serialport` (optional) — MIT License
- `@barteqcz/rdsparser` (optional) — MIT License
- `ffmpeg-static` (optional) — installs prebuilt FFmpeg binaries subject to FFmpeg's GPL/LGPL terms

## 5. Release Asset Utility (`esptool.exe` in ESP32 flash ZIP)
- **Project:** Espressif `esptool` (https://github.com/espressif/esptool)
- **License:** GNU General Public License v2.0 or later (`GPL-2.0-or-later`)
