import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";

/** ImageMagick pixel-cache admission limits, independent of host sandbox ceilings. */
export class MagickResourceLimits {
    private readonly limits = new Map<string, number>();
    private readonly started = Date.now();

    set(resource: string | undefined, value: string | undefined): void {
        const name = resource?.toLowerCase() ?? "";
        if (!["thread", "memory", "map", "disk", "area", "width", "height", "list-length", "file", "time"].includes(name))
            throw new Error(`unsupported resource type '-limit' '${resource ?? ""}'`);
        let amount = NaN;
        const text = value?.trim().toLowerCase() ?? "";
        if (text === "unlimited") amount = Infinity;
        else if (text) {
            let end = 0;
            while (end < text.length && (text[end]! >= "0" && text[end]! <= "9" || text[end] === ".")) end++;
            const suffix = text.slice(end);
            const power = ["k", "m", "g", "t", "p", "e"].indexOf(suffix[0] ?? "") + 1;
            if (suffix === "" || suffix === "b") amount = Number(text.slice(0, end));
            else if (power && [suffix[0], `${suffix[0]}b`, `${suffix[0]}ib`].includes(suffix))
                amount = Number(text.slice(0, end)) * (suffix.endsWith("ib") ? 1024 : 1000) ** power;
            if (!end || !Number.isFinite(amount) || amount < 0) amount = NaN;
        }
        if (Number.isNaN(amount) || name === "thread" && amount !== Infinity && (!Number.isSafeInteger(amount) || amount < 1))
            throw new Error(`invalid argument for option '-limit' '${value ?? ""}'`);
        if (name !== "thread" && name !== "map" && name !== "file") this.limits.set(name, amount);
    }

    jpegOptimizeCoding(image: { width: number; height: number; space: string }): boolean {
        this.checkTime();
        const pixels = image.width * image.height;
        const components = image.space === "b-w" || image.space === "grey16" ? 1 : image.space === "cmyk" ? 4 : 3;
        const memory = Math.min(defaultStorageCacheBytes, this.limits.get("memory") ?? Infinity);
        // Match ImageMagick's sample-storage admission. The same bounded image
        // footprint also bounds the encoder's additional histogram pass.
        const bytes = pixels * components;
        const cached = pixels <= (this.limits.get("area") ?? Infinity) && pixels * 32 <= memory ? pixels * 32 : 0;
        return Number.isSafeInteger(bytes) && bytes <= memory - cached;
    }

    get active(): boolean { return this.limits.size > 0; }

    checkTime(): void {
        const seconds = this.limits.get("time");
        if (seconds !== undefined && Date.now() - this.started >= seconds * 1000)
            throw new Error("time resource limit exceeded");
    }

    checkCount(count: number): void {
        if (count > (this.limits.get("list-length") ?? Infinity)) throw new Error("list-length resource limit exceeded");
    }

    checkStorage(bytes: number): void {
        this.checkTime();
        const memory = Math.min(defaultStorageCacheBytes, this.limits.get("memory") ?? Infinity);
        if (bytes > memory + (this.limits.get("disk") ?? Infinity)) throw new Error("disk resource limit exceeded (scratch storage)");
    }

    check(images: Iterable<{ width: number; height: number }>, backed = false): void {
        if (!this.active) return;
        this.checkTime();
        let count = 0, memory = 0, disk = 0;
        for (const image of images) {
            this.checkCount(++count);
            if (image.width > (this.limits.get("width") ?? Infinity)) throw new Error("width resource limit exceeded");
            if (image.height > (this.limits.get("height") ?? Infinity)) throw new Error("height resource limit exceeded");
            const pixels = image.width * image.height;
            // Reserve four double-precision channels, including inactive alpha.
            const bytes = pixels * 32;
            if (pixels <= (this.limits.get("area") ?? Infinity) && memory + bytes <= (Math.min(backed ? defaultStorageCacheBytes : Infinity, this.limits.get("memory") ?? Infinity))) memory += bytes;
            else {
                if (!backed) throw new Error("memory resource limit exceeded (buffered pixel cache)");
                // Mapped caches also consume disk; SafeFS does not use native mmap
                // or native cache file descriptors, so map/file caps are satisfied.
                disk += bytes;
                if (disk > (this.limits.get("disk") ?? Infinity)) throw new Error("disk resource limit exceeded (pixel cache)");
            }
        }
    }
}
