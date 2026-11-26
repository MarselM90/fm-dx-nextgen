'use strict';

/**
 * Local Transmitter (TX) Database — 100% user-supplied (zero external API calls in beta1).
 * Persists atomically to data/tx_local.json.
 * Supports validated JSON and CSV imports (no eval, prototype-pollution safe)
 * and computes Haversine distance (km) + forward azimuth (deg) from receiver QTH.
 */

const fs = require('fs');
const path = require('path');

const MAX_TX_RECORDS = 25000;
const ALLOWED_POL = new Set(['', 'H', 'V', 'M', 'C']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeStr(val, maxLen = 80) {
    return String(val === undefined || val === null ? '' : val)
        .replace(/[\x00-\x1F\x7F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function normalizeToken(val) {
    return String(val || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
}

function calcHaversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
}

function calcAzimuthDeg(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
        Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
    return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

function hasDangerousKeysRawJson(rawText) {
    return /"(?:__proto__|constructor|prototype)"\s*:/i.test(String(rawText || ''));
}

function validateTxEntry(raw, rowLabel) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: `${rowLabel}: entry must be an object.` };
    }
    for (const k of Object.keys(raw)) {
        if (DANGEROUS_KEYS.has(k)) {
            return { ok: false, error: `${rowLabel}: forbidden property key "${k}".` };
        }
    }

    const freqRaw = String(raw.freq !== undefined ? raw.freq : (raw.frequency !== undefined ? raw.frequency : '')).replace(',', '.').trim();
    const freqNum = Number(freqRaw);
    if (!Number.isFinite(freqNum) || freqNum < 64.0 || freqNum > 108.5) {
        return { ok: false, error: `${rowLabel}: invalid frequency "${freqRaw}" (expected 64.0 - 108.5 MHz).` };
    }
    const freq = Number(freqNum.toFixed(2));

    const piRaw = sanitizeStr(raw.pi || '', 8).toUpperCase();
    if (piRaw && !/^[0-9A-F]{4}$/.test(piRaw)) {
        return { ok: false, error: `${rowLabel}: invalid PI "${piRaw}" (expected 4 hex chars or empty).` };
    }

    const piregRaw = sanitizeStr(raw.pireg || '', 8).toUpperCase();
    if (piregRaw && !/^[0-9A-F]{4}$/.test(piregRaw)) {
        return { ok: false, error: `${rowLabel}: invalid regional PI "${piregRaw}".` };
    }

    const station = sanitizeStr(raw.station || raw.name || raw.tx || '', 80);
    if (!station) {
        return { ok: false, error: `${rowLabel}: missing station name.` };
    }

    const ps = sanitizeStr(raw.ps || '', 32);
    const city = sanitizeStr(raw.city || raw.site || '', 64);
    const itu = sanitizeStr(raw.itu || raw.country || '', 8).toUpperCase().replace(/[^A-Z0-9]/g, '');

    let lat = null;
    let lon = null;
    const hasLat = raw.lat !== undefined && raw.lat !== null && String(raw.lat).trim() !== '';
    const hasLon = raw.lon !== undefined && raw.lon !== null && String(raw.lon).trim() !== '';
    if (hasLat || hasLon) {
        const latNum = Number(String(raw.lat).replace(',', '.'));
        const lonNum = Number(String(raw.lon).replace(',', '.'));
        if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90 || !Number.isFinite(lonNum) || lonNum < -180 || lonNum > 180) {
            return { ok: false, error: `${rowLabel}: invalid lat/lon coordinates.` };
        }
        lat = Number(latNum.toFixed(6));
        lon = Number(lonNum.toFixed(6));
    }

    let erp = null;
    if (raw.erp !== undefined && raw.erp !== null && String(raw.erp).trim() !== '') {
        const erpNum = Number(String(raw.erp).replace(',', '.'));
        if (!Number.isFinite(erpNum) || erpNum < 0 || erpNum > 10000) {
            return { ok: false, error: `${rowLabel}: invalid ERP value.` };
        }
        erp = Number(erpNum.toFixed(3));
    }

    const pol = sanitizeStr(raw.pol || raw.polarization || '', 4).toUpperCase();
    if (!ALLOWED_POL.has(pol)) {
        return { ok: false, error: `${rowLabel}: invalid polarization "${pol}" (expected H, V, M, C, or empty).` };
    }

    return {
        ok: true,
        entry: { freq, pi: piRaw, pireg: piregRaw, ps, station, city, itu, lat, lon, erp, pol }
    };
}

/**
 * Pure-JS RFC-4180 CSV parser (no eval, supports quoted values and "," or ";" delimiters).
 */
function parseCsvRows(csvText) {
    const clean = String(csvText || '').replace(/^\uFEFF/, '');
    const firstLineEnd = clean.search(/\r?\n/);
    const headerSample = firstLineEnd === -1 ? clean : clean.slice(0, firstLineEnd);
    const semiCount = (headerSample.match(/;/g) || []).length;
    const commaCount = (headerSample.match(/,/g) || []).length;
    const delim = semiCount > commaCount ? ';' : ',';

    const rows = [];
    let curRow = [];
    let curVal = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
        const ch = clean[i];
        if (inQuotes) {
            if (ch === '"') {
                if (clean[i + 1] === '"') {
                    curVal += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                curVal += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === delim) {
            curRow.push(curVal);
            curVal = '';
        } else if (ch === '\r') {
            // handled by \n or standalone CR
            if (clean[i + 1] !== '\n') {
                curRow.push(curVal);
                rows.push(curRow);
                curRow = [];
                curVal = '';
            }
        } else if (ch === '\n') {
            curRow.push(curVal);
            rows.push(curRow);
            curRow = [];
            curVal = '';
        } else {
            curVal += ch;
        }
    }
    if (curVal.length > 0 || curRow.length > 0) {
        curRow.push(curVal);
        rows.push(curRow);
    }

    const nonEmpty = rows.filter((r) => r.some((cell) => String(cell).trim() !== ''));
    if (nonEmpty.length < 2) {
        return { ok: false, error: 'CSV must contain a header row and at least one data row.' };
    }

    const headers = nonEmpty[0].map((h) => sanitizeStr(h, 32).toLowerCase());
    for (const h of headers) {
        if (DANGEROUS_KEYS.has(h)) {
            return { ok: false, error: `CSV contains forbidden header "${h}".` };
        }
    }
    if (!headers.includes('freq') && !headers.includes('frequency')) {
        return { ok: false, error: 'CSV header must include a "freq" (or "frequency") column.' };
    }

    const objects = [];
    for (let r = 1; r < nonEmpty.length; r++) {
        const cols = nonEmpty[r];
        const obj = Object.create(null);
        for (let c = 0; c < headers.length; c++) {
            const key = headers[c];
            if (!key || DANGEROUS_KEYS.has(key)) continue;
            obj[key] = cols[c] !== undefined ? cols[c] : '';
        }
        objects.push(obj);
    }
    return { ok: true, rows: objects };
}

function createTxLocalStore({ configStore, logger }) {
    const dbPath = path.join(configStore.dataDir, 'tx_local.json');
    let records = [];
    let updatedAt = 0;
    let indexByFreqPi = new Map();
    let indexByFreq = new Map();

    function rebuildIndex() {
        indexByFreqPi = new Map();
        indexByFreq = new Map();
        for (const rec of records) {
            const fKey = Number(rec.freq).toFixed(1);
            if (!indexByFreq.has(fKey)) indexByFreq.set(fKey, []);
            indexByFreq.get(fKey).push(rec);

            if (rec.pi) {
                const k = `${fKey}|${rec.pi}`;
                if (!indexByFreqPi.has(k)) indexByFreqPi.set(k, []);
                indexByFreqPi.get(k).push(rec);
            }
            if (rec.pireg) {
                const kr = `${fKey}|${rec.pireg}`;
                if (!indexByFreqPi.has(kr)) indexByFreqPi.set(kr, []);
                indexByFreqPi.get(kr).push(rec);
            }
        }
    }

    function load() {
        try {
            if (fs.existsSync(dbPath)) {
                const raw = fs.readFileSync(dbPath, 'utf8');
                if (hasDangerousKeysRawJson(raw)) {
                    if (logger) logger.warn('[TX Local] Refused to load tx_local.json containing forbidden keys.');
                    records = [];
                    rebuildIndex();
                    return;
                }
                const parsed = JSON.parse(raw);
                const list = Array.isArray(parsed && parsed.records) ? parsed.records : (Array.isArray(parsed) ? parsed : []);
                const clean = [];
                for (let i = 0; i < Math.min(list.length, MAX_TX_RECORDS); i++) {
                    const v = validateTxEntry(list[i], `row ${i + 1}`);
                    if (v.ok) clean.push(v.entry);
                }
                records = clean;
                updatedAt = Number(parsed && parsed.updatedAt) || 0;
                rebuildIndex();
                if (logger && records.length > 0) {
                    logger.info(`[TX Local] Loaded ${records.length} transmitter(s) from data/tx_local.json`);
                }
            }
        } catch (err) {
            if (logger) logger.warn('[TX Local] Could not load data/tx_local.json:', err.message);
            records = [];
            rebuildIndex();
        }
    }

    function save() {
        fs.mkdirSync(configStore.dataDir, { recursive: true });
        const tmp = `${dbPath}.${process.pid}.tmp`;
        const payload = JSON.stringify({
            schemaVersion: 1,
            updatedAt,
            count: records.length,
            records
        }, null, 2) + '\n';
        fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, dbPath);
    }

    function importPayload({ format, data, mode = 'replace' }) {
        const fmt = String(format || 'json').trim().toLowerCase();
        const mergeMode = String(mode || 'replace').trim().toLowerCase() === 'merge';
        let rawList = null;

        if (fmt === 'csv') {
            if (typeof data !== 'string' || !data.trim()) {
                return { ok: false, status: 400, error: 'CSV payload must be a non-empty string.' };
            }
            const parsedCsv = parseCsvRows(data);
            if (!parsedCsv.ok) {
                return { ok: false, status: 400, error: parsedCsv.error };
            }
            rawList = parsedCsv.rows;
        } else if (fmt === 'json') {
            if (typeof data === 'string') {
                if (hasDangerousKeysRawJson(data)) {
                    return { ok: false, status: 400, error: 'JSON payload contains forbidden keys (__proto__, constructor, prototype).' };
                }
                try {
                    const parsed = JSON.parse(data);
                    rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.records) ? parsed.records : null);
                } catch (err) {
                    return { ok: false, status: 400, error: `Invalid JSON syntax: ${err.message}` };
                }
            } else if (Array.isArray(data)) {
                rawList = data;
            } else if (data && typeof data === 'object' && Array.isArray(data.records)) {
                rawList = data.records;
            }
            if (!Array.isArray(rawList)) {
                return { ok: false, status: 400, error: 'JSON payload must be an array of transmitter objects (or { "records": [...] }).' };
            }
        } else {
            return { ok: false, status: 400, error: 'Unsupported format. Use "json" or "csv".' };
        }

        if (rawList.length === 0) {
            return { ok: false, status: 400, error: 'Import payload contains 0 entries.' };
        }
        if (rawList.length > MAX_TX_RECORDS) {
            return { ok: false, status: 400, error: `Too many entries (${rawList.length}). Maximum allowed is ${MAX_TX_RECORDS}.` };
        }

        const validEntries = [];
        const errors = [];
        for (let i = 0; i < rawList.length; i++) {
            const res = validateTxEntry(rawList[i], `row ${i + 1}`);
            if (res.ok) {
                validEntries.push(res.entry);
            } else if (errors.length < 20) {
                errors.push(res.error);
            }
        }

        if (validEntries.length === 0) {
            return {
                ok: false,
                status: 400,
                error: errors[0] || 'No valid transmitter rows found.',
                errors
            };
        }

        if (mergeMode) {
            const keyOf = (e) => `${e.freq.toFixed(2)}|${e.pi}|${e.station.toLowerCase()}|${e.city.toLowerCase()}`;
            const map = new Map();
            for (const existing of records) map.set(keyOf(existing), existing);
            for (const incoming of validEntries) map.set(keyOf(incoming), incoming);
            if (map.size > MAX_TX_RECORDS) {
                return { ok: false, status: 400, error: `Merged database exceeds ${MAX_TX_RECORDS} entries.` };
            }
            records = Array.from(map.values());
        } else {
            records = validEntries;
        }

        updatedAt = Date.now();
        rebuildIndex();
        save();

        if (logger) {
            logger.info(`[TX Local] Imported ${validEntries.length} transmitter(s) (mode=${mergeMode ? 'merge' : 'replace'}, total=${records.length})`);
        }

        return {
            ok: true,
            status: 200,
            mode: mergeMode ? 'merge' : 'replace',
            imported: validEntries.length,
            skipped: rawList.length - validEntries.length,
            totalStored: records.length,
            errors
        };
    }

    function clear() {
        records = [];
        updatedAt = Date.now();
        rebuildIndex();
        save();
        if (logger) logger.info('[TX Local] Cleared local transmitter database.');
        return { ok: true, totalStored: 0 };
    }

    function enrichWithDistance(rec) {
        const cfg = configStore.get();
        const qthLat = cfg.station && cfg.station.qthLat;
        const qthLon = cfg.station && cfg.station.qthLon;
        let dist = null;
        let azi = null;
        if (qthLat !== null && qthLon !== null && rec.lat !== null && rec.lon !== null) {
            dist = calcHaversineKm(qthLat, qthLon, rec.lat, rec.lon);
            azi = calcAzimuthDeg(qthLat, qthLon, rec.lat, rec.lon);
        }
        return {
            station: rec.station,
            city: rec.city,
            itu: rec.itu,
            pi: rec.pi,
            ps: rec.ps,
            erp: rec.erp,
            pol: rec.pol,
            lat: rec.lat,
            lon: rec.lon,
            dist,
            azi
        };
    }

    function scoreCandidate(enriched, psNorm) {
        let score = 0;
        if (psNorm && enriched.ps) {
            const recPs = normalizeToken(enriched.ps);
            if (recPs && (recPs === psNorm || recPs.includes(psNorm) || psNorm.includes(recPs))) {
                score += 50;
            }
        }
        if (enriched.dist !== null) {
            const erpWeight = Math.log10(Math.max(0.1, Number(enriched.erp) || 1) + 1) * 15;
            score += erpWeight - (enriched.dist / 25);
        }
        return score;
    }

    function lookup(freqMhz, piCode, psText) {
        if (records.length === 0) return null;
        const fNum = parseFloat(freqMhz);
        if (!Number.isFinite(fNum)) return null;
        const fKey = fNum.toFixed(1);
        const pi = String(piCode || '').trim().toUpperCase();
        const psNorm = normalizeToken(psText);

        // Priority 1: Exact Freq + PI match
        if (/^[0-9A-F]{4}$/.test(pi) && pi !== '0000') {
            const hits = indexByFreqPi.get(`${fKey}|${pi}`);
            if (hits && hits.length > 0) {
                const enriched = hits.map(enrichWithDistance);
                enriched.sort((a, b) => scoreCandidate(b, psNorm) - scoreCandidate(a, psNorm));
                return enriched[0];
            }
        }

        // Priority 2: Freq + PS match (when PI is missing or non-standard)
        const freqHits = indexByFreq.get(fKey);
        if (!freqHits || freqHits.length === 0) return null;

        if (psNorm && psNorm.length >= 3) {
            const psMatches = freqHits.filter((rec) => {
                const rPs = normalizeToken(rec.ps);
                const rSt = normalizeToken(rec.station);
                return (rPs && (rPs.includes(psNorm) || psNorm.includes(rPs))) ||
                    (rSt && (rSt.includes(psNorm) || psNorm.includes(rSt)));
            });
            if (psMatches.length > 0) {
                const enriched = psMatches.map(enrichWithDistance);
                enriched.sort((a, b) => scoreCandidate(b, psNorm) - scoreCandidate(a, psNorm));
                return enriched[0];
            }
        }

        return null;
    }

    function getStatus() {
        return {
            count: records.length,
            updatedAt,
            hasQth: Boolean(configStore.get().station.qthLat !== null && configStore.get().station.qthLon !== null)
        };
    }

    load();

    return {
        load,
        importPayload,
        clear,
        lookup,
        getStatus,
        calcHaversineKm,
        calcAzimuthDeg,
        MAX_TX_RECORDS
    };
}

module.exports = {
    createTxLocalStore,
    calcHaversineKm,
    calcAzimuthDeg,
    parseCsvRows,
    validateTxEntry,
    hasDangerousKeysRawJson
};
