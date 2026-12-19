import type { ConvolveRequest } from "./convolve-kernel.js";

export interface DistanceKernel {
    radius: number;
    neighbors: { x: number; y: number; weight: number }[];
}

export function distanceKernel(spec: string): DistanceKernel {
    const [name, parameters, extra] = spec.toLowerCase().split(":");
    const radius = name === "octagonal" ? 2 : 1;
    const [rawRadius, rawScale, extraScale] = (parameters ?? String(radius)).split(",");
    const normalized = rawScale?.endsWith("!") ?? false;
    const scale = rawScale === undefined ? 100 : Number(normalized ? rawScale.slice(0, -1) : rawScale);
    if (name !== "manhattan" && name !== "octagonal" || extra !== undefined || extraScale !== undefined
        || Number(rawRadius) !== radius || !Number.isFinite(scale) || scale <= 0)
        throw new Error(`unsupported distance kernel '${spec}'`);
    const unit = normalized ? 65535 / (scale + 1) : scale;
    const neighbors: DistanceKernel["neighbors"] = [];
    for (let y = -radius; y <= 0; y++) for (let x = -radius; x <= radius; x++) {
        if (y === 0 && x >= 0) continue;
        if (name === "manhattan" && Math.abs(x) + Math.abs(y) !== 1) continue;
        const weight = Math.max(Math.abs(x), Math.abs(y), Math.floor((Math.abs(x) + Math.abs(y) + 1) / 1.5));
        neighbors.push({ x, y, weight: weight * unit });
    }
    return { radius, neighbors };
}

/** Two raster sweeps retain only the current row and the kernel's preceding rows. */
export function* distancePixelSteps(image: { width: number; height: number; hasAlpha?: boolean }, kernel: DistanceKernel, reverse: boolean, channels?: readonly boolean[]): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const { width, height } = image;
    const rows = Array.from({ length: kernel.radius + 1 }, () => new Float64Array(width * 4));
    for (let row = 0; row < height; row++) {
        yield;
        const y = reverse ? height - 1 - row : row;
        const current = rows[row % rows.length]!;
        for (let start = 0; start < width; start += 1024) {
            const count = Math.min(1024, width - start), left = reverse ? width - start - count : start;
            const position = (y * width + left) * 4;
            const working = yield { kind: "read", evaluate: true, position, length: count * 4 };
            const bytes = working?.length ? working : yield { kind: "read", highDepth: true, position, length: count * 4 };
            if (!bytes || bytes.length !== count * (working?.length ? 32 : 8)) throw new Error("Truncated distance pixels");
            const data = working?.length ? new Float64Array(bytes.slice().buffer).map(value => value * 257)
                : Float64Array.from(new Uint16Array(bytes.slice().buffer));
            for (let column = 0; column < count; column++) {
                const x = reverse ? count - 1 - column : column;
                for (let channel = 0; channel < 4; channel++) {
                    if (channels && !channels[channel]) continue;
                    if (channel === 3 && image.hasAlpha === false) continue;
                    const offset = x * 4 + channel;
                    let value = data[offset]!;
                    for (const neighbor of kernel.neighbors) {
                        const nx = left + x + (reverse ? -neighbor.x : neighbor.x);
                        if (row + neighbor.y < 0 || nx < 0 || nx >= width) continue;
                        const previous = rows[(row + neighbor.y) % rows.length]!;
                        value = Math.min(value, previous[nx * 4 + channel]! + neighbor.weight);
                    }
                    current[(left + x) * 4 + channel] = data[offset] = value;
                }
            }
            const encoded = Uint16Array.from(data, value => Math.max(0, Math.min(65535, Math.round(value))));
            yield { kind: "write", highDepth: true, position, data: new Uint8Array(encoded.buffer) };
            // The next raster sweep must read the fractions, not the rounded output plane.
            yield { kind: "write", evaluate: true, position, data: new Uint8Array(data.map(value => value / 257).buffer) };
        }
    }
}
