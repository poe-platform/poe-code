import type { RgbaImage } from "@poe-code/image-ast";
import { rgbToCmyk } from "./colorspace-cmyk.js";
import { sequenceCanvas } from "./sequence-kernel.js";
import type { ConvolveRequest } from "./convolve-kernel.js";
import { magickInput, type MagickFormatContext } from "./stored-stack.js";

export function parseMagickPoly(value: string): number[] {
    const fields: string[] = [];
    const parts = value.split(",");
    for (const [index, part] of parts.entries()) {
        if (!part.trim() && index < parts.length - 1)
            throw new Error(`invalid list of numbers '-poly' '${value}'`);
        let field = "";
        for (const character of part) {
            if (character.trim() === "") {
                if (field) fields.push(field);
                field = "";
            } else {
                // Hexadecimal e/E digits do not introduce decimal exponents.
                const hexadecimal = field.toLowerCase().includes("0x");
                const sign = (character === "+" || character === "-") && (hexadecimal || !field.endsWith("e") && !field.endsWith("E"));
                const decimal = character === "." && (field.includes(".") || field.includes("e") || field.includes("E") || hexadecimal);
                if (field && (sign || decimal)) {
                    fields.push(field);
                    field = "";
                }
                field += character;
            }
        }
        if (field) fields.push(field);
    }
    if (!fields.length) throw new Error(`invalid list of numbers '-poly' '${value}'`);
    const terms = fields.map(part => {
        const name = (part.startsWith("+") || part.startsWith("-") ? part.slice(1) : part).toLowerCase();
        if (name === "nan" || (name.startsWith("nan(") && name.endsWith(")") &&
            [...name.slice(4, -1)].every(character => character === "_" ||
                character >= "a" && character <= "z" || character >= "0" && character <= "9"))) return NaN;
        if (name === "inf" || name === "infinity") return part.startsWith("-") ? -Infinity : Infinity;
        const hexadecimal = name.startsWith("0x");
        const number = hexadecimal ? Number(name) * (part.startsWith("-") ? -1 : 1) : Number(part);
        if (Number.isNaN(number) || (!hexadecimal && Number.parseFloat(part) !== number))
            throw new Error(`invalid list of numbers '-poly' '${value}'`);
        return number;
    });
    // Native ignores an unmatched final coefficient and terms beyond the image list.
    return terms.slice(0, terms.length - terms.length % 2);
}

