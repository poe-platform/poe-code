import type { MagickResourceLimits } from "./resource-limits.js";

export function ashlarOutput(spec: string): { path: string; geometry?: string } | undefined {
    if (!spec.toLowerCase().startsWith("ashlar:")) return undefined;
    const target = spec.slice(7), bracket = target.lastIndexOf("[");
    if (bracket < 0) return { path: target };
    if (!target.endsWith("]")) throw new Error("invalid ASHLAR output geometry");
    return { path: target.slice(0, bracket), geometry: target.slice(bracket + 1, -1) };
}

/** Native ASHLAR packs height-sorted rectangles along a skyline, trying 100% down to 5%. */
export function* ashlarLayout(images: readonly { width: number; height: number }[], geometry: { width?: number; height?: number; x: number; y: number } | undefined,
    resources: MagickResourceLimits, backed: boolean, bestFit: boolean): Generator<void, {
        width: number; height: number; tiles: { index: number; width: number; height: number; x: number; y: number }[];
    }, void> {
    const width = geometry ? geometry.width ?? 0 : Math.floor(images.reduce((sum, image) => sum + image.width, 0) / 7);
    const height = geometry ? geometry.height ?? 0 : Math.floor(images.reduce((sum, image) => sum + image.height, 0) / 7);
    const borderX = geometry?.x ?? Math.floor(width ** 0.4), borderY = geometry?.y ?? Math.floor(height ** 0.4);
    if (![width, height, borderX, borderY].every(Number.isSafeInteger) || width <= 0 || height <= 0 || borderX < 0 || borderY < 0)
        throw new Error("negative, zero or invalid ASHLAR image geometry");
    if (!Number.isSafeInteger(width * height * 32) || width * height * 32 > 0x7fffffff)
        throw new Error("ASHLAR canvas dimensions exceed resource limits");
    resources.check([{ width, height }], backed);
    resources.checkCount(images.length);
    for (let scale = 20; scale > 0; scale--) {
        const tiles = images.map((image, index) => ({ index,
            width: Math.floor(0.05 * scale * image.width + 2 * borderX),
            height: Math.floor(0.05 * scale * image.height + 2 * borderY), x: 0, y: 0
        })).sort((a, b) => b.height - a.height || b.width - a.width);
        let skyline = [{ x: 0, y: 0 }, { x: width, y: Infinity }], fits = true;
        for (const tile of tiles) {
            resources.checkTime();
            yield;
            let bestX = 0, bestY = Infinity, bestWaste = Infinity;
            if (tile.width <= width && tile.height <= height) {
                const candidates = skyline.map(node => node.x);
                if (bestFit) for (const node of skyline) candidates.push(node.x - tile.width);
                for (const x of candidates) {
                    if (x < 0 || x + tile.width > width) continue;
                    let y = 0, area = 0;
                    for (let i = 0; i < skyline.length - 1; i++) {
                        resources.checkTime();
                        yield;
                        const node = skyline[i]!, span = Math.min(x + tile.width, skyline[i + 1]!.x) - Math.max(x, node.x);
                        if (span <= 0) continue;
                        y = Math.max(y, node.y);
                        area += span * node.y;
                    }
                    const waste = y * tile.width - area;
                    if ((!bestFit || y + tile.height <= height) && (y < bestY || bestFit && y === bestY && (waste < bestWaste || waste === bestWaste && x < bestX))) {
                        bestX = x; bestY = y; bestWaste = waste;
                    }
                }
            }
            if (bestY + tile.height > height || tile.width <= 2 * borderX || tile.height <= 2 * borderY) { fits = false; break; }
            tile.x = bestX; tile.y = bestY;
            const end = bestX + tile.width;
            let endY = 0;
            for (const node of skyline) if (node.x <= end) endY = node.y;
            skyline = [...skyline.filter(node => node.x < bestX), { x: bestX, y: bestY + tile.height },
                { x: end, y: endY }, ...skyline.filter(node => node.x > end)];
        }
        if (fits) return { width, height, tiles: tiles.sort((a, b) => a.index - b.index).map(tile => ({ ...tile,
            width: tile.width - 2 * borderX, height: tile.height - 2 * borderY, x: tile.x + borderX, y: tile.y + borderY
        })) };
    }
    throw new Error("unable to fit ASHLAR images within output geometry");
}
