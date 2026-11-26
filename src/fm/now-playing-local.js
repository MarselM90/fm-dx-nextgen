'use strict';

/**
 * Local Offline Now-Playing Extractor (RDS RadioText "Artist - Title" + local artists_custom/).
 * Zero external API calls (no Shazam, Deezer, or iTunes requests in beta1).
 */

const RDS_DEBOUNCE_MS = 1400;

const BLOCKED_KEYWORDS_RE = /\b(?:https?:|www\.|[a-z0-9-]+\.(?:ro|com|eu|org|net|fm|tv)|facebook|instagram|tiktok|youtube|whatsapp|twitter|telefon|tel\s*:|sms|publicitate|reclama|commercial|stiri|stirile|meteo|trafic|traffic|horoscop|concurs|castiga|matinal|morning\s+show|emisiune|podcast|editorial|live\s+stream|asculta|asculti|frecvent[ae]|frequency|mhz|khz|dab\+?)\b/i;
const PHONE_RE = /(?:\+?4?07\d{2}|02\d{2}|03\d{2}|\*\d{4}|\b\d{4}[\s.-]?\d{3}[\s.-]?\d{3}\b)/;
const FREQ_TEXT_RE = /\b(?:8[7-9]|9\d|10[0-8])[.,]\d{1,2}\s*(?:fm|mhz)?\b/i;
const SLOGAN_RE = /\b(?:hit music station|cea mai buna muzica|numai hituri|muzica ta|ca sa stii|pe aceeasi frecventa|mereu cu tine|all day|non\s*stop music|online pe|everywhere)\b/i;
const PREFIX_RE = /^(?:now\s*playing|playing\s*now|on\s*air|acum(?:\s+la\s+radio)?|pe\s*post|asculti|asculta|np|track|piesa)\s*[:>\-|•]\s*/i;

const GENERIC_NON_ARTIST = new Set([
    'radio', 'fm', 'am', 'live', 'news', 'music', 'muzica', 'show', 'hits',
    'hit', 'promo', 'info', 'audio', 'sound', 'mix', 'club', 'program',
    'studio', 'direct', 'stiri', 'meteo', 'trafic', 'unknown', 'test'
]);

function normalizeCompare(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function normalizeCompact(str) {
    return normalizeCompare(str).replace(/\s+/g, '');
}

function cleanSegment(str) {
    return String(str || '')
        .replace(/[\x00-\x1F\x7F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'“”„]+|["'“”„]+$/g, '')
        .trim();
}

function stripFeatured(artist) {
    const clean = cleanSegment(artist);
    return clean
        .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|cu)\s+[^\)\]]+[\)\]]/gi, '')
        .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
        .trim();
}

function extractPrimaryArtist(artist) {
    const base = stripFeatured(artist);
    const parts = base.split(/\s*(?:,|&|\bx\b|\bvs\.?\b|\bcu\b|\band\b|\/)\s*/i);
    return cleanSegment(parts[0] || base);
}

function getActiveRt(state) {
    if (!state) return '';
    const rt0 = String(state.rt0 || '').trim();
    const rt1 = String(state.rt1 || '').trim();
    return Number(state.rtFlag) === 1 ? (rt1 || rt0) : (rt0 || rt1);
}

