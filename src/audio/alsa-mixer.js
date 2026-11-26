'use strict';

/**
 * Safe Linux ALSA Hardware Capture Mixer controller via amixer (zero shell execution).
 * Automatically detects capture volume/switch controls and capture source enums on the
 * configured ALSA sound card (e.g. C-Media CM106, USB Audio) and cleanly reports fixed-ADC
 * cards (e.g. TI PCM2902) or non-Linux hosts without faking controls.
 */

const { execFile } = require('child_process');
const platform = require('../core/platform');

const SAFE_CARD_RE = /^[a-zA-Z0-9_.-]{1,48}$/;

function execAmixer(amixerPath, args, timeoutMs = 3500) {
    return new Promise((resolve) => {
        try {
            execFile(amixerPath, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
                resolve({
                    ok: !err,
                    stdout: String(stdout || ''),
                    stderr: String(stderr || ''),
                    error: err ? err.message : ''
                });
            });
        } catch (err) {
            resolve({ ok: false, stdout: '', stderr: '', error: err.message });
        }
    });
}

function extractAlsaCard(deviceName) {
    const raw = String(deviceName || '').trim();
    if (!raw) return '';

    // Patterns like "sysdefault:CARD=Device", "front:CARD=CODEC,DEV=0"
    const cardEq = raw.match(/CARD=([a-zA-Z0-9_.-]+)/i);
    if (cardEq && SAFE_CARD_RE.test(cardEq[1])) {
        return cardEq[1];
    }

    // Patterns like "hw:Device", "plughw:CODEC,0", "hw:1,0", "dsnoop:2,0"
    const colonMatch = raw.match(/^[a-zA-Z0-9_.-]+:([a-zA-Z0-9_.-]+)(?:,\d+)?$/);
    if (colonMatch && SAFE_CARD_RE.test(colonMatch[1])) {
        return colonMatch[1];
    }

    if (raw === 'default') return '0';
    return '';
}

function parseScontents(text) {
    const controls = [];
    const sources = [];
    const blocks = String(text || '').split(/(?=^Simple mixer control )/m);

    for (const block of blocks) {
        const hdr = block.match(/^Simple mixer control '([^']+)',(\d+)/);
        if (!hdr) continue;
        const name = hdr[1];
        const index = parseInt(hdr[2], 10) || 0;

        const capMatch = block.match(/^\s*Capabilities:\s*(.+)$/m);
        const caps = capMatch ? capMatch[1].trim().split(/\s+/) : [];
        const hasCvol = caps.includes('cvolume') || caps.includes('cvolume-joined') || (caps.includes('volume') && /Capture\s+\d+/.test(block));
        const hasCsw = caps.includes('cswitch') || caps.includes('cswitch-joined');
        const hasEnum = caps.includes('enum') || caps.includes('cenum');

        if (hasEnum && (/capture|source|input|mux/i.test(name) || caps.includes('cenum'))) {
            const itemsMatch = block.match(/^\s*Items:\s*(.+)$/m);
            const item0Match = block.match(/^\s*Item0:\s*'([^']*)'/m);
            const items = [];
            if (itemsMatch) {
                for (const m of itemsMatch[1].matchAll(/'([^']+)'/g)) {
                    items.push(m[1]);
                }
            }
            if (items.length > 0) {
                sources.push({
                    name,
                    index,
                    items,
                    activeItem: item0Match ? item0Match[1] : items[0]
                });
            }
            continue;
        }

        if (hasCvol || hasCsw) {
            let percent = null;
            let db = '';
            let captureOn = true;

            const capLines = block.split(/\r?\n/).filter((l) => /\bCapture\b/.test(l) && !/^\s*(Capture channels|Limits):/i.test(l));
            for (const line of capLines) {
                const afterCap = line.slice(line.indexOf('Capture'));
                const pctM = afterCap.match(/\[(\d{1,3})%\]/);
                if (pctM && percent === null) {
                    percent = Math.max(0, Math.min(100, parseInt(pctM[1], 10)));
                }
                const dbM = afterCap.match(/\[([+-]?\d+(?:\.\d+)?dB)\]/i);
                if (dbM && !db) {
                    db = dbM[1];
                }
                if (/\[off\]/i.test(afterCap)) {
                    captureOn = false;
                }
            }

            controls.push({
                name,
                index,
                hasVolume: hasCvol,
                hasSwitch: hasCsw,
                percent: percent !== null ? percent : 0,
                db,
                captureOn
            });
        }
    }

    return { controls, sources };
}

