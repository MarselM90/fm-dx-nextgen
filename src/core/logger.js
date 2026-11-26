'use strict';

/**
 * Structured logger with in-memory ring buffer for Admin Console
 * and automatic redaction of passwords, tokens, and session cookies.
 */

const MAX_BUFFER_LINES = 400;

const SENSITIVE_PATTERNS = [
    /(password|pass|token|secret|apikey|api_key|pin|cookie|authorization)\s*([=:])\s*([^\s,;'"&}]+)/gi,
    /(ng_sid)=([^\s;]+)/gi,
    /(scrypt\$[a-z0-9=,_-]+\$[a-f0-9]+\$[a-f0-9]+)/gi
];

function redactSensitive(text) {
    let out = String(text || '');
    out = out.replace(SENSITIVE_PATTERNS[0], '$1$2<REDACTED>');
    out = out.replace(SENSITIVE_PATTERNS[1], '$1=<REDACTED>');
    out = out.replace(SENSITIVE_PATTERNS[2], '<REDACTED_HASH>');
    return out;
}

function formatArgs(args) {
    return args
        .map((item) => {
            if (item instanceof Error) return item.message || String(item);
            if (typeof item === 'string') return item;
            try {
                return JSON.stringify(item);
            } catch (e) {
                return String(item);
            }
        })
        .join(' ');
}

function createLogger(options = {}) {
    const maxLines = Number.isFinite(options.maxLines) ? Math.max(50, options.maxLines) : MAX_BUFFER_LINES;
    const buffer = [];

    function push(level, args, writeToConsole = true) {
        const now = new Date();
        const ts = now.toISOString().slice(11, 19);
        const rawMsg = redactSensitive(formatArgs(args));
        const lines = rawMsg.split(/\r?\n/);

        for (const line of lines) {
            if (!line) continue;
            const entry = `[${ts}] [${level}] ${line}`;
            buffer.push(entry);
            if (buffer.length > maxLines) buffer.shift();
            if (writeToConsole) {
                if (level === 'ERROR') process.stderr.write(`${entry}\n`);
                else process.stdout.write(`${entry}\n`);
            }
        }
    }

    return {
        info: (...args) => push('INFO', args, true),
        warn: (...args) => push('WARN', args, true),
        error: (...args) => push('ERROR', args, true),
        security: (...args) => push('SEC', args, true),
        /**
         * Prints directly to local terminal ONLY (never stored in the web admin console buffer).
         * Used exclusively for the first-run Setup PIN banner.
         */
        localBanner: (text) => {
            process.stdout.write(`${text}\n`);
        },
        getLines: (limit = maxLines) => {
            const n = Math.max(1, Math.min(maxLines, parseInt(limit, 10) || maxLines));
            return buffer.slice(-n);
        },
        clear: () => {
            buffer.length = 0;
        }
    };
}

module.exports = { createLogger, redactSensitive };
