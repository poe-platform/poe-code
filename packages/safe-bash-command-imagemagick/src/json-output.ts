import { stringify } from "yaml";
import type { RgbaColor, RgbaImage } from "@poe-code/image-ast/portable";
import { imageFormatDescriptions, imageCompression, imageInterlace } from "./identify-verbose.js";
import type { HueMetadata } from "./colorspace-hue.js";
import { magickInput, type MagickFormatContext } from "./stored-stack.js";
import { formatSignificantMetric } from "./compare-kernel.js";

type DescriptionImage = Pick<RgbaImage, "endian" | "backgroundColor" | "width" | "height" | "format" | "tiffCompression" | "tgaCompression" | "isProgressive" | "space" | "bitsPerSample" | "depth" | "isPalette" | "virtualCanvas" | "properties" | "resolution" | "disposal" | "ticksPerSecond" | "delayTicks" | "orientation" | "gamma" | "chromaticity" | "renderingIntent"> & HueMetadata & { matteColor?: RgbaColor; [magickInput]?: MagickFormatContext; magickUnits?: "inch" | "cm" | "unknown" };

export interface ImageDescriptionOutput {
    path: string;
    format: "json" | "yaml";
}

export function imageDescriptionOutput(spec: string): ImageDescriptionOutput | undefined {
    const lower = spec.toLowerCase();
    for (const format of ["json", "yaml"] as const) {
        if (lower.startsWith(`${format}:`)) return { path: spec.slice(5), format };
        if (!spec.includes(":") && lower.endsWith(`.${format}`)) return { path: spec, format };
    }
    return undefined;
}

function descriptionColor(color: RgbaColor & { depth?: number }): string {
    const channels = [color.r, color.g, color.b];
    if (color.a < 255) channels.push(color.a);
    const highDepth = color.depth === 16 || channels.some(value => !Number.isInteger(value));
    return `#${channels.map(value => Math.round(Math.max(0, Math.min(255, value)) * (highDepth ? 257 : 1)).toString(16).toUpperCase().padStart(highDepth ? 4 : 2, "0")).join("")}`;
}

function formatSize(size: number, precision: number): string {
    if (!formatSignificantMetric(size, precision).includes("e+")) return String(size);
    const units = ["", "K", "M", "G", "T", "P", "E", "Z", "Y", "R", "Q"];
    let unit = 0;
    while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++; }
    return `${formatSignificantMetric(size, precision)}${units[unit]}`;
}

