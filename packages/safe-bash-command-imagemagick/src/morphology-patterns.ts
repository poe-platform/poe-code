import { parseMagickGeometry } from "./index.js";

export interface MorphologyPattern {
    foreground: number[][];
    background: number[][];
}

// ImageMagick's morphology.c pattern sets, in native application order.
const patterns: Record<string, string> = {
    edges: "3<:0,nan,1,0,nan,1,0,nan,1",
    corners: "3>:nan,1,nan,0,nan,1,0,0,nan",
    diagonals: "3<:0,0,0,0,nan,1,1,1,nan;3<:0,0,1,0,nan,1,0,1,nan",
    lineends: "3>:0,0,nan,0,1,1,0,0,nan;3>:0,0,0,0,1,0,0,0,1",
    linejunctions: "3@:1,nan,1,nan,1,nan,nan,1,nan;3>:1,nan,nan,nan,1,nan,1,nan,1",
    ridges: "3x1>:0,1,0",
    convexhull: "3>:1,1,nan,1,0,nan,1,nan,0;3>:1,1,1,1,0,nan,nan,nan,0",
    skeleton: "3@:0,nan,1,0,nan,1,0,nan,1",
};

export function morphologyPatterns(spec: string): MorphologyPattern[] {
    const result: MorphologyPattern[] = [];
    for (const part of spec.split(";").map(part => part.trim()).filter(Boolean)) {
        const colon = part.indexOf(":"), name = (colon < 0 ? part : part.slice(0, colon)).toLowerCase();
        const numeric = "0123456789".includes(part[0] ?? " ");
        const geometryText = numeric ? part.slice(0, colon) : colon < 0 ? "" : part.slice(colon + 1);
        const geometry = parseMagickGeometry(geometryText.replaceAll("@", "").replace(",", "x"));
        if (!numeric && name !== "peaks") {
            const definition = Object.hasOwn(patterns, name) ? patterns[name] : undefined;
            if (!definition || geometry.width !== undefined || geometry.height !== undefined || geometry.hasOffset)
                throw new Error(`invalid morphology kernel '${part}'`);
            const expanded = morphologyPatterns(definition);
            // Named defaults already include their native rotations.
            result.push(...(name === "diagonals" ? [0, 4, 1, 5, 2, 6, 3, 7].map(index => expanded[index]!) : expanded));
            continue;
        }
        let width: number, height: number, x: number, y: number, values: number[];
        if (name === "peaks") {
            const outerRadius = Math.max(geometry.width ?? 0, geometry.height ?? 0);
            const innerRadius = Math.min(geometry.width ?? 0, geometry.height ?? 0);
            if (!Number.isFinite(outerRadius) || outerRadius > 500 || innerRadius < 0)
                throw new Error(`invalid morphology kernel '${part}'`);
            const outer = Math.trunc(outerRadius ** 2) || 11, inner = outerRadius < 1 ? 7 : Math.trunc(innerRadius ** 2);
            x = y = outerRadius < 1 ? 3 : Math.floor(outerRadius);
            width = height = x * 2 + 1;
            values = Array.from({ length: width * height }, (_, i) => {
                const distance = (i % width - x) ** 2 + (Math.floor(i / width) - y) ** 2;
                return distance === 0 ? 1 : inner < distance && distance <= outer ? 0 : NaN;
            });
        } else {
            width = geometry.width ?? 0;
            height = geometry.height ?? width;
            x = geometry.hasOffset ? geometry.x : Math.floor((width - 1) / 2);
            y = geometry.hasOffset ? geometry.y : Math.floor((height - 1) / 2);
            const cells = part.slice(colon + 1).trim().split(/[\s,]+/);
            if (colon < 0 || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
                || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= width || y < 0 || y >= height || cells.length !== width * height)
                throw new Error(`invalid morphology kernel '${part}'`);
            values = cells.map(cell => {
                if (cell.toLowerCase() === "nan" || cell === "-") return NaN;
                const value = Number(cell);
                if (value !== 0 && value !== 1) throw new Error(`unsupported non-flat morphology kernel '${part}'`);
                return value;
            });
        }
        const original = { width, height, x, y, values };
        const angles = geometryText.includes("@") ? [0, 45, 90, 135, 180, 225, 270, 315]
            : geometry.shrinkOnly ? [0, 90, 180, 270] : geometry.enlargeOnly ? [0, 180, 270, 90] : [0];
        for (const angle of angles) {
            ({ width, height, x, y, values } = original);
            if (angle % 90 !== 0) {
                if (width !== 3 || height !== 3) throw new Error("45 degree morphology rotations require a 3x3 kernel");
                const ring = [0, 1, 2, 5, 8, 7, 6, 3], rotated = values.slice();
                for (let i = 0; i < ring.length; i++) rotated[ring[(i + 1) % 8]!] = values[ring[i]!]!;
                const origin = ring.indexOf(y * width + x);
                if (origin >= 0) { const index = ring[(origin + 1) % 8]!; x = index % 3; y = Math.floor(index / 3); }
                values = rotated;
            }
            for (let turn = 0; turn < Math.floor(angle / 90); turn++) {
                const rotated = Array<number>(values.length);
                for (let row = 0; row < height; row++) for (let col = 0; col < width; col++)
                    rotated[col * height + height - 1 - row] = values[row * width + col]!;
                [x, y] = [height - 1 - y, x];
                [width, height] = [height, width];
                values = rotated;
            }
            if (angle > 0 && !geometry.enlargeOnly && width === original.width && height === original.height
                && x === original.x && y === original.y && values.every((value, i) => Object.is(value, original.values[i]))) break;
            const radius = Math.max(y, height - 1 - y);
            const foreground: number[][] = Array.from({ length: radius * 2 + 1 }, () => []);
            const background: number[][] = Array.from({ length: radius * 2 + 1 }, () => []);
            for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
                const value = values[row * width + col];
                if (value === 1 || value === 0) (value === 1 ? foreground : background)[row - y + radius]!.push(col - x);
            }
            result.push({ foreground, background });
        }
    }
    if (result.length === 0) throw new Error(`invalid morphology kernel '${spec}'`);
    return result;
}