export function* polyPixelSteps(size: number, inputs: readonly (Pick<RgbaImage, "hasAlpha" | "space" | "format" | "depth" | "isPalette"> & { inactiveAlpha?: boolean | undefined; alphaSeparate?: boolean | undefined; alphaBlend?: boolean | undefined; alphaAssociated?: boolean | undefined; magickColorspace?: string; [magickInput]?: MagickFormatContext })[], terms: readonly number[], channels?: readonly boolean[], highDepth = false): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const canvas = sequenceCanvas(inputs), cmyk = canvas.space === "cmyk";
    // Deactivated canvas alpha remains a zero sample until explicitly activated.
    const inactiveAlpha = !canvas.hasAlpha && canvas.inactiveAlpha && (canvas.alphaSeparate ? canvas.alphaBlend === false : canvas.alphaBlend !== false);
    const hasAlpha = inputs.some(image => image.hasAlpha);
    const colorOutput = inputs.some(image => image.space !== "b-w" && image.space !== "grey16");
    const hue = !!canvas.magickColorspace && canvas.magickColorspace !== "RGB" && canvas.magickColorspace !== "scRGB" && canvas.magickColorspace !== "Gray" && !cmyk;
    const sourceChannels = inputs.some(image => image[magickInput]?.channelMask) ? inputs.map(image => {
        const mask = image[magickInput]?.channelMask;
        // Gray masks update physical channels only; its G/B aliases stay writable.
        const gray = image.space === "b-w" || image.space === "grey16";
        return mask ? [mask.r, gray || mask.g, gray || mask.b, mask.a, mask.k === true] : undefined;
    }) : undefined;
    // The color canvas supplies the output channel selection; each term also
    // requires that channel to be selected on its own source image.
    if (sourceChannels) channels = sourceChannels[inputs.indexOf(canvas)];
    // Float64 reads must fit the 16 KiB storage page limit.
    for (let position = 0; position < size; position += 2048) {
        yield;
        const length = Math.min(2048, size - position), values = new Float64Array(length);
        const inks = cmyk ? new Float64Array(length) : undefined;
        for (let image = 0; image < Math.min(inputs.length, terms.length / 2); image++) {
            yield;
            const input = inputs[image]!;
            const evaluated = (yield { kind: "read", evaluate: true, image, position, length })!;
            // Converted colors retain fractional samples in their colorspace plane.
            const colors = !evaluated.length && input.space !== "cmyk" && input.magickColorspace && input.magickColorspace !== "RGB" && input.magickColorspace !== "scRGB" && input.magickColorspace !== "Gray"
                ? yield { kind: "read", hue: true, image, position, length } : undefined;
            const bytes = evaluated.length ? evaluated : colors?.length ? colors : (yield { kind: "read", highDepth, image, position, length })!;
            const samples = evaluated.length || colors?.length ? new Float64Array(bytes.slice().buffer) : highDepth ? new Uint16Array(bytes.slice().buffer) : bytes;
            const range = evaluated.length ? 255 : colors?.length ? 1 : highDepth ? 65535 : 255;
            const sourceMask = sourceChannels?.[image];
            // Association retains source alpha for polynomial terms; Deactivate does not.
            const sourceAlpha = input.hasAlpha || input.alphaSeparate === true || input.inactiveAlpha && input.alphaAssociated === true && input.alphaBlend !== false;
            if (inks && input.space === "cmyk") {
                const hue = yield { kind: "read", hue: true, image, position, length };
                const source = hue?.length ? new Float64Array(hue.slice().buffer) : undefined;
                for (let offset = 0; offset < length; offset += 4) {
                    const ink = source?.subarray(offset, offset + 4)
                        ?? rgbToCmyk(samples[offset]! / range, samples[offset + 1]! / range, samples[offset + 2]! / range);
                    for (let channel = 0; channel < 4; channel++) {
                        const slot = channel === 3 ? 4 : channel;
                        if (channels && !channels[slot] || sourceMask && !sourceMask[slot]) continue;
                        inks[offset + channel]! += terms[image * 2]! * ink[channel]! ** terms[image * 2 + 1]!;
                    }
                }
            }
            const gray = colorOutput && (input.space === "b-w" || input.space === "grey16");
            const colorSlots = gray ? 1 + Number(input.hasAlpha || (input.format === "png" && input.depth === "uchar")) : 3;
            for (let offset = 0; offset < length; offset++) {
                const channel = offset % 4;
                // Native CMYK alpha occupies slot 4, which non-CMYK sources lack.
                if (channel === 3 && cmyk && input.space !== "cmyk") continue;
                const selectedChannel = !colorOutput && channel < 3 ? 0 : channel;
                if (channels && !channels[selectedChannel] || sourceMask && !sourceMask[selectedChannel] || (channel === 3 ? inactiveAlpha || !sourceAlpha || gray : channel >= colorSlots)) continue;
                // Native GrayAlpha stores alpha in slot 1; our samples are expanded RGBA.
                const source = gray && input.hasAlpha && channel === 1 ? offset + 2 : offset;
                const value = terms[image * 2]! * (samples[source]! / range) ** terms[image * 2 + 1]!;
                // Accumulate in native Q16 units so half-byte sums survive rescaling.
                values[offset]! += 65535 * value;
                // Non-CMYK color slots contribute directly to C/M/Y; they have no black ink.
                if (inks && input.space !== "cmyk" && channel < 3) inks[offset]! += value;
            }
        }
        for (let offset = 0; offset < length; offset++) values[offset] = offset % 4 === 3 && !hasAlpha && !inactiveAlpha ? 255 : values[offset]! / 257;
        if (!colorOutput && channels && !channels[0]) {
            // An unselected Gray channel retains the white polynomial canvas.
            // Selected channels keep their samples, including colored virtual pixels.
            for (let offset = 0; offset < length; offset += 4)
                values[offset] = values[offset + 1] = values[offset + 2] = 255;
        }
        if (inks) {
            for (let offset = 0; offset < length; offset += 4) {
                for (let channel = 0; channel < 3; channel++)
                    values[offset + channel] = (1 - inks[offset + channel]!) * (1 - inks[offset + 3]!) * 255;
            }
            yield { kind: "write", hue: true, position, data: new Uint8Array(inks.buffer) };
        }
        yield { kind: "write", evaluate: true, position, data: new Uint8Array(values.buffer) };
        if (hue) yield { kind: "write", hue: true, position, data: new Uint8Array(values.map(value => value / 255).buffer) };
        // Keep Q16 output even when all sources were bytes; later encoders choose depth.
        const data = Uint16Array.from(values, value => Math.max(0, Math.min(65535, Math.round(value * 257))));
        yield { kind: "write", highDepth: true, position, data: new Uint8Array(data.buffer) };
    }
}
