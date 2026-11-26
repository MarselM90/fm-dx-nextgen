'use strict';

/**
 * Local Station Logo & Artist Photo Resolver (user-supplied files only, zero external requests).
 * Supports standard community FM logo packs placed in public/logos/custom/ or 1-level country
 * subfolders (e.g. RO/, ROU/, SRB/, BUL/, DE/, HU/, MD/), matched by both PI code (EE00.svg /
 * EE00.png / EE00_STATION.png) and normalized TX / PS name (RRACTUAL.svg / RRACTUAL.png).
 *
 * Security controls:
 *   - Strict filename and 1-level country folder allowlists (no '..', no backslashes, no leading dot)
 *   - Allowed extensions strictly enforced (.svg, .png, .webp for logos; .jpg, .jpeg, .png, .webp for artists)
 *   - realpathSync boundary verification on both parent directory and target file (anti-traversal / anti-symlink)
 *   - Max served file size enforced (2 MB)
 *   - Zero directory listing endpoints; SVG served with Content-Security-Policy: sandbox via /api/logo/file
 */

const fs = require('fs');
const path = require('path');

const LOGO_EXT_ORDER = ['.svg', '.png', '.webp'];
const ARTIST_EXT_ORDER = ['.jpg', '.jpeg', '.png', '.webp'];
const MAX_SERVED_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

