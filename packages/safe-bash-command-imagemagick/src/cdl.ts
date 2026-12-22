import { parseXmlSteps } from "@poe-code/safe-fs/xml";
import type { RgbaImage } from "@poe-code/image-ast/portable";

interface ColorCorrection {
    slope: number[];
    offset: number[];
    power: number[];
    saturation: number;
}

export function* parseCdlSteps(bytes: Uint8Array): Generator<void, ColorCorrection, void> {
    const parser = parseXmlSteps(new TextDecoder().decode(bytes));
    let step = parser.next();
    while (!step.done) { yield; step = parser.next(); }
    const correction = step.value.children.find(child => child.name === "ColorCorrection");
    const sop = correction?.children.find(child => child.name === "SOPNode");
    const coefficients = (name: string, fallback: number) => {
        const text = sop?.children.find(child => child.name === name)?.text ?? "";
        const values = text.replaceAll(",", " ").replaceAll("\t", " ").replaceAll("\n", " ").replaceAll("\r", " ").split(" ").filter(Boolean);
        return [0, 1, 2].map(index => values[index] === undefined ? fallback : Number.parseFloat(values[index]!));
    };
    const saturation = correction?.children.find(child => child.name === "SATNode")?.children.find(child => child.name === "Saturation");
    return { slope: coefficients("Slope", 1), offset: coefficients("Offset", 0), power: coefficients("Power", 1),
        saturation: correction ? saturation ? Number.parseFloat(saturation.text) : 0 : 1 };
}

export function* cdlImageSteps<T extends RgbaImage>(image: T, grade: ColorCorrection): Generator<void, T, void> {
    const data = image.data.slice(), data16 = image.data16?.slice();
    const input = image.data16 ?? image.data, scale = image.data16 ? 1 : 257;
    for (let offset = 0; offset < data.length; offset += 4) {
        if (offset % 65536 === 0) yield;
        const luma = 0.21267 * (input[offset]! * scale) + 0.71526 * (input[offset + 1]! * scale) + 0.07217 * (input[offset + 2]! * scale);
        for (let channel = 0; channel < 3; channel++) {
            // Q16-HDRI stores both the correction map and the graded pixel as float32.
            const corrected = Math.fround(Math.max(0, Math.min(65535, 65535 * Math.pow(grade.slope[channel]! * (input[offset + channel]! * scale) / 65535 + grade.offset[channel]!, grade.power[channel]!))));
            const value = Math.fround(Math.max(0, Math.min(65535, luma + grade.saturation * (corrected - luma))));
            data[offset + channel] = Math.round(value / 257);
            if (data16) data16[offset + channel] = Math.round(value);
        }
    }
    return { ...image, data, ...(data16 ? { data16 } : {}) };
}