export function imageDescription(image: DescriptionImage, properties: Record<string, string>, statistics: Record<string, Record<string, Record<string, number>>>, animation: { scene: number; scenes: number; delay: number; iterations: number }, depth?: number, format: ImageDescriptionOutput["format"] = "json", precision = 6): string {
    const source = image[magickInput];
    const filePath = source?.filePath ?? "";
    const inputFormat = source?.inputFormat ?? image.format.toUpperCase();
    const formatDetails = imageFormatDescriptions[inputFormat.toLowerCase()];
    const unit = image.resolution?.unit ?? image.magickUnits ?? (image.format === "tiff" ? "inch" : undefined);
    const scale = unit === "meter" ? 100 : 1;
    const x = (image.resolution?.x ?? 0) / scale, y = (image.resolution?.y ?? 0) / scale;
    const gray = image.space === "b-w" || image.space === "grey16";
    const linear = image.magickColorspace === "RGB" || image.magickColorspace === "scRGB";
    const chromaticity = Object.fromEntries(([
        ["redPrimary", "red-primary", 0.64, 0.33],
        ["greenPrimary", "green-primary", 0.3, 0.6],
        ["bluePrimary", "blue-primary", 0.15, 0.06],
        ["whitePrimary", "white-point", 0.3127, 0.329]
    ] as const).map(([name, key, defaultX, defaultY]) => {
        const [x, y] = image.chromaticity?.[key] ?? (gray || linear ? [0, 0] : [defaultX, defaultY]);
        return [name, { x, y }];
    }));
    const ticksPerSecond = source?.ticksPerSecond ?? image.ticksPerSecond ?? 100;
    const delay = source?.delayTicks ?? image.delayTicks ?? Math.round(animation.delay * ticksPerSecond / 1000);
    const disposal = typeof image.disposal === "number" ? image.disposal : image.disposal?.[source?.sceneIdx ?? 0];
    const description = {
        version: format === "json" ? "1.0" : 1.0,
        image: {
            name: source?.inputFormat === "XC" ? `xc:${filePath}` : filePath,
            baseName: filePath.slice(filePath.lastIndexOf("/") + 1),
            format: inputFormat,
            ...(formatDetails ? { formatDescription: formatDetails[0], mimeType: formatDetails[1] } : {}),
            class: image.isPalette ? "PseudoClass" : "DirectClass",
            geometry: { width: image.width, height: image.height, x: 0, y: 0 },
            ...(x && y ? {
                resolution: { x: Number(x.toPrecision(6)), y: Number(y.toPrecision(6)) },
                printSize: { x: Number((image.width / x).toPrecision(6)), y: Number((image.height / y).toPrecision(6)) }
            } : {}),
            units: unit === "inch" ? "PixelsPerInch" : unit === "cm" || unit === "meter" ? "PixelsPerCentimeter" : "Undefined",
            colorspace: image.magickColorspace ?? (image.space === "cmyk" ? "CMYK" : image.space === "b-w" || image.space === "grey16" ? "Gray" : "sRGB"),
            type: properties.type,
            endianness: image.endian?.toUpperCase() ?? "Undefined",
            orientation: ["Undefined", "TopLeft", "TopRight", "BottomRight", "BottomLeft", "LeftTop", "RightTop", "RightBottom", "LeftBottom"][image.orientation ?? 0] ?? "Undefined",
            depth: Number(properties["bit-depth"]),
            gamma: Number((image.gamma ?? 1 / 2.2).toPrecision(6)),
            renderingIntent: ["Perceptual", "Relative", "Saturation", "Absolute", "Undefined"].find(intent => intent.toLowerCase() === image.renderingIntent?.toLowerCase()) ?? (image.format === "tiff" && gray ? "Undefined" : "Perceptual"),
            ...(Object.values(chromaticity).some(({ x, y }) => x !== 0 || y !== 0) ? { chromaticity } : {}),
            pixels: image.width * image.height,
            compression: imageCompression(image, source?.compression),
            interlace: imageInterlace(image, source?.interlace),
            filesize: `${formatSize(source?.byteLen ?? 0, precision)}B`,
            numberPixels: formatSize(image.width * image.height, precision),
            ...statistics,

            backgroundColor: descriptionColor(image.backgroundColor ?? { r: 255, g: 255, b: 255, a: 255, depth: 16 }),
            borderColor: descriptionColor(source?.borderColor ?? { r: 223, g: 223, b: 223, a: 255, depth: 16 }),
            matteColor: descriptionColor(image.matteColor ?? { r: 189, g: 189, b: 189, a: 255, depth: 16 }),
            baseDepth: depth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8),
            pageGeometry: image.virtualCanvas ?? { width: image.width, height: image.height, x: 0, y: 0 },
            ...(source?.tileGeometry ? { tileGeometry: source.tileGeometry } : {}),
            ...(image.virtualCanvas && (image.virtualCanvas.x !== 0 || image.virtualCanvas.y !== 0) ? {
                originGeometry: `${image.virtualCanvas.x >= 0 ? "+" : ""}${image.virtualCanvas.x}${image.virtualCanvas.y >= 0 ? "+" : ""}${image.virtualCanvas.y}`
            } : {}),
            compose: image.properties?.compose ?? "Over",
            ...(animation.scenes > 1 ? { scene: animation.scene, scenes: animation.scenes } : {}),
            dispose: ["Undefined", "None", "Background", "Previous"][disposal ?? 0] ?? "Undefined",
            ...(delay ? { delay: `${delay}x${ticksPerSecond}` } : {}),
            iterations: animation.iterations,
            tainted: source?.tainted ?? false,
            ...(image.properties ? { properties: image.properties } : {})
        }
    };
    return format === "json" ? JSON.stringify(description, null, 2) : `---\n${stringify(description)}`;
}
