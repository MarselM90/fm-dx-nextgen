'use strict';

/**
 * Pure-JS Ogg/Opus streaming demuxer (RFC 3533 / RFC 7845).
 * Extracts complete Opus packets (OpusHead, OpusTags, and raw 20ms audio frames)
 * from an Ogg byte stream produced by ffmpeg libopus.
 */

const MAX_BUFFER_BYTES = 512 * 1024;

class OggOpusDemuxer {
    constructor(onPacket) {
        this.onPacket = typeof onPacket === 'function' ? onPacket : () => {};
        this.buf = Buffer.alloc(0);
        this.partial = null;
    }

    reset() {
        this.buf = Buffer.alloc(0);
        this.partial = null;
    }

    push(chunk) {
        if (!chunk || !chunk.length) return;
        this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
        if (this.buf.length > MAX_BUFFER_BYTES) {
            this.reset();
            return;
        }

        let offset = 0;
        while (this.buf.length - offset >= 27) {
            if (
                this.buf[offset] !== 0x4F || // O
                this.buf[offset + 1] !== 0x67 || // g
                this.buf[offset + 2] !== 0x67 || // g
                this.buf[offset + 3] !== 0x53 // S
            ) {
                const idx = this.buf.indexOf('OggS', offset + 1, 'latin1');
                if (idx < 0) {
                    offset = Math.max(offset, this.buf.length - 3);
                    break;
                }
                offset = idx;
                this.partial = null;
                continue;
            }

            const segCount = this.buf[offset + 26];
            const headerLen = 27 + segCount;
            if (this.buf.length - offset < headerLen) break;

            let payloadLen = 0;
            for (let i = 0; i < segCount; i++) {
                payloadLen += this.buf[offset + 27 + i];
            }
            if (this.buf.length - offset < headerLen + payloadLen) break;

            const continued = (this.buf[offset + 5] & 0x01) !== 0;
            const payload = this.buf.subarray(offset + headerLen, offset + headerLen + payloadLen);

            let acc = [];
            let accLen = 0;
            let dropping = false;
            if (continued) {
                if (this.partial) {
                    acc.push(this.partial);
                    accLen = this.partial.length;
                } else {
                    dropping = true;
                }
            }
            this.partial = null;

            let pOff = 0;
            for (let i = 0; i < segCount; i++) {
                const segLen = this.buf[offset + 27 + i];
                const seg = payload.subarray(pOff, pOff + segLen);
                pOff += segLen;

                if (dropping) {
                    if (segLen < 255) dropping = false;
                    continue;
                }
                if (segLen > 0) {
                    acc.push(seg);
                    accLen += segLen;
                }
                if (segLen < 255) {
                    if (accLen > 0) {
                        this.onPacket(Buffer.concat(acc, accLen));
                    }
                    acc = [];
                    accLen = 0;
                }
            }

            if (!dropping && accLen > 0) {
                this.partial = Buffer.concat(acc, accLen);
            }

            offset += headerLen + payloadLen;
        }

        if (offset > 0) {
            this.buf = Buffer.from(this.buf.subarray(offset));
        }
    }
}

module.exports = { OggOpusDemuxer };
