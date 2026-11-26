'use strict';

/**
 * Cross-platform hardware and binary discovery (Windows, Raspberry Pi, Linux, LibreELEC, macOS).
 * Zero hardcoded user paths; all subprocess calls use execFile with fixed argument arrays (no shell).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PLATFORM = process.platform;
const ARCH = process.arch;
const IS_WIN = PLATFORM === 'win32';
const IS_LINUX = PLATFORM === 'linux';
const IS_MAC = PLATFORM === 'darwin';

// Known RTL-SDR USB VID:PID pairs supported by librtlsdr / AbracaDABra
const KNOWN_RTLSDR_IDS = new Set([
    '0bda:2831', '0bda:2832', '0bda:2838',
    '15f4:0131', '15f4:0135',
    '0ccd:00a9', '0ccd:00b3', '0ccd:00b4', '0ccd:00b5', '0ccd:00b7', '0ccd:00b8',
    '0ccd:00b9', '0ccd:00c0', '0ccd:00c6', '0ccd:00d3', '0ccd:00d7', '0ccd:00e0',
    '1f4d:a803', '1f4d:b803', '1f4d:c803', '1f4d:d286', '1f4d:d803', '1f4d:e803',
    '1b80:d393', '1b80:d394', '1b80:d395', '1b80:d396', '1b80:d397', '1b80:d398',
    '1b80:d39d', '1b80:d3a4', '1b80:d3a8', '1b80:d3af', '1b80:d3b0',
    '1d19:1101', '1d19:1102', '1d19:1103', '1d19:1104',
    '0413:6680', '0413:6f0f', '0458:707f',
    '185b:0620', '185b:0650', '185b:0680'
]);

function execFileSafe(bin, args, timeoutMs = 4000) {
    return new Promise((resolve) => {
        try {
            execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
                resolve({
                    ok: !err,
                    code: err && typeof err.code === 'number' ? err.code : 0,
                    stdout: String(stdout || ''),
                    stderr: String(stderr || ''),
                    error: err ? err.message : ''
                });
            });
        } catch (err) {
            resolve({ ok: false, code: -1, stdout: '', stderr: '', error: err.message });
        }
    });
}

function isExecutableFile(filePath) {
    try {
        if (!filePath || !fs.existsSync(filePath)) return false;
        const st = fs.statSync(filePath);
        if (!st.isFile()) return false;
        if (!IS_WIN) {
            fs.accessSync(filePath, fs.constants.X_OK);
        }
        return true;
    } catch (e) {
        return false;
    }
}

function searchInPath(name) {
    const rawPath = process.env.PATH || '';
    const dirs = rawPath.split(path.delimiter).filter(Boolean);
    const exts = IS_WIN ? ['.exe', '.cmd', '.bat', '.com', ''] : [''];

    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = path.join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
            if (isExecutableFile(candidate)) return candidate;
        }
    }
    return '';
}

function resolveToolBinary(baseDir, toolBaseName) {
    const localName = IS_WIN ? `${toolBaseName}.exe` : toolBaseName;
    const localCand = path.join(baseDir, 'bin', localName);
    if (isExecutableFile(localCand)) return { path: localCand, source: 'local-bin' };

    if (IS_LINUX) {
        const linuxDirs = ['/opt/bin', '/storage/.opt/bin', '/usr/local/bin', '/usr/bin', '/bin'];
        for (const d of linuxDirs) {
            const cand = path.join(d, toolBaseName);
            if (isExecutableFile(cand)) return { path: cand, source: 'system' };
        }
    }

    const inPath = searchInPath(toolBaseName);
    if (inPath) return { path: inPath, source: 'system-path' };

    return { path: '', source: 'missing' };
}

function resolveFfmpegBinary(baseDir) {
    const found = resolveToolBinary(baseDir, 'ffmpeg');
    if (found.path) return found;

    // Bundled optional npm dependency: ffmpeg-static
    try {
        const staticPath = require('ffmpeg-static');
        if (staticPath && isExecutableFile(staticPath)) {
            return { path: staticPath, source: 'ffmpeg-static' };
        }
    } catch (e) {}

    return { path: '', source: 'missing' };
}

function resolveArecordBinary() {
    if (!IS_LINUX) return { path: '', source: 'not-linux' };
    const linuxDirs = ['/opt/bin', '/storage/.opt/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    for (const d of linuxDirs) {
        const cand = path.join(d, 'arecord');
        if (isExecutableFile(cand)) return { path: cand, source: 'system' };
    }
    const inPath = searchInPath('arecord');
    if (inPath) return { path: inPath, source: 'system-path' };
    return { path: '', source: 'missing' };
}

function resolveAmixerBinary() {
    if (!IS_LINUX) return { path: '', source: 'not-linux' };
    const linuxDirs = ['/opt/bin', '/storage/.opt/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    for (const d of linuxDirs) {
        const cand = path.join(d, 'amixer');
        if (isExecutableFile(cand)) return { path: cand, source: 'system' };
    }
    const inPath = searchInPath('amixer');
    if (inPath) return { path: inPath, source: 'system-path' };
    return { path: '', source: 'missing' };
}

function resolveRtlBiastBinary(baseDir) {
    return resolveToolBinary(baseDir, 'rtl_biast');
}

function resolveRtlTestBinary(baseDir) {
    return resolveToolBinary(baseDir, 'rtl_test');
}

function resolveAudioResetHook() {
    if (!IS_LINUX) return { path: '', source: 'not-linux' };
    const candidates = [];
    if (process.env.AUDIO_RESET_HOOK && typeof process.env.AUDIO_RESET_HOOK === 'string') {
        candidates.push({ path: process.env.AUDIO_RESET_HOOK.trim(), source: 'env' });
    }
    candidates.push(
        { path: '/opt/bin/reset_usb_codec', source: 'system-hook' },
        { path: '/storage/.opt/bin/reset_usb_codec', source: 'system-hook' }
    );
    for (const c of candidates) {
        if (isExecutableFile(c.path)) return c;
    }
    return { path: '', source: 'none' };
}

function resolvePythonBinary() {
    if (!IS_LINUX) return { path: '', source: 'not-linux' };
    const linuxDirs = ['/opt/bin', '/storage/.opt/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    for (const d of linuxDirs) {
        const cand = path.join(d, 'python3');
        if (isExecutableFile(cand)) return { path: cand, source: 'system' };
    }
    const inPath = searchInPath('python3');
    if (inPath) return { path: inPath, source: 'system-path' };
    return { path: '', source: 'missing' };
}

function resolveAbracaBinary(baseDir, customPath = '') {
    const candidates = [];
    if (customPath && typeof customPath === 'string') {
        candidates.push({ path: customPath.trim(), source: 'config' });
    }
    if (process.env.ABRACADABRA_BIN) {
        candidates.push({ path: process.env.ABRACADABRA_BIN.trim(), source: 'env' });
    }

    const binRoot = path.join(baseDir, 'bin', 'abracadabra');
    if (IS_WIN) {
        candidates.push(
            { path: path.join(binRoot, 'AbracaDABra.com'), source: 'local-bin' },
            { path: path.join(binRoot, 'AbracaDABra.exe'), source: 'local-bin' },
            { path: path.join(baseDir, 'bin', 'AbracaDABra.com'), source: 'local-bin' },
            { path: path.join(baseDir, 'bin', 'AbracaDABra.exe'), source: 'local-bin' }
        );
    } else {
        candidates.push(
            { path: path.join(binRoot, 'run_abracadabra.sh'), source: 'local-bin' },
            { path: path.join(binRoot, 'AppRun'), source: 'local-bin' },
            { path: path.join(binRoot, 'usr', 'bin', 'AbracaDABra'), source: 'local-bin' },
            { path: path.join(binRoot, 'AbracaDABra'), source: 'local-bin' },
            { path: path.join(baseDir, 'bin', 'AbracaDABra'), source: 'local-bin' },
            { path: '/usr/local/bin/AbracaDABra', source: 'system' },
            { path: '/usr/bin/AbracaDABra', source: 'system' }
        );
    }

    for (const c of candidates) {
        if (isExecutableFile(c.path)) return c;
    }

    const inPath = searchInPath(IS_WIN ? 'AbracaDABra.com' : 'AbracaDABra') || (IS_WIN ? searchInPath('AbracaDABra') : '');
    if (inPath) return { path: inPath, source: 'system-path' };

    return { path: '', source: 'missing' };
}

async function listSerialPorts() {
    try {
        const { SerialPort } = require('serialport');
        if (SerialPort && typeof SerialPort.list === 'function') {
            const list = await SerialPort.list();
            if (Array.isArray(list) && list.length > 0) {
                return list.map((p) => ({
                    path: String(p.path || ''),
                    friendlyName: String(p.friendlyName || p.manufacturer || p.pnpId || '').trim(),
                    vendorId: String(p.vendorId || ''),
                    productId: String(p.productId || '')
                })).filter((p) => p.path);
            }
        }
    } catch (e) {}

    if (IS_WIN) {
        const psScript = [
            '$out = @();',
            'try {',
            '  $ports = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "\\(COM\\d+\\)" };',
            '  foreach ($p in $ports) {',
            '    if ($p.Name -match "\\((COM\\d+)\\)") {',
            '      $out += [pscustomobject]@{ path = $Matches[1]; friendlyName = $p.Name }',
            '    }',
            '  }',
            '} catch {}',
            'if ($out.Count -eq 0) {',
            '  try {',
            '    $reg = Get-ItemProperty "HKLM:\\HARDWARE\\DEVICEMAP\\SERIALCOMM" -ErrorAction SilentlyContinue;',
            '    if ($reg) {',
            '      $reg.PSObject.Properties | Where-Object { $_.Name -notlike "PS*" } | ForEach-Object {',
            '        $out += [pscustomobject]@{ path = [string]$_.Value; friendlyName = [string]$_.Name }',
            '      }',
            '    }',
            '  } catch {}',
            '}',
            '$out | ConvertTo-Json -Compress'
        ].join(' ');
        const res = await execFileSafe('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], 5000);
        if (res.ok && res.stdout.trim()) {
            try {
                const parsed = JSON.parse(res.stdout.trim());
                const arr = Array.isArray(parsed) ? parsed : [parsed];
                return arr
                    .filter((item) => item && /^COM\d{1,3}$/i.test(String(item.path || '')))
                    .map((item) => ({
                        path: String(item.path).toUpperCase(),
                        friendlyName: String(item.friendlyName || item.path).trim(),
                        vendorId: '',
                        productId: ''
                    }));
            } catch (e) {}
        }
        return [];
    }

    if (IS_LINUX || IS_MAC) {
        const found = [];
        try {
            const devEntries = fs.readdirSync('/dev');
            const pattern = IS_MAC ? /^(cu|tty)\.(usb|SLAB|wch|usbserial|usbmodem)/i : /^tty(USB|ACM)\d+$/;
            for (const entry of devEntries.sort()) {
                if (pattern.test(entry)) {
                    found.push({
                        path: `/dev/${entry}`,
                        friendlyName: `/dev/${entry}`,
                        vendorId: '',
                        productId: ''
                    });
                }
            }
        } catch (e) {}
        return found;
    }

    return [];
}

async function listAudioDevices(baseDir) {
    const devices = [];

    if (IS_LINUX) {
        const seen = new Set();
        const arec = resolveArecordBinary();
        if (arec.path) {
            const res = await execFileSafe(arec.path, ['-l'], 4000);
            const lines = `${res.stdout}\n${res.stderr}`.split(/\r?\n/);
            for (const line of lines) {
                const m = line.match(/^card\s+(\d+):\s+([^\s\[]+)\s+\[([^\]]+)\],\s+device\s+(\d+):\s+(.+)$/i);
                if (m) {
                    const cardAlias = m[2].trim();
                    const cardDesc = m[3].trim();
                    const devNum = m[4].trim();
                    const devDesc = m[5].trim();
                    const id = devNum === '0' ? `hw:${cardAlias}` : `hw:${cardAlias},${devNum}`;
                    if (!seen.has(id)) {
                        seen.add(id);
                        devices.push({
                            id,
                            name: `${id} — ${cardDesc} (${devDesc})`,
                            driver: 'alsa'
                        });
                    }
                }
            }
        }
        if (devices.length === 0) {
            try {
                const raw = fs.readFileSync('/proc/asound/cards', 'utf8');
                const lines = raw.split(/\r?\n/);
                for (const line of lines) {
                    const m = line.match(/^\s*(\d+)\s+\[([^\]]+)\]:\s*(.+)$/);
                    if (m) {
                        const cardId = m[2].trim();
                        const desc = m[3].trim();
                        const id = `hw:${cardId}`;
                        if (!seen.has(id)) {
                            seen.add(id);
                            devices.push({
                                id,
                                name: `${id} — ${desc}`,
                                driver: 'alsa'
                            });
                        }
                    }
                }
            } catch (e) {}
        }
        return devices;
    }

    const ff = resolveFfmpegBinary(baseDir);
    if (IS_WIN) {
        if (ff.path) {
            const res = await execFileSafe(ff.path, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 5000);
            const text = `${res.stdout}\n${res.stderr}`;
            let inAudioSection = false;
            const seen = new Set();
            for (const line of text.split(/\r?\n/)) {
                if (/DirectShow audio devices/i.test(line)) {
                    inAudioSection = true;
                    continue;
                }
                if (/DirectShow video devices/i.test(line)) {
                    inAudioSection = false;
                    continue;
                }
                const isAudioLine = inAudioSection || /\(audio\)\s*$/i.test(line);
                if (!isAudioLine) continue;
                if (/Alternative name/i.test(line)) continue;
                const m = line.match(/\[dshow[^\]]*\]\s+"([^"]+)"/);
                if (m && m[1] && !seen.has(m[1])) {
                    seen.add(m[1]);
                    devices.push({ id: m[1], name: m[1], driver: 'dshow' });
                }
            }
        }
        return devices;
    }

    if (IS_MAC && ff.path) {
        const res = await execFileSafe(ff.path, ['-hide_banner', '-list_devices', 'true', '-f', 'avfoundation', '-i', ''], 5000);
        const text = `${res.stdout}\n${res.stderr}`;
        let inAudio = false;
        for (const line of text.split(/\r?\n/)) {
            if (/AVFoundation audio devices/i.test(line)) { inAudio = true; continue; }
            if (!inAudio) continue;
            const m = line.match(/\[AVFoundation[^\]]*\]\s+\[(\d+)\]\s+(.+)$/);
            if (m) {
                devices.push({ id: `:${m[1]}`, name: `[${m[1]}] ${m[2].trim()}`, driver: 'avfoundation' });
            }
        }
    }

    return devices;
}

function readSysFile(p) {
    try {
        return fs.readFileSync(p, 'utf8').trim();
    } catch (e) {
        return '';
    }
}

async function listRtlSdrDevices() {
    const found = [];

    if (IS_LINUX) {
        try {
            const usbDir = '/sys/bus/usb/devices';
            if (fs.existsSync(usbDir)) {
                const entries = fs.readdirSync(usbDir).sort();
                let idx = 0;
                for (const entry of entries) {
                    if (entry.includes(':')) continue;
                    const devPath = path.join(usbDir, entry);
                    const vid = readSysFile(path.join(devPath, 'idVendor')).toLowerCase();
                    const pid = readSysFile(path.join(devPath, 'idProduct')).toLowerCase();
                    if (!KNOWN_RTLSDR_IDS.has(`${vid}:${pid}`)) continue;
                    const manufacturer = readSysFile(path.join(devPath, 'manufacturer')) || 'RTL-SDR';
                    const product = readSysFile(path.join(devPath, 'product')) || `RTL2832U (${pid})`;
                    const serial = readSysFile(path.join(devPath, 'serial')) || '';
                    const busnum = readSysFile(path.join(devPath, 'busnum')) || '';
                    const devnum = readSysFile(path.join(devPath, 'devnum')) || '';
                    const abracaId = serial ? `${manufacturer} | ${product} | SN: ${serial}` : '';
                    found.push({
                        index: idx++,
                        vid,
                        pid,
                        busnum,
                        devnum,
                        manufacturer,
                        product,
                        serial,
                        abracaId,
                        label: `#${idx} · ${manufacturer} · ${product}${serial ? ` (SN: ${serial})` : ''}`
                    });
                }
            }
        } catch (e) {}
        return found;
    }

    if (IS_WIN) {
        const ps = [
            'Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |',
            'Where-Object { $_.DeviceID -match "VID_([0-9A-F]{4})&PID_([0-9A-F]{4})" } |',
            'Select-Object Name, DeviceID | ConvertTo-Json -Compress'
        ].join(' ');
        const res = await execFileSafe('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 5000);
        if (res.ok && res.stdout.trim()) {
            try {
                const parsed = JSON.parse(res.stdout.trim());
                const arr = Array.isArray(parsed) ? parsed : [parsed];
                let idx = 0;
                const seen = new Set();
                for (const item of arr) {
                    if (!item || !item.DeviceID) continue;
                    const m = String(item.DeviceID).match(/VID_([0-9A-F]{4})&PID_([0-9A-F]{4})(?:\\([^\\]+))?/i);
                    if (!m) continue;
                    const vid = m[1].toLowerCase();
                    const pid = m[2].toLowerCase();
                    if (!KNOWN_RTLSDR_IDS.has(`${vid}:${pid}`)) continue;
                    const serial = m[3] ? m[3].trim() : '';
                    const dedup = `${vid}:${pid}:${serial}`;
                    if (seen.has(dedup)) continue;
                    seen.add(dedup);
                    found.push({
                        index: idx++,
                        vid,
                        pid,
                        manufacturer: 'USB',
                        product: String(item.Name || `RTL-SDR (${vid}:${pid})`),
                        serial,
                        abracaId: serial,
                        label: `#${idx} · ${item.Name || `RTL-SDR (${vid}:${pid})`}${serial ? ` (ID: ${serial})` : ''}`
                    });
                }
            } catch (e) {}
        }
    }

    return found;
}

function getLocalLanAddresses() {
    const ips = [];
    const nets = os.networkInterfaces();
    for (const ifaces of Object.values(nets)) {
        if (!Array.isArray(ifaces)) continue;
        for (const info of ifaces) {
            if (!info || info.internal || info.family !== 'IPv4') continue;
            ips.push(info.address);
        }
    }
    return ips;
}

module.exports = {
    PLATFORM,
    ARCH,
    IS_WIN,
    IS_LINUX,
    IS_MAC,
    KNOWN_RTLSDR_IDS,
    execFileSafe,
    isExecutableFile,
    resolveFfmpegBinary,
    resolveArecordBinary,
    resolveAmixerBinary,
    resolveAudioResetHook,
    resolvePythonBinary,
    resolveRtlBiastBinary,
    resolveRtlTestBinary,
    resolveAbracaBinary,
    listSerialPorts,
    listAudioDevices,
    listRtlSdrDevices,
    getLocalLanAddresses
};