async function inspectCard(deviceName) {
    if (!platform.IS_LINUX) {
        return { supported: false, reason: 'not-linux', card: '', hasHardwareCapture: false, controls: [], sources: [] };
    }
    const amixer = platform.resolveAmixerBinary();
    if (!amixer.path) {
        return { supported: false, reason: 'amixer-missing', card: '', hasHardwareCapture: false, controls: [], sources: [] };
    }
    const card = extractAlsaCard(deviceName);
    if (!card) {
        return { supported: false, reason: 'no-alsa-card', card: '', hasHardwareCapture: false, controls: [], sources: [] };
    }

    const res = await execAmixer(amixer.path, ['-c', card, 'scontents']);
    if (!res.ok) {
        return {
            supported: true,
            reason: 'amixer-error',
            error: (res.stderr || res.error || 'amixer failed').trim().slice(0, 160),
            card,
            hasHardwareCapture: false,
            controls: [],
            sources: []
        };
    }

    const parsed = parseScontents(res.stdout);
    return {
        supported: true,
        reason: (parsed.controls.length > 0 || parsed.sources.length > 0) ? 'ok' : 'fixed-adc',
        card,
        hasHardwareCapture: parsed.controls.length > 0 || parsed.sources.length > 0,
        controls: parsed.controls,
        sources: parsed.sources
    };
}

async function setCaptureControl(deviceName, { control, percent, captureOn }) {
    const info = await inspectCard(deviceName);
    if (!info.supported || !info.card) {
        return { ok: false, error: 'ALSA mixer unavailable on this host/device.' };
    }
    const target = info.controls.find((c) => c.name === String(control || ''));
    if (!target) {
        return { ok: false, error: 'Selected ALSA capture control not found on this sound card.' };
    }

    const amixer = platform.resolveAmixerBinary();
    const args = ['-c', info.card, 'sset', target.name];
    if (target.hasVolume && percent !== undefined && percent !== null && Number.isFinite(Number(percent))) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(percent))));
        args.push(`${pct}%`);
    }
    if (target.hasSwitch && captureOn !== undefined && captureOn !== null) {
        args.push(captureOn ? 'cap' : 'nocap');
    }
    if (args.length <= 4) {
        return { ok: false, error: 'No valid ALSA volume or capture switch parameter provided.' };
    }

    const res = await execAmixer(amixer.path, args);
    if (!res.ok) {
        return { ok: false, error: (res.stderr || res.error || 'amixer sset failed').trim().slice(0, 160) };
    }
    const updated = await inspectCard(deviceName);
    return { ok: true, alsa: updated };
}

async function setCaptureSource(deviceName, { control, item }) {
    const info = await inspectCard(deviceName);
    if (!info.supported || !info.card) {
        return { ok: false, error: 'ALSA mixer unavailable on this host/device.' };
    }
    const target = info.sources.find((s) => s.name === String(control || ''));
    if (!target) {
        return { ok: false, error: 'Selected ALSA capture source control not found on this sound card.' };
    }
    const exactItem = target.items.find((it) => it === String(item || ''));
    if (!exactItem) {
        return { ok: false, error: 'Invalid capture source item for this sound card.' };
    }

    const amixer = platform.resolveAmixerBinary();
    const res = await execAmixer(amixer.path, ['-c', info.card, 'sset', target.name, exactItem]);
    if (!res.ok) {
        return { ok: false, error: (res.stderr || res.error || 'amixer source select failed').trim().slice(0, 160) };
    }
    const updated = await inspectCard(deviceName);
    return { ok: true, alsa: updated };
}

async function applySavedConfig(deviceName, audioCfg, logger) {
    if (!platform.IS_LINUX || !audioCfg || typeof audioCfg !== 'object') return false;
    const hasSrc = Boolean(audioCfg.alsaSourceControl && audioCfg.alsaSourceItem);
    const hasVol = Boolean(audioCfg.alsaControl && audioCfg.alsaPercent !== null && audioCfg.alsaPercent !== undefined);
    if (!hasSrc && !hasVol) return false;

    try {
        if (hasSrc) {
            const rSrc = await setCaptureSource(deviceName, {
                control: audioCfg.alsaSourceControl,
                item: audioCfg.alsaSourceItem
            });
            if (rSrc.ok && logger) {
                logger.info(`[Audio/ALSA] Applied saved Capture Source: ${audioCfg.alsaSourceControl} = "${audioCfg.alsaSourceItem}"`);
            }
        }
        if (hasVol) {
            const rVol = await setCaptureControl(deviceName, {
                control: audioCfg.alsaControl,
                percent: audioCfg.alsaPercent,
                captureOn: audioCfg.alsaCaptureOn !== false
            });
            if (rVol.ok && logger) {
                logger.info(`[Audio/ALSA] Applied saved Capture Gain: ${audioCfg.alsaControl} = ${audioCfg.alsaPercent}%`);
            }
        }
        return true;
    } catch (e) {
        if (logger) logger.warn('[Audio/ALSA] Failed to apply saved mixer settings:', e.message);
        return false;
    }
}

module.exports = {
    extractAlsaCard,
    parseScontents,
    inspectCard,
    setCaptureControl,
    setCaptureSource,
    applySavedConfig
};
