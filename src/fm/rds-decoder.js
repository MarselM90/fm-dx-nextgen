'use strict';

/**
 * Native RDS Decoder for TEF6686 / XDR-GTK serial frames.
 * Combines @barteqcz/rdsparser (PS, LPS, RT0/RT1, PTY, TP, TA, MS, ECC, Country)
 * with bit-level decoders for Group 0A (AF Method A/B + R/S), Group 14A/14B (EON),
 * Group 1A/1B (ECC/LIC/PIN), Group 10A (PTYN), DI flags, and RDS quality EMA.
 * Includes a pure-JS fallback if @barteqcz/rdsparser is not installed.
 */

const RDS_PTY_EU = [
    'None', 'News', 'Current Affairs', 'Information', 'Sport', 'Education', 'Drama', 'Culture',
    'Science', 'Varied', 'Pop Music', 'Rock Music', 'Easy Listening', 'Light Classical', 'Serious Classical', 'Other Music',
    'Weather', 'Finance', 'Children', 'Social Affairs', 'Religion', 'Phone-In', 'Travel', 'Leisure',
    'Jazz Music', 'Country Music', 'National Music', 'Oldies Music', 'Folk Music', 'Documentary', 'Alarm Test', 'Alarm'
];

let rdsPkg = null;
try {
    rdsPkg = require('@barteqcz/rdsparser');
} catch (e) {
    rdsPkg = null;
}

function getPtyName(ptyCode) {
    const idx = parseInt(ptyCode, 10);
    if (!Number.isFinite(idx) || idx < 0 || idx >= RDS_PTY_EU.length) return 'None';
    return RDS_PTY_EU[idx];
}

function scoreBlockErr(errBits) {
    if (errBits === 0) return 1.0;
    if (errBits === 1) return 0.65;
    if (errBits === 2) return 0.25;
    return 0.0;
}

