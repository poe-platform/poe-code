import type { ImageFormat, ImageMetadata, RgbaImage } from "@poe-code/image-ast/portable";
import { readExifTextProperties } from "./exif-text.js";
import { readIccText } from "./icc-text.js";
import { histogramColorNames } from "./histogram-color-names.js";
import { histogramLine } from "./text-output.js";

export function imageCompression(meta: Pick<ImageMetadata, "format" | "tiffCompression" | "tgaCompression">, compression?: string): string {
    return compression ?? (meta.format === "tiff" ? ({ 1: "None", 3: "Fax", 4: "Group4", 5: "LZW", 6: "JPEG", 7: "JPEG", 8: "Zip", 32773: "RLE", 32946: "Zip", 34676: "RLE" } as Record<number, string>)[meta.tiffCompression ?? 1] : undefined) ?? (meta.tgaCompression === "rle" ? "RLE" : undefined) ?? ({ ppm: "Undefined", webp: "Undefined", png: "Zip", jpeg: "JPEG", gif: "LZW", heic: "HEVC", heif: "HEVC", avif: "AV1" } as Partial<Record<ImageFormat, string>>)[meta.format] ?? "None";
}

export function imageInterlace(meta: Pick<ImageMetadata, "format" | "properties" | "isProgressive">, interlace?: string): string {
    return Object.entries(meta.properties ?? {}).find(([key]) => key.toLowerCase() === "interlace")?.[1] ?? interlace ?? (meta.isProgressive ? meta.format.toUpperCase() : "None");
}

// Use the same property expansion as -format, including bounded stored pixel reads.
export function identifyVerboseFormat(meta: ImageMetadata, channelCount: string): string {
    const resolution = meta.resolution;
    return "  Geometry: %wx%h+0+0\n  Resolution: %xx%y\n" +
        (resolution && Number.isFinite(resolution.x) && resolution.x > 0 && Number.isFinite(resolution.y) && resolution.y > 0
            ? "  Print size: %[printsize.x]x%[printsize.y]\n" : "") +
        "  Units: %U\n  Colorspace: %[colorspace]\n  Type: %[type]\n" +
        `  Depth: %z/%[bit-depth]-bit\n  Channels: ${channelCount}\n  Alpha: ${meta.hasAlpha ? "True" : "False"}\n` +
        `  Rendering intent: ${["Perceptual", "Relative", "Saturation", "Absolute", "Undefined"].find(intent => intent.toLowerCase() === meta.renderingIntent?.toLowerCase()) ?? (meta.format === "tiff" && (meta.space === "b-w" || meta.space === "grey16") ? "Undefined" : "Perceptual")}\n` +
        "  Gamma: %[gamma]\n  Interlace: %[interlace]\n  Page geometry: %g\n  Compression: %C\n  Orientation: %[orientation]\n  Dispose: %D\n" +
        ((meta.pages ?? 1) > 1 || meta.format === "gif" ? `  Delay: %Tx${meta.ticksPerSecond ?? 100}\n  Iterations: ${meta.loop ?? 1}\n  Scene: %s of %n\n` : "");
}

export const imageFormatDescriptions: Partial<Record<string, readonly [string, string]>> = {
    jpeg: ["Joint Photographic Experts Group JFIF format", "image/jpeg"],
    png: ["Portable Network Graphics", "image/png"],
    gif: ["CompuServe graphics interchange format", "image/gif"],
    tiff: ["Tagged Image File Format", "image/tiff"],
    webp: ["WebP Image Format", "image/webp"],
    bmp: ["Microsoft Windows bitmap image", "image/bmp"],
    ppm: ["Portable pixmap format (color)", "image/x-portable-pixmap"],
    pgm: ["Portable graymap format (gray scale)", "image/x-portable-graymap"],
    pbm: ["Portable bitmap format (black and white)", "image/x-portable-bitmap"],
    svg: ["Scalable Vector Graphics", "image/svg+xml"],
    pdf: ["Portable Document Format", "application/pdf"]
};

export function identifyVerboseDetails(meta: ImageMetadata & Pick<RgbaImage, "indexedColors" | "pngPalette">, filename: string, attributes: string, signature: string): string {
    const depth = meta.bitsPerSample ?? (meta.depth === "ushort" ? 16 : meta.depth === "bit" ? 1 : 8);
    attributes = attributes.replace(`  Depth: ${depth}/${depth}-bit\n`, `  Depth: ${depth}-bit\n`);
    const format = imageFormatDescriptions[meta.format];
    const isPalette = meta.isPalette ?? !!(meta.indexedColors || meta.pngPalette);
    const background = meta.backgroundColor ?? { r: 255, g: 255, b: 255, a: 255 };
    const color = background.a === 255 ? histogramColorNames[(background.r << 16) | (background.g << 8) | background.b] : undefined;
    let text = `Image:\n  Filename: ${filename}\n  Format: ${meta.format.toUpperCase()}${format ? ` (${format[0]})` : ""}\n` +
        `  Mime type: ${format?.[1] ?? `image/${meta.format}`}\n  Class: ${isPalette ? "PseudoClass" : "DirectClass"}\n` + attributes +
        `  Background color: ${color ?? `srgba(${background.r},${background.g},${background.b},${background.a / 255})`}\n` +
        `  Number pixels: ${meta.width * meta.height}\n`;
    if (meta.quality) text += `  Quality: ${meta.quality}\n`;
    const palette = meta.indexedColors ?? (meta.pngPalette ? Array.from({ length: meta.pngPalette.bytes.length / 3 }, (_, index) =>
        ((meta.pngPalette!.transparency?.[index] ?? 255) * 16777216) + meta.pngPalette!.bytes[index * 3]! * 65536 + meta.pngPalette!.bytes[index * 3 + 1]! * 256 + meta.pngPalette!.bytes[index * 3 + 2]!) : undefined);
    if (isPalette && palette) {
        text += `  Colormap entries: ${palette.length}\n  Colormap:\n`;
        for (let index = 0; index < palette.length; index++) {
            const color = palette[index]!, rgba = ((color & 0xffffff) * 256) + (color >>> 24);
            text += `    ${histogramLine(rgba, index, meta.hasAlpha).trimStart()}\n`;
        }
    }
    const profiles: [string, Uint8Array | undefined][] = [["8bim", meta.photoshop], ["app1", meta.app1], ["exif", meta.exif], ["icc", meta.icc], ["iptc", meta.iptc], ["xmp", meta.xmp], ...Object.entries(meta.gifApplications ?? {}).map(([name, bytes]): [string, Uint8Array] => [`gif:${name.toLowerCase()}`, bytes])];
    const present = profiles.filter((entry): entry is [string, Uint8Array] => entry[1] !== undefined);
    if (present.length) {
        text += "  Profiles:\n";
        for (const [name, bytes] of present) text += `    Profile-${name}: ${bytes.length + (name === "exif" ? 6 : 0)} bytes\n`;
    }
    const properties: Record<string, string> = { ...(meta.exif ? readExifTextProperties(meta.exif) : {}), ...meta.properties, signature };
    if (meta.icc) {
        for (const [key, tag] of [["icc:description", "desc"], ["icc:copyright", "cprt"]] as const) {
            const value = readIccText(meta.icc, tag);
            if (value !== undefined) properties[key] ??= value;
        }
    }
    text += "  Properties:\n";
    for (const [key, value] of Object.entries(properties).sort(([left], [right]) => left.localeCompare(right))) text += `    ${key}: ${value}\n`;
    return text;
}
