import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import sharp, { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-37 and independently confirmed with 7.1.2-35 Q16-HDRI.
const samples = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/morph-gif-alpha.json.gz", import.meta.url))).toString()) as {
    name: string; args: string[]; files: Record<string, string>;
    expected: { w: number; h: number; x: number; y: number; pw: number; ph: number; delay: number; dispose: number; patch: string; visible: string }[];
}[];

function normalizedHex(data: Uint8Array): string {
    const bytes = data.slice();
    for (let i = 0; i < bytes.length; i += 4) if (bytes[i + 3] === 0) bytes.fill(0, i, i + 3);
    return Buffer.from(bytes).toString("hex");
}

for (const retained of [false, true])
it.each(samples)(`keeps half-opacity morph GIF patches transparent: $name (retained=${retained})`, async sample => {
    const files = new Map(Object.entries(sample.files).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const result = retained ? await runMagickCli(sample.args, { filesystem, cwd: "/" }) : await runConvertCli(sample.args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const gif = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(sample.expected.length);
    for (const [page, expected] of sample.expected.entries()) {
        const patch = decodeImage(gif, { page, coalesce: false });
        const display = decodeImage(gif, { page });
        expect([patch.width, patch.height, patch.virtualCanvas?.x ?? 0, patch.virtualCanvas?.y ?? 0]).toEqual([expected.pw, expected.ph, expected.x, expected.y]);
        expect([display.width, display.height]).toEqual([expected.w, expected.h]);
        expect(normalizedHex(patch.data)).toBe(expected.patch);
        expect(normalizedHex(display.data)).toBe(expected.visible);
        expect(patch.delay?.[page]).toBe(expected.delay * 10);
        expect(patch.disposal).toBe(expected.dispose);
    }
    for (const [path, hex] of Object.entries(sample.files)) {
        expect(Buffer.from(retained ? await readFuseFile(filesystem, path) : files.get(path)!).toString("hex")).toBe(hex);
    }
});

for (const dither of [[], ["+dither"], ["-dither", "FloydSteinberg"]])
it(`classifies half and neighboring morph alpha without altering working pixels (${dither.join(" ") || "default"})`, () => {
    const sample = samples[0]!;
    for (const count of [1, 2]) {
        const files = new Map(Object.entries(sample.files).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
        const args = ["/f0.pam", "/f1.pam", "-morph", String(count), ...dither, "-write", "/out.gif", "/out-%d.png"];
        expect(runMagickCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        const gif = files.get("/out.gif")!;
        for (let page = 0; page < count + 2; page++) {
            const alpha = page / (count + 1) > 0.5 ? 255 : 0;
            expect([...decodeImage(gif, { page, coalesce: false }).data].filter((_, i) => i % 4 === 3)).toEqual(Array(8).fill(alpha));
            expect([...decodeImage(files.get(`/out-${page}.png`)!).data].filter((_, i) => i % 4 === 3)).toEqual(Array(8).fill(Math.round(page / (count + 1) * 255)));
        }
    }
});

for (const retained of [false, true])
it(`retains fractional morph alpha in animated APNG output (retained=${retained})`, async () => {
    const sample = samples[0]!;
    const files = new Map(Object.entries(sample.files).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = [...sample.args.slice(0, -1), "APNG:/out.png"];
    expect(await runMagickCli(args, retained ? { filesystem, cwd: "/" } : files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await runMagickCli(["APNG:/out.png", "/frame-%d.png"], retained ? { filesystem, cwd: "/" } : files)).toMatchObject({ exitCode: 0, stderr: "" });
    const output = retained ? await readFuseFile(filesystem, "/frame-1.png") : files.get("/frame-1.png")!;
    expect([...decodeImage(output).data].filter((_, i) => i % 4 === 3)).toEqual(Array(8).fill(128));
});

it("bounds morph GIF storage and releases it on success, budget refusal, and cancellation", async () => {
    const sample = samples[1]!;
    let checkpoints = 0, reservations = 0;
    for (const outcome of ["success", "memory", "cpu", "cancel"]) {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, hex] of Object.entries(sample.files)) await writeFuseFile(filesystem, path, Buffer.from(hex, "hex"));
        const original = Uint8Array.of(1, 2, 3);
        await writeFuseFile(filesystem, "/out.raw", original);
        const controller = new AbortController(), reason = new Error(outcome);
        const stdout = vi.fn(async () => {}), stderr = vi.fn(async () => {});
        const argumentValues = createCommandArguments(sample.args);
        let live = 0, peak = 0, checks = 0, calls = 0;
        const result = createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: controller.signal, stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr },
            checkBudget() {
                if (++checks === Math.ceil(checkpoints * 0.8)) {
                    if (outcome === "cpu") throw reason;
                    if (outcome === "cancel") controller.abort(reason);
                }
            },
            memoryBudget: { reserve(bytes) {
                if (++calls === Math.ceil(reservations * 0.8) && outcome === "memory") throw reason;
                live += bytes;
                peak = Math.max(peak, live);
                expect(live).toBeLessThanOrEqual(8 * 1024 * 1024);
                return () => { live -= bytes; };
            } },
        });
        if (outcome === "success") {
            expect(await result).toEqual({ exitCode: 0 });
            checkpoints = checks; reservations = calls;
            expect(checkpoints).toBeGreaterThan(10);
            expect(reservations).toBeGreaterThan(2);
        } else {
            await expect(result).rejects.toBe(reason);
            expect(await readFuseFile(filesystem, "/out.raw")).toEqual(original);
        }
        expect(peak).toBeGreaterThan(0);
        expect(live).toBe(0);
        expect(stdout).not.toHaveBeenCalled();
        expect(stderr).not.toHaveBeenCalled();
    }
});
