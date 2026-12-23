import { stringify } from "yaml";
import type { RgbaImage } from "@poe-code/image-ast/portable";
import { imageFormatDescriptions, imageCompression, imageInterlace } from "./identify-verbose.js";
import type { HueMetadata } from "./colorspace-hue.js";
import { magickInput, type MagickFormatContext } from "./stored-stack.js";

type DescriptionImage = Pick<RgbaImage, "width" | "height" | "format" | "tiffCompression" | "tgaCompression" | "isProgressive" | "space" | "bitsPerSample" | "depth" | "isPalette" | "virtualCanvas" | "properties" | "resolution" | "orientation" | "gamma"> & HueMetadata & { [magickInput]?: MagickFormatContext; magickUnits?: "inch" | "cm" | "unknown" };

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

export function imageDescription(image: DescriptionImage, properties: Record<string, string>, statistics: Record<string, Record<string, Record<string, number>>>, depth?: number, format: ImageDescriptionOutput["format"] = "json"): string {
    const source = image[magickInput];
    const filePath = source?.filePath ?? "";
    const inputFormat = source?.inputFormat ?? image.format.toUpperCase();
    const formatDetails = imageFormatDescriptions[inputFormat.toLowerCase()];
    const unit = image.resolution?.unit ?? image.magickUnits ?? (image.format === "tiff" ? "inch" : undefined);
    const scale = unit === "meter" ? 100 : 1;
    const x = (image.resolution?.x ?? 0) / scale, y = (image.resolution?.y ?? 0) / scale;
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
            orientation: ["Undefined", "TopLeft", "TopRight", "BottomRight", "BottomLeft", "LeftTop", "RightTop", "RightBottom", "LeftBottom"][image.orientation ?? 0] ?? "Undefined",
            depth: Number(properties["bit-depth"]),
            gamma: Number((image.gamma ?? 1 / 2.2).toPrecision(6)),
            pixels: image.width * image.height,
            compression: imageCompression(image, source?.compression),
            interlace: imageInterlace(image, source?.interlace),
            ...statistics,
            baseDepth: depth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8),
            pageGeometry: image.virtualCanvas ?? { width: image.width, height: image.height, x: 0, y: 0 },
            compose: image.properties?.compose ?? "Over",
            ...(image.properties ? { properties: image.properties } : {})
        }
    };
    return format === "json" ? JSON.stringify(description, null, 2) : `---\n${stringify(description)}`;
}