function createRdsDecoder() {
    let parser = null;
    let legacyPiBuffer = null;
    const liveEonMap = new Map();

    const afState = {
        lastBlockC: -1,
        expectedCount: 0,
        doubleTestFreqKhz: 0,
        doubleCount: 0,
        methodB: false,
        trigger: false,
        probe: false,
        probeCount: 0,
        flagsByKhz: {}
    };

    const extraState = {
        ptynChars: [' ', ' ', ' ', ' ', ' ', ' ', ' ', ' '],
        fallbackPsChars: [' ', ' ', ' ', ' ', ' ', ' ', ' ', ' '],
        fallbackRt0Chars: new Array(64).fill(' '),
        fallbackRt1Chars: new Array(64).fill(' ')
    };

    const qualityState = {
        lastValidAt: 0,
        qualityEma: 0
    };

    const DI_SEGMENT_FIELDS = ['diDynamicPty', 'diCompressed', 'diArtifHead', 'diStereo'];

    function bindExternalParser(targetState) {
        if (!rdsPkg || !rdsPkg.RDSParser) return null;
        const { RDSParser, TEXT, BLOCK_TYPE, PROGRESSIVE, countryName, countryISO } = rdsPkg;
        const p = new RDSParser();
        for (const text of [TEXT.PS, TEXT.RT]) {
            p.setTextCorrection(text, BLOCK_TYPE.INFO, 2);
            p.setTextCorrection(text, BLOCK_TYPE.DATA, 2);
            p.setTextProgressive(text, PROGRESSIVE.AUTO);
        }
        p.on('pty', (value) => {
            targetState.pty = Number(value) || 0;
            targetState.ptyName = getPtyName(targetState.pty);
        });
        p.on('tp', (value) => { targetState.tp = value ? 1 : 0; });
        p.on('ta', (value) => { targetState.ta = value ? 1 : 0; });
        p.on('ms', (value) => { targetState.ms = value ? 1 : 0; });
        p.on('ecc', (value) => { targetState.ecc = value; });
        p.on('af', (frequencyKhz) => { addAfFrequencyKhz(targetState, frequencyKhz); });
        p.on('country', (value) => {
            targetState.countryName = typeof countryName === 'function' ? countryName(value) : '';
            targetState.countryIso = typeof countryISO === 'function' ? countryISO(value) : '';
        });
        p.on('ps', (snapshot) => {
            targetState.ps = String(snapshot.text || '');
            targetState.psErrors = Array.isArray(snapshot.errors)
                ? snapshot.errors.slice(0, snapshot.length).join(',')
                : '';
        });
        p.on('rt', (snapshot, flag) => {
            const idx = Number(flag) === 1 ? 1 : 0;
            targetState[`rt${idx}`] = String(snapshot.text || '');
            targetState[`rt${idx}Errors`] = Array.isArray(snapshot.errors)
                ? snapshot.errors.slice(0, snapshot.length).join(',')
                : '';
            targetState.rtFlag = idx;
        });
        return p;
    }

    function getCurrentKhzStep(state) {
        const num = parseFloat(state.freq);
        if (!Number.isFinite(num) || num <= 0) return 0;
        return Math.round(num * 100) * 10;
    }

    function addAfFrequencyKhz(state, freqKhz) {
        const khz = parseInt(freqKhz, 10);
        if (!Number.isFinite(khz) || khz < 87600 || khz > 107900) return;
        if (!Array.isArray(state.af)) state.af = [];
        if (!state.af.includes(khz) && state.af.length < 50) {
            state.af.push(khz);
            state.af.sort((a, b) => a - b);
        }
    }

    function reset(state) {
        legacyPiBuffer = null;
        liveEonMap.clear();
        afState.lastBlockC = -1;
        afState.expectedCount = 0;
        afState.doubleTestFreqKhz = 0;
        afState.doubleCount = 0;
        afState.methodB = false;
        afState.trigger = false;
        afState.probe = false;
        afState.probeCount = 0;
        afState.flagsByKhz = {};

        extraState.ptynChars.fill(' ');
        extraState.fallbackPsChars.fill(' ');
        extraState.fallbackRt0Chars.fill(' ');
        extraState.fallbackRt1Chars.fill(' ');

        qualityState.lastValidAt = 0;
        qualityState.qualityEma = 0;

        if (parser) {
            try { parser.clear(); } catch (e) {}
        }

        if (state) {
            state.pi = '';
            state.ps = '';
            state.lps = '';
            state.rt0 = '';
            state.rt1 = '';
            state.rtFlag = 0;
            state.psErrors = '';
            state.rt0Errors = '';
            state.rt1Errors = '';
            state.pty = 0;
            state.ptyName = 'None';
            state.tp = 0;
            state.ta = 0;
            state.ms = 0;
            state.ecc = null;
            state.rds = false;
            state.rdsQuality = 0;
            state.rdsBlocks = { a: null, b: null, c: null, d: null };
            state.rdsLastErrCount = 0;
            state.af = [];
            state.afMethod = '';
            state.afFlags = {};
            state.ptyn = '';
            state.lic = null;
            state.pin = '';
            state.diDynamicPty = null;
            state.diArtifHead = null;
            state.diCompressed = null;
            state.diStereo = null;
            state.countryName = '';
            state.countryIso = '';
            state.eon = [];
        }
    }

    function decodeFallbackBasicGroups(hexFrame, state) {
        const errByte = parseInt(hexFrame.slice(16, 18), 16);
        const errB = (errByte >> 4) & 0x03;
        const errC = (errByte >> 2) & 0x03;
        const errD = errByte & 0x03;
        if (errB !== 0) return;

        const blockB = parseInt(hexFrame.slice(4, 8), 16);
        const blockC = parseInt(hexFrame.slice(8, 12), 16);
        const blockD = parseInt(hexFrame.slice(12, 16), 16);
        const groupType = (blockB >> 12) & 0x0F;
        const groupVer = (blockB >> 11) & 0x01;

        state.tp = (blockB >> 10) & 0x01;
        state.pty = (blockB >> 5) & 0x1F;
        state.ptyName = getPtyName(state.pty);

        if (groupType === 0) {
            state.ta = (blockB >> 4) & 0x01;
            state.ms = (blockB >> 3) & 0x01;
            if (errD === 0) {
                const seg = blockB & 0x03;
                const c1 = (blockD >> 8) & 0xFF;
                const c2 = blockD & 0xFF;
                if (c1 >= 32 && c1 <= 126) extraState.fallbackPsChars[seg * 2] = String.fromCharCode(c1);
                if (c2 >= 32 && c2 <= 126) extraState.fallbackPsChars[seg * 2 + 1] = String.fromCharCode(c2);
                state.ps = extraState.fallbackPsChars.join('').trimEnd();
            }
        } else if (groupType === 2) {
            const flag = (blockB >> 4) & 0x01;
            const seg = blockB & 0x0F;
            const buf = flag === 1 ? extraState.fallbackRt1Chars : extraState.fallbackRt0Chars;
            state.rtFlag = flag;
            if (groupVer === 0 && errC === 0 && errD === 0) {
                const chars = [(blockC >> 8) & 0xFF, blockC & 0xFF, (blockD >> 8) & 0xFF, blockD & 0xFF];
                for (let i = 0; i < 4; i++) {
                    const pos = seg * 4 + i;
                    if (pos < 64) buf[pos] = (chars[i] >= 32 && chars[i] <= 126) ? String.fromCharCode(chars[i]) : (chars[i] === 0x0D ? '\r' : ' ');
                }
            } else if (groupVer === 1 && errD === 0) {
                const chars = [(blockD >> 8) & 0xFF, blockD & 0xFF];
                for (let i = 0; i < 2; i++) {
                    const pos = seg * 2 + i;
                    if (pos < 32) buf[pos] = (chars[i] >= 32 && chars[i] <= 126) ? String.fromCharCode(chars[i]) : (chars[i] === 0x0D ? '\r' : ' ');
                }
            }
            const rawStr = buf.join('').split('\r')[0].trim();
            state[`rt${flag}`] = rawStr;
        }
    }

    function decodeAfGroup(hexFrame, state) {
        const errors = parseInt(hexFrame.slice(16, 18), 16);
        if ((errors & 0x3C) !== 0) return;

        const blockB = parseInt(hexFrame.slice(4, 8), 16);
        const blockC = parseInt(hexFrame.slice(8, 12), 16);
        if (isNaN(blockB) || isNaN(blockC)) return;

        const groupType = (blockB >> 12) & 0x0F;
        const groupVer = (blockB >> 11) & 0x01;
        if (groupType !== 0 || groupVer !== 0) return;
        if (blockC === afState.lastBlockC) return;
        afState.lastBlockC = blockC;

        const hi = (blockC >> 8) & 0xFF;
        const lo = blockC & 0xFF;
        const tunedKhz = getCurrentKhzStep(state);

        if (hi >= 225 && hi <= 249) {
            const count = hi - 224;
            const sigKhz = (lo >= 1 && lo <= 204) ? (87500 + lo * 100) : 0;
            afState.expectedCount = count;
            afState.doubleCount = 0;
            afState.doubleTestFreqKhz = sigKhz;

            if (sigKhz > 0 && Math.abs(sigKhz - tunedKhz) <= 10) {
                if (afState.trigger) afState.methodB = true;
                afState.probe = true;
                afState.probeCount = 1;
            } else {
                afState.probe = false;
                afState.trigger = true;
                afState.probeCount = 0;
            }
            state.afMethod = afState.methodB ? 'B' : (state.afMethod || 'A');
        }

        if (afState.expectedCount <= 0) return;
        const validHi = hi >= 1 && hi <= 204;
        const validLo = lo >= 1 && lo <= 204;
        if (!validHi && !validLo) return;

        if (afState.probe && validHi && validLo) afState.probeCount += 2;
        const f0 = validHi ? (87500 + hi * 100) : 0;
        const f1 = validLo ? (87500 + lo * 100) : 0;

        if (f0 > 0 && (f0 === afState.doubleTestFreqKhz || f1 === afState.doubleTestFreqKhz)) {
            afState.doubleCount++;
        }
        if (afState.doubleCount > (afState.expectedCount / 2)) {
            afState.methodB = true;
            state.afMethod = 'B';
        }
        if (afState.probe && afState.probeCount > afState.expectedCount) {
            afState.probe = false;
        }
        if (afState.probe && tunedKhz > 0) {
            if (Math.abs(f1 - tunedKhz) <= 10 && f0 > 0 && Math.abs(f0 - f1) > 10) {
                afState.flagsByKhz[f0] = f0 > f1 ? 'R' : 'S';
            }
            if (Math.abs(f0 - tunedKhz) <= 10 && f1 > 0 && Math.abs(f0 - f1) > 10) {
                afState.flagsByKhz[f1] = f0 > f1 ? 'R' : 'S';
            }
        }
        if (f0 > 0) addAfFrequencyKhz(state, f0);
        if (f1 > 0) addAfFrequencyKhz(state, f1);

        const flagsOut = {};
        for (const [kStr, flg] of Object.entries(afState.flagsByKhz)) {
            flagsOut[(parseInt(kStr, 10) / 1000).toFixed(1)] = flg;
        }
        state.afFlags = flagsOut;
    }

    function decodeEonGroup(hexFrame, state) {
        const errors = parseInt(hexFrame.slice(16, 18), 16);
        if ((errors & 0x3F) !== 0) return;

        const blockB = parseInt(hexFrame.slice(4, 8), 16);
        const blockC = parseInt(hexFrame.slice(8, 12), 16);
        const blockD = parseInt(hexFrame.slice(12, 16), 16);
        if (isNaN(blockB) || isNaN(blockC) || isNaN(blockD)) return;

        const groupType = (blockB >> 12) & 0x0F;
        const groupVer = (blockB >> 11) & 0x01;
        if (groupType !== 14) return;

        const piOn = blockD.toString(16).toUpperCase().padStart(4, '0');
        if (piOn === '0000') return;

        let entry = liveEonMap.get(piOn);
        if (!entry) {
            if (liveEonMap.size >= 20) return;
            entry = {
                pi: piOn,
                psChars: [' ', ' ', ' ', ' ', ' ', ' ', ' ', ' '],
                ps: '',
                mappedFreqs: [],
                afFreqs: [],
                pty: null,
                tp: false,
                ta: false
            };
            liveEonMap.set(piOn, entry);
        }
        if ((blockB >> 4) & 0x01) entry.tp = true;

        if (groupVer === 0) {
            const variant = blockB & 0x0F;
            if (variant >= 0 && variant <= 3) {
                const c1 = (blockC >> 8) & 0xFF;
                const c2 = blockC & 0xFF;
                if (c1 >= 32 && c1 <= 126) entry.psChars[variant * 2] = String.fromCharCode(c1);
                if (c2 >= 32 && c2 <= 126) entry.psChars[variant * 2 + 1] = String.fromCharCode(c2);
                entry.ps = entry.psChars.join('').trim();
            } else if (variant === 4) {
                for (const code of [(blockC >> 8) & 0xFF, blockC & 0xFF]) {
                    if (code >= 1 && code <= 204) {
                        const mhz = (87.5 + code * 0.1).toFixed(1);
                        if (!entry.afFreqs.includes(mhz) && entry.afFreqs.length < 3) entry.afFreqs.push(mhz);
                    }
                }
            } else if (variant >= 5 && variant <= 8) {
                const tnCode = (blockC >> 8) & 0xFF;
                const onCode = blockC & 0xFF;
                const tunedKhz = getCurrentKhzStep(state);
                const tnKhz = 87500 + tnCode * 100;
                if (tnCode >= 1 && tnCode <= 204 && onCode >= 1 && onCode <= 204 && tunedKhz > 0 && Math.abs(tnKhz - tunedKhz) <= 10) {
                    const mf = (87.5 + onCode * 0.1).toFixed(1);
                    if (!entry.mappedFreqs.includes(mf) && entry.mappedFreqs.length < 3) entry.mappedFreqs.push(mf);
                }
            } else if (variant === 13) {
                entry.ta = Boolean(blockC & 0x01);
                entry.pty = (blockC >> 11) & 0x1F;
            }
        } else {
            entry.ta = Boolean((blockB >> 3) & 0x01);
        }

        const out = [];
        for (const item of liveEonMap.values()) {
            const freqs = item.mappedFreqs.length > 0 ? item.mappedFreqs : item.afFreqs;
            if (item.ps || freqs.length > 0 || item.pty !== null || item.tp || item.ta) {
                out.push({
                    pi: item.pi,
                    ps: item.ps || '',
                    mappedFreqs: freqs.slice(0, 3),
                    freq: freqs[0] || '',
                    pty: item.pty,
                    tp: Boolean(item.tp),
                    ta: Boolean(item.ta)
                });
            }
        }
        out.sort((a, b) => a.pi.localeCompare(b.pi));
        state.eon = out;
    }

    function decodeExtraGroups(hexFrame, state) {
        const blockB = parseInt(hexFrame.slice(4, 8), 16);
        const blockC = parseInt(hexFrame.slice(8, 12), 16);
        const blockD = parseInt(hexFrame.slice(12, 16), 16);
        const errByte = parseInt(hexFrame.slice(16, 18), 16);
        if (isNaN(blockB) || isNaN(blockC) || isNaN(blockD) || isNaN(errByte)) return;

        const errB = (errByte >> 4) & 0x03;
        const errC = (errByte >> 2) & 0x03;
        const errD = errByte & 0x03;
        if (errB !== 0) return;

        const groupType = (blockB >> 12) & 0x0F;
        const groupVer = (blockB >> 11) & 0x01;

        if (groupType === 0) {
            const field = DI_SEGMENT_FIELDS[blockB & 0x03];
            if (field) state[field] = Boolean((blockB >> 2) & 0x01);
            return;
        }

        if (groupType === 1) {
            if (groupVer === 0 && errC === 0) {
                const variant = (blockC >> 12) & 0x07;
                if (variant === 0) {
                    const eccCode = blockC & 0xFF;
                    if (eccCode > 0 && (state.ecc === null || state.ecc === undefined)) {
                        state.ecc = eccCode;
                    }
                } else if (variant === 3) {
                    const licCode = blockC & 0xFF;
                    if (licCode <= 127) state.lic = licCode;
                }
            }
            if (errD === 0 && blockD !== 0) {
                const pinMin = blockD & 0x3F;
                const pinHour = (blockD >> 6) & 0x1F;
                const pinDay = (blockD >> 11) & 0x1F;
                if (pinDay >= 1 && pinDay <= 31 && pinHour < 24 && pinMin < 60) {
                    state.pin = `${pinDay} ${String(pinHour).padStart(2, '0')}:${String(pinMin).padStart(2, '0')}`;
                }
            }
            return;
        }

        if (groupType === 10 && groupVer === 0 && errC === 0 && errD === 0 && (blockC !== 0 || blockD !== 0)) {
            const seg = blockB & 0x01;
            const chars = [(blockC >> 8) & 0xFF, blockC & 0xFF, (blockD >> 8) & 0xFF, blockD & 0xFF];
            for (let i = 0; i < 4; i++) {
                const c = chars[i];
                extraState.ptynChars[seg * 4 + i] = (c >= 32 && c <= 126) ? String.fromCharCode(c) : ' ';
            }
            const ptynText = extraState.ptynChars.join('').trim();
            if (ptynText) state.ptyn = ptynText;
        }
    }

    function ingestPiLine(rawPayload, state) {
        const mod = String(rawPayload || '').trim();
        legacyPiBuffer = mod;
        if (/^[0-9A-Fa-f]{4}/.test(mod)) {
            const pi4 = mod.slice(0, 4).toUpperCase();
            if (pi4 !== '0000' && (!state.pi || state.pi.length >= mod.length)) {
                state.pi = pi4;
            }
            if (mod.length === 4 && pi4 !== '0000') {
                qualityState.lastValidAt = Date.now();
                qualityState.qualityEma = Math.max(qualityState.qualityEma, 35);
                state.rds = true;
                state.rdsQuality = Math.round(qualityState.qualityEma);
            }
        }
    }

    function ingestRdsFrame(rawPayload, state) {
        if (!parser && rdsPkg) {
            parser = bindExternalParser(state);
        }

        let mod = String(rawPayload || '').trim();
        // Convert legacy 14-char frame (XDR-GTK) into standard 18-char frame
        if (mod.length === 14) {
            let errorsNew = 0;
            let pi = '0000';
            if (legacyPiBuffer && legacyPiBuffer.length >= 4) {
                pi = legacyPiBuffer.slice(0, 4).toUpperCase();
                errorsNew = Math.min(3, legacyPiBuffer.length - 4) << 6;
            } else {
                errorsNew = (0x03 << 6);
            }
            const errorsOld = parseInt(mod.slice(12), 16) || 0;
            errorsNew |= (errorsOld & 0x03) << 4;
            errorsNew |= (errorsOld & 0x0C);
            errorsNew |= (errorsOld & 0x30) >> 4;
            mod = pi + mod.slice(0, 12) + errorsNew.toString(16).padStart(2, '0');
        }

        if (mod.length < 18 || !/^[0-9A-Fa-f]{18,}$/.test(mod)) return;

        const errByte = parseInt(mod.slice(16, 18), 16);
        const errA = (errByte >> 6) & 0x03;
        const errB = (errByte >> 4) & 0x03;
        const errC = (errByte >> 2) & 0x03;
        const errD = errByte & 0x03;
        const frameScore = (scoreBlockErr(errA) + scoreBlockErr(errB) + scoreBlockErr(errC) + scoreBlockErr(errD)) * 25;
        const errBlocks = (errA > 0 ? 1 : 0) + (errB > 0 ? 1 : 0) + (errC > 0 ? 1 : 0) + (errD > 0 ? 1 : 0);
        state.rdsBlocks = { a: errA, b: errB, c: errC, d: errD };
        state.rdsLastErrCount = errBlocks;
        if (errBlocks > 0) {
            state.rdsErrSeq = (Number(state.rdsErrSeq) || 0) + 1;
        }

        const piHex = mod.slice(0, 4).toUpperCase();
        if (errA === 0 && piHex !== '0000') {
            state.pi = piHex;
        }
        const hasPi = Boolean(state.pi && state.pi !== '?' && state.pi !== '----');
        const validGroup = (frameScore >= 50 || (errA === 0 && piHex !== '0000') || (hasPi && errB <= 1));

        if (validGroup) {
            qualityState.lastValidAt = Date.now();
            qualityState.qualityEma = qualityState.qualityEma > 0
                ? (qualityState.qualityEma * 0.72 + frameScore * 0.28)
                : Math.max(30, frameScore * 0.65);
            state.rds = true;
            state.rdsQuality = Math.max(10, Math.min(100, Math.round(qualityState.qualityEma)));
        } else {
            qualityState.qualityEma = qualityState.qualityEma * 0.78;
            state.rdsQuality = Math.round(qualityState.qualityEma);
            if (qualityState.qualityEma < 8 && !hasPi) {
                state.rds = false;
            }
        }

        if (parser) {
            try {
                parser.parseString(mod);
                if (typeof parser.getLPS === 'function') {
                    state.lps = parser.getLPS() || '';
                }
            } catch (e) {}
        } else {
            decodeFallbackBasicGroups(mod, state);
        }

        decodeAfGroup(mod, state);
        decodeEonGroup(mod, state);
        decodeExtraGroups(mod, state);
        legacyPiBuffer = null;
    }

    function decayQuality(state, sigVal) {
        if (qualityState.lastValidAt <= 0) return;
        const ageMs = Date.now() - qualityState.lastValidAt;
        if (ageMs > 2800 || (Number.isFinite(sigVal) && sigVal < 10)) {
            qualityState.qualityEma = 0;
            state.rds = false;
            state.rdsQuality = 0;
            state.rdsBlocks = { a: null, b: null, c: null, d: null };
            state.rdsLastErrCount = 0;
        } else if (ageMs > 1200) {
            qualityState.qualityEma = Math.max(0, qualityState.qualityEma * 0.88);
            state.rdsQuality = Math.round(qualityState.qualityEma);
        }
    }

    return {
        hasNativeParser: Boolean(rdsPkg),
        getPtyName,
        reset,
        ingestPiLine,
        ingestRdsFrame,
        decayQuality
    };
}

module.exports = { createRdsDecoder, getPtyName, RDS_PTY_EU };
