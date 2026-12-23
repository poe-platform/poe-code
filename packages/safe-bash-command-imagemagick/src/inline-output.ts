import type { ImageFormat } from "./raw-output.js";

export function inlineHeader(format: ImageFormat): Uint8Array {
    const mime: Partial<Record<ImageFormat, string>> = {
        png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
        avif: "image/avif", heic: "image/heic", heif: "image/heif", bmp: "image/bmp",
        tiff: "image/tiff", ico: "image/x-icon", svg: "image/svg+xml", pdf: "application/pdf",
        pam: "image/x-portable-anymap", pnm: "image/x-portable-anymap",
        pbm: "image/x-portable-bitmap", pgm: "image/x-portable-graymap", ppm: "image/x-portable-pixmap"
    };
    if (!mime[format]) throw new Error(`INLINE image type not supported: ${format}`);
    return new TextEncoder().encode(`data:${mime[format]};base64,`);
}

/** Keep complete base64 groups across encoder chunks, with at most 12 KiB scratch. */
export class InlineBase64 {
    private pending = "";
    *write(bytes: Uint8Array): Generator<Uint8Array> {
        for (let offset = 0; offset < bytes.length;) {
            const length = Math.min(12288 - this.pending.length, bytes.length - offset);
            this.pending += String.fromCharCode(...bytes.subarray(offset, offset + length));
            offset += length;
            if (this.pending.length === 12288) {
                yield new TextEncoder().encode(btoa(this.pending));
                this.pending = "";
            }
        }
    }
    finish(): Uint8Array {
        const bytes = new TextEncoder().encode(btoa(this.pending));
        this.pending = "";
        return bytes;
    }
}
