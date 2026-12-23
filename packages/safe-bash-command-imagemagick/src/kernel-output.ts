import type { RgbaImage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import { formatSignificantMetric } from "./compare-kernel.js";
import { magickIntensity } from "./intensity.js";

export function kernelOutput(path: string): string | undefined {
    const lower = path.toLowerCase();
    if (lower.startsWith("kernel:")) return path.slice(7);
    if (lower.endsWith(".kernel") && !path.includes(":")) return path;
    return undefined;
}

export function* kernelPixels(image: Pick<RgbaImage, "width" | "height" | "hasAlpha" | "space" | "data" | "data16" | "evaluateSamples"> & { inactiveAlpha?: boolean | undefined; alphaBlend?: boolean | undefined }, intensity: string, precision = 6, start = 0): Generator<string> {
    if (start === 0) yield `${formatSignificantMetric(image.width)}x${formatSignificantMetric(image.height)}:`;
    const data = image.evaluateSamples ?? image.data16 ?? image.data;
    const maximum = data instanceof Uint16Array ? 65535 : 255;
    const gray = image.space === "b-w" || image.space === "grey16";
    for (let offset = 0; offset < data.length; offset += 4) {
        const alpha = data[offset + 3]! / maximum;
        const masked = (image.inactiveAlpha || image.hasAlpha && image.alphaBlend === false) && alpha < 0.5;
        const value = masked ? "-" : formatSignificantMetric((gray ? data[offset]! : magickIntensity(data[offset]!, data[offset + 1]!, data[offset + 2]!, intensity, maximum, false)) / maximum, precision);
        yield `${start + offset === 0 ? "" : ","}${value}`;
    }
    if (start + data.length === image.width * image.height * 4) yield "\n";
}

export async function* storedKernel(image: StoredRgbaImage, storage: PagedStorage, signal: AbortSignal, intensity: string, precision?: number): AsyncGenerator<string> {
    const size = image.width * image.height * 4;
    for (let start = 0; start < size; start += 2048) {
        await yieldTurn(signal);
        const length = Math.min(2048, size - start);
        const sampleBytes = image.storedEvaluateSamples !== undefined ? 8 : image.storedData16 ? 2 : 1;
        const position = image.storedEvaluateSamples ?? image.storedData16?.position ?? image.position;
        const bytes = await storage.read(position + start * sampleBytes, length * sampleBytes);
        yield* kernelPixels({ ...image, data: bytes,
            ...(sampleBytes === 2 ? { data16: new Uint16Array(bytes.slice().buffer) } : {}),
            ...(sampleBytes === 8 ? { evaluateSamples: new Float64Array(bytes.slice().buffer) } : {})
        }, intensity, precision, start);
    }
}
