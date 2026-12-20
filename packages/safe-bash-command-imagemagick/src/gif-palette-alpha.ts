import type { RgbaImage } from "@poe-code/image-ast";

/** GIF selects the first lowest-alpha entry of a partial-alpha colormap. */
export function gifTransparentPaletteColor(image: Pick<RgbaImage, "hasAlpha" | "isPalette" | "indexedColors" | "pngPalette">): number | undefined {
    if (!image.hasAlpha || image.isPalette === false) return;
    const colors = image.indexedColors ?? (image.pngPalette && Array.from({ length: image.pngPalette.bytes.length / 3 }, (_, i) =>
        (image.pngPalette!.transparency?.[i] ?? 255) * 16777216 + image.pngPalette!.bytes[i * 3]! * 65536 + image.pngPalette!.bytes[i * 3 + 1]! * 256 + image.pngPalette!.bytes[i * 3 + 2]!));
    let transparent: number | undefined, partial = false;
    for (const color of colors ?? []) {
        const alpha = color >>> 24;
        partial ||= alpha > 0 && alpha < 255;
        if (transparent === undefined || alpha < transparent >>> 24) transparent = color;
    }
    return partial ? transparent : undefined;
}

/** Normalize an owned output span before combining frames with different palettes. */
export function applyGifPaletteAlpha(bytes: Uint8Array, transparent: number): void {
    for (let i = 0; i < bytes.length; i += 4) {
        const color = bytes[i + 3]! * 16777216 + bytes[i]! * 65536 + bytes[i + 1]! * 256 + bytes[i + 2]!;
        bytes[i + 3] = color === transparent ? 0 : 255;
    }
}