function parseArtistTitleFromRt(rawText, tunerState) {
    let text = String(rawText || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\x00-\x1F\x7F]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (text.length < 7 || text.length > 140) return null;
    if (/^\d{1,2}:\d{2}(?:\s|$)/.test(text)) return null;
    if (BLOCKED_KEYWORDS_RE.test(text) || PHONE_RE.test(text) || FREQ_TEXT_RE.test(text) || SLOGAN_RE.test(text)) {
        return null;
    }

    text = text.replace(PREFIX_RE, '').trim();

    const stationTokens = new Set();
    for (const tok of [
        tunerState && tunerState.ps,
        tunerState && tunerState.lps,
        tunerState && tunerState.txInfo && tunerState.txInfo.station,
        tunerState && tunerState.txInfo && tunerState.txInfo.city
    ]) {
        const comp = normalizeCompact(tok);
        if (comp && comp.length >= 3) stationTokens.add(comp);
    }

    const isStationToken = (seg) => {
        const comp = normalizeCompact(seg);
        if (!comp) return false;
        if (stationTokens.has(comp)) return true;
        if (/(?:fm|radio|tv)$/i.test(comp) && stationTokens.has(comp.replace(/(?:fm|radio|tv)$/i, ''))) return true;
        for (const st of stationTokens) {
            if (st.length >= 5 && (comp.includes(st) || st.includes(comp))) return true;
        }
        return false;
    };

    const seps = [/\s+[-–—]\s+/, /\s+\|\s+/, /\s+\/\s+/, /\s+\*\s+/];
    for (const sep of seps) {
        const parts = text.split(sep).map(cleanSegment).filter(Boolean);
        if (parts.length < 2) continue;
        if (parts.length >= 3 && isStationToken(parts[0])) parts.shift();
        if (parts.length < 2) continue;

        const artist = parts[0];
        const title = parts.slice(1).join(' - ');
        if (artist.length < 2 || artist.length > 56 || title.length < 2 || title.length > 80) continue;

        const normA = normalizeCompact(artist);
        const normT = normalizeCompact(title);
        if (!normA || !normT || normA === normT) continue;
        if (isStationToken(artist) || isStationToken(title)) continue;
        if (GENERIC_NON_ARTIST.has(normalizeCompare(artist))) continue;

        return { artist, title };
    }
    return null;
}

function createNowPlayingLocal({ configStore, logoService, onUpdate }) {
    let current = null;
    let pendingRt = '';
    let lastCheckedRt = '';
    let debounceTimer = null;

    function emit(nextVal) {
        current = nextVal;
        if (typeof onUpdate === 'function') onUpdate(current);
    }

    function reset() {
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        pendingRt = '';
        lastCheckedRt = '';
        if (current !== null) emit(null);
    }

    function evaluateNow(rtText, tunerState) {
        const cfg = configStore.get();
        if (cfg.features && cfg.features.localNowPlaying === false) {
            if (current !== null) emit(null);
            return;
        }

        const parsed = parseArtistTitleFromRt(rtText, tunerState);
        if (!parsed) return;

        const primaryArtist = extractPrimaryArtist(parsed.artist);
        const candidates = [];
        for (const c of [stripFeatured(parsed.artist), primaryArtist, parsed.artist]) {
            const clean = cleanSegment(c);
            if (clean && !candidates.includes(clean)) candidates.push(clean);
        }
        const photoHit = logoService ? logoService.lookupArtistPhoto(candidates) : null;

        const next = {
            active: true,
            source: 'rds-local',
            freq: tunerState.freq || '',
            artist: parsed.artist,
            primaryArtist,
            title: parsed.title,
            photoUrl: photoHit ? photoHit.url : '',
            detectedAt: Date.now()
        };

        if (!current || current.artist !== next.artist || current.title !== next.title || current.photoUrl !== next.photoUrl) {
            emit(next);
        }
    }

    function onRdsUpdate(tunerState) {
        const cfg = configStore.get();
        if (cfg.features && cfg.features.localNowPlaying === false) return;

        const rt = getActiveRt(tunerState);
        if (!rt || rt.length < 7) return;
        if (rt === lastCheckedRt || rt === pendingRt) return;

        pendingRt = rt;
        if (debounceTimer) clearTimeout(debounceTimer);
        const snapshot = {
            freq: tunerState.freq,
            ps: tunerState.ps,
            lps: tunerState.lps,
            txInfo: tunerState.txInfo ? { ...tunerState.txInfo } : null
        };
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            lastCheckedRt = pendingRt;
            evaluateNow(pendingRt, snapshot);
        }, RDS_DEBOUNCE_MS);
        if (debounceTimer.unref) debounceTimer.unref();
    }

    function stop() {
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
    }

    return {
        onRdsUpdate,
        reset,
        stop,
        getCurrent: () => current,
        parseArtistTitleFromRt
    };
}

module.exports = {
    createNowPlayingLocal,
    parseArtistTitleFromRt
};