const SAFE_COUNTRY_DIR_RE = /^[A-Za-z0-9]{2,4}$/;
const SAFE_LOGO_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.(?:svg|png|webp)$/i;
const SAFE_LOGO_RELPATH_RE = /^(?:[A-Za-z0-9]{2,4}\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.(?:svg|png|webp)$/i;
const SAFE_ARTIST_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.(?:jpg|jpeg|png|webp)$/i;

const IMAGE_MIME = {
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg'
};

// ITU (3-letter) <-> ISO-3166-1 alpha-2 aliases used across standard FM-DX community logo packs
const COUNTRY_CODE_ALIASES = {
    ROU: ['ROU', 'RO'], RO: ['RO', 'ROU'],
    SRB: ['SRB', 'RS'], RS: ['RS', 'SRB'],
    BUL: ['BUL', 'BG'], BG: ['BG', 'BUL'],
    HNG: ['HNG', 'HU', 'HUN'], HU: ['HU', 'HNG', 'HUN'], HUN: ['HUN', 'HU', 'HNG'],
    MDA: ['MDA', 'MD'], MD: ['MD', 'MDA'],
    UKR: ['UKR', 'UA'], UA: ['UA', 'UKR'],
    D: ['D', 'DE', 'DEU'], DE: ['DE', 'D', 'DEU'], DEU: ['DEU', 'DE', 'D'],
    G: ['G', 'GB', 'UK'], UK: ['UK', 'GB', 'G'], GB: ['GB', 'UK', 'G'],
    F: ['F', 'FR', 'FRA'], FR: ['FR', 'F', 'FRA'],
    I: ['I', 'IT', 'ITA'], IT: ['IT', 'I', 'ITA'],
    E: ['E', 'ES', 'ESP'], ES: ['ES', 'E', 'ESP'],
    POL: ['POL', 'PL'], PL: ['PL', 'POL'],
    CZE: ['CZE', 'CZ'], CZ: ['CZ', 'CZE'],
    SVK: ['SVK', 'SK'], SK: ['SK', 'SVK'],
    AUT: ['AUT', 'AT'], AT: ['AT', 'AUT'],
    GRC: ['GRC', 'GR'], GR: ['GR', 'GRC'],
    TUR: ['TUR', 'TR'], TR: ['TR', 'TUR'],
    HRV: ['HRV', 'HR'], HR: ['HR', 'HRV'],
    BIH: ['BIH', 'BA'], BA: ['BA', 'BIH'],
    MKD: ['MKD', 'MK'], MK: ['MK', 'MKD'],
    SVN: ['SVN', 'SI'], SI: ['SI', 'SVN'],
    HOL: ['HOL', 'NL', 'NLD'], NL: ['NL', 'HOL', 'NLD'],
    BEL: ['BEL', 'BE'], BE: ['BE', 'BEL'],
    SUI: ['SUI', 'CH', 'CHE'], CH: ['CH', 'SUI', 'CHE']
};

function normalizeToken(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
}

function isSafeFilename(name, regex) {
    if (typeof name !== 'string') return false;
    if (name.includes('\0') || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
    return regex.test(name);
}

function isSafeLogoFilename(name) {
    return isSafeFilename(name, SAFE_LOGO_FILENAME_RE);
}

function isSafeLogoRelPath(relPath) {
    if (typeof relPath !== 'string') return false;
    if (relPath.includes('\0') || relPath.includes('..') || relPath.includes('\\') || relPath.startsWith('/')) return false;
    return SAFE_LOGO_RELPATH_RE.test(relPath);
}

function isSafeArtistFilename(name) {
    return isSafeFilename(name, SAFE_ARTIST_FILENAME_RE);
}

function resolveContainedFile(dirPath, relName, regex, allowOneSubdir = false) {
    if (typeof relName !== 'string') {
        return { ok: false, status: 400, error: 'Invalid filename.' };
    }
    if (relName.includes('\0') || relName.includes('..') || relName.includes('\\') || relName.startsWith('/')) {
        return { ok: false, status: 400, error: 'Invalid filename.' };
    }
    if (!allowOneSubdir && relName.includes('/')) {
        return { ok: false, status: 400, error: 'Invalid filename.' };
    }
    if (!regex.test(relName)) {
        return { ok: false, status: 400, error: 'Invalid filename.' };
    }

    let realDir;
    try {
        realDir = fs.realpathSync(dirPath);
    } catch (e) {
        return { ok: false, status: 404, error: 'File not found.' };
    }

    const segments = relName.split('/');
    if (segments.length > (allowOneSubdir ? 2 : 1)) {
        return { ok: false, status: 400, error: 'Invalid filename.' };
    }
    if (segments.length === 2 && (!SAFE_COUNTRY_DIR_RE.test(segments[0]) || !SAFE_LOGO_FILENAME_RE.test(segments[1]))) {
        return { ok: false, status: 400, error: 'Invalid filename.' };
    }

    const candidate = path.resolve(realDir, ...segments);
    if (!candidate.startsWith(realDir + path.sep)) {
        return { ok: false, status: 403, error: 'Forbidden path.' };
    }

    let realTarget;
    let st;
    try {
        if (segments.length === 2) {
            const realSubdir = fs.realpathSync(path.resolve(realDir, segments[0]));
            if (!realSubdir.startsWith(realDir + path.sep)) {
                return { ok: false, status: 403, error: 'Forbidden path.' };
            }
        }
        realTarget = fs.realpathSync(candidate);
        if (!realTarget.startsWith(realDir + path.sep)) {
            return { ok: false, status: 403, error: 'Forbidden path.' };
        }
        st = fs.statSync(realTarget);
        if (!st.isFile()) return { ok: false, status: 404, error: 'File not found.' };
    } catch (e) {
        return { ok: false, status: 404, error: 'File not found.' };
    }

    if (st.size > MAX_SERVED_IMAGE_BYTES) {
        return { ok: false, status: 413, error: 'Image file exceeds maximum allowed size (2 MB).' };
    }

    const ext = path.extname(realTarget).toLowerCase();
    return {
        ok: true,
        status: 200,
        filePath: realTarget,
        size: st.size,
        ext,
        contentType: IMAGE_MIME[ext] || 'application/octet-stream',
        isSvg: ext === '.svg'
    };
}

function extRank(fn) {
    const idx = LOGO_EXT_ORDER.indexOf(path.extname(fn).toLowerCase());
    return idx === -1 ? 99 : idx;
}

function pickBestLogoByPi(files, piUpper, txClean, psClean) {
    if (!Array.isArray(files) || files.length === 0 || !piUpper) return null;

    const byLower = new Map();
    const variantFiles = [];
    for (const f of files) {
        byLower.set(f.toLowerCase(), f);
        if (f.toUpperCase().startsWith(`${piUpper}_`)) variantFiles.push(f);
    }

    const pickExact = (base) => {
        for (const ext of LOGO_EXT_ORDER) {
            const hit = byLower.get(`${base}${ext}`.toLowerCase());
            if (hit) return hit;
        }
        return null;
    };

    if (txClean) {
        const hit = pickExact(`${piUpper}_${txClean}`);
        if (hit) return hit;
    }
    if (psClean && psClean !== txClean) {
        const hit = pickExact(`${piUpper}_${psClean}`);
        if (hit) return hit;
    }

    if (variantFiles.length > 0 && (txClean || psClean)) {
        const scored = [];
        for (const f of variantFiles) {
            const baseNoExt = f.slice(0, f.length - path.extname(f).length);
            const suffix = normalizeToken(baseNoExt.slice(piUpper.length + 1));
            let score = 0;
            if (suffix && txClean) {
                if (suffix === txClean) score = 100;
                else if (txClean.length >= 4 && suffix.includes(txClean)) score = 85;
                else if (suffix.length >= 4 && txClean.includes(suffix)) score = 78;
            }
            if (score === 0 && suffix && psClean && psClean.length >= 4) {
                if (suffix === psClean) score = 80;
                else if (suffix.includes(psClean) || psClean.includes(suffix)) score = 68;
            }
            if (score > 0) scored.push({ f, score, rank: extRank(f) });
        }
        if (scored.length > 0) {
            scored.sort((a, b) => (b.score - a.score) || (a.rank - b.rank));
            return scored[0].f;
        }
    }

    const directHit = pickExact(piUpper);
    if (directHit) return directHit;

    if (variantFiles.length === 1) return variantFiles[0];
    return null;
}

function pickBestLogoByName(files, txClean, psClean) {
    if (!Array.isArray(files) || files.length === 0) return null;
    const targets = [];
    if (txClean && txClean.length >= 3) targets.push(txClean);
    if (psClean && psClean.length >= 3 && psClean !== txClean) targets.push(psClean);
    if (targets.length === 0) return null;

    for (const target of targets) {
        const exactMatches = [];
        for (const f of files) {
            const baseNoExt = f.slice(0, f.length - path.extname(f).length);
            if (normalizeToken(baseNoExt) === target) {
                exactMatches.push(f);
            }
        }
        if (exactMatches.length > 0) {
            exactMatches.sort((a, b) => extRank(a) - extRank(b));
            return exactMatches[0];
        }
    }
    return null;
}

function listSearchScopes(customLogoDir, ituHint) {
    let realRoot;
    try {
        realRoot = fs.realpathSync(customLogoDir);
    } catch (e) {
        return [];
    }

    let entries;
    try {
        entries = fs.readdirSync(realRoot, { withFileTypes: true });
    } catch (e) {
        return [];
    }

    const rootFiles = [];
    const subdirs = [];

    for (const ent of entries) {
        if (ent.isFile()) {
            if (isSafeLogoFilename(ent.name)) rootFiles.push(ent.name);
        } else if (ent.isDirectory() && SAFE_COUNTRY_DIR_RE.test(ent.name)) {
            // Confirm subfolder resolves strictly inside realRoot (blocks symlink escapes)
            try {
                const subReal = fs.realpathSync(path.join(realRoot, ent.name));
                if (subReal.startsWith(realRoot + path.sep)) {
                    subdirs.push({ name: ent.name, fullPath: subReal });
                }
            } catch (e) {}
        }
    }

    const scopes = [{ prefix: '', files: rootFiles }];

    const ituNorm = String(ituHint || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const preferredOrder = COUNTRY_CODE_ALIASES[ituNorm] || (ituNorm ? [ituNorm] : []);
    const prefRank = (dirName) => {
        const up = dirName.toUpperCase();
        const idx = preferredOrder.indexOf(up);
        return idx === -1 ? 999 : idx;
    };

    subdirs.sort((a, b) => {
        const ra = prefRank(a.name);
        const rb = prefRank(b.name);
        if (ra !== rb) return ra - rb;
        return a.name.localeCompare(b.name);
    });

    for (const sub of subdirs) {
        try {
            const subEntries = fs.readdirSync(sub.fullPath, { withFileTypes: true });
            const subFiles = subEntries
                .filter((e) => e.isFile() && isSafeLogoFilename(e.name))
                .map((e) => e.name);
            if (subFiles.length > 0) {
                scopes.push({ prefix: sub.name, files: subFiles });
            }
        } catch (e) {}
    }

    return scopes;
}

function createLogoLocalService(publicDir) {
    const customLogoDir = path.join(publicDir, 'logos', 'custom');
    const customArtistDir = path.join(publicDir, 'logos', 'artists_custom');

    try { fs.mkdirSync(customLogoDir, { recursive: true }); } catch (e) {}
    try { fs.mkdirSync(customArtistDir, { recursive: true }); } catch (e) {}

    function lookupLogo({ pi, tx, ps, itu }) {
        const piUpper = String(pi || '').trim().toUpperCase();
        const hasValidPi = /^[0-9A-F]{4}$/.test(piUpper) && piUpper !== '0000';
        const txClean = normalizeToken(tx);
        const psClean = normalizeToken(ps);

        if (!hasValidPi && txClean.length < 3 && psClean.length < 3) {
            return { found: false };
        }

        try {
            const scopes = listSearchScopes(customLogoDir, itu);
            if (scopes.length === 0) return { found: false };

            // Phase 1: Match by RDS PI code across root -> matching country folder -> other 1-level country folders
            if (hasValidPi) {
                for (const sc of scopes) {
                    const hit = pickBestLogoByPi(sc.files, piUpper, txClean, psClean);
                    if (hit) {
                        const relPath = sc.prefix ? `${sc.prefix}/${hit}` : hit;
                        return {
                            found: true,
                            source: sc.prefix ? `custom/${sc.prefix}` : 'custom',
                            matchBy: 'pi',
                            pi: piUpper,
                            file: relPath,
                            url: `/api/logo/file?name=${encodeURIComponent(relPath)}`
                        };
                    }
                }
            }

            // Phase 2: Match by normalized TX station name or PS name (e.g. RRACTUAL.svg / RRACTUAL.png)
            if (txClean.length >= 3 || psClean.length >= 3) {
                for (const sc of scopes) {
                    const hit = pickBestLogoByName(sc.files, txClean, psClean);
                    if (hit) {
                        const relPath = sc.prefix ? `${sc.prefix}/${hit}` : hit;
                        return {
                            found: true,
                            source: sc.prefix ? `custom/${sc.prefix}` : 'custom',
                            matchBy: 'name',
                            pi: hasValidPi ? piUpper : '',
                            file: relPath,
                            url: `/api/logo/file?name=${encodeURIComponent(relPath)}`
                        };
                    }
                }
            }
        } catch (e) {}

        return { found: false };
    }

    function lookupArtistPhoto(artistCandidates) {
        if (!Array.isArray(artistCandidates) || artistCandidates.length === 0) return null;
        try {
            const files = fs.readdirSync(customArtistDir).filter(isSafeArtistFilename);
            if (files.length === 0) return null;
            for (const cand of artistCandidates) {
                const target = normalizeToken(cand);
                if (!target || target.length < 2) continue;
                for (const ext of ARTIST_EXT_ORDER) {
                    const hit = files.find((f) =>
                        path.extname(f).toLowerCase() === ext &&
                        normalizeToken(path.parse(f).name) === target
                    );
                    if (hit) {
                        return {
                            file: hit,
                            url: `/api/artist-photo?name=${encodeURIComponent(hit)}`
                        };
                    }
                }
            }
        } catch (e) {}
        return null;
    }

    function resolveLogoFile(name) {
        return resolveContainedFile(customLogoDir, name, SAFE_LOGO_RELPATH_RE, true);
    }

    function resolveArtistPhotoFile(name) {
        return resolveContainedFile(customArtistDir, name, SAFE_ARTIST_FILENAME_RE, false);
    }

    return {
        customLogoDir,
        customArtistDir,
        lookupLogo,
        lookupArtistPhoto,
        resolveLogoFile,
        resolveArtistPhotoFile,
        isSafeLogoFilename,
        isSafeLogoRelPath,
        isSafeArtistFilename,
        MAX_SERVED_IMAGE_BYTES
    };
}

module.exports = {
    createLogoLocalService,
    isSafeLogoFilename,
    isSafeLogoRelPath,
    isSafeArtistFilename,
    MAX_SERVED_IMAGE_BYTES
};
