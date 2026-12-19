import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli } from "./index.js";
import cases from "./gif-selected-background-cases.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI recordings. Compose decoded patches here so the
// product's coalescing implementation cannot hide an incorrect GIF background.
function playback(bytes: Uint8Array) {
    const metadata = decodeImage(bytes, { coalesce: false });
    const { width, height } = metadata.virtualCanvas!;
    const background = [...bytes.subarray(13 + bytes[11]! * 3, 16 + bytes[11]! * 3), 255];
    let canvas = new Uint8Array(width * height * 4);
    const frames: number[][] = [], disposals: number[] = [];
    for (let page = 0; page < metadata.delay!.length; page++) {
        const frame = decodeImage(bytes, { coalesce: false, page });
        const before = canvas.slice(), { x, y } = frame.virtualCanvas!;
        for (let row = 0; row < frame.height; row++) for (let col = 0; col < frame.width; col++) {
            const at = (row * frame.width + col) * 4;
            if (frame.data[at + 3]) canvas.set(frame.data.subarray(at, at + 4), ((y + row) * width + x + col) * 4);
        }
        frames.push([...canvas]);
        disposals.push(frame.disposal as number);
        if (frame.disposal === 3) canvas = before;
        else if (frame.disposal === 2) {
            for (let row = 0; row < frame.height; row++) for (let col = 0; col < frame.width; col++) {
                canvas.set(background, ((y + row) * width + x + col) * 4);
            }
        }
    }
    return { background, frames, disposals };
}

for (const retained of [false, true]) for (const delay7 of [false, true]) {
    it.each(cases)(`retains selected $disposal GIF backgrounds (multi=$multi, retained=${retained}, delay7=${delay7})`, async test => {
        const files = new Map(Object.entries(test.files).map(([path, hex]) => [path, Buffer.from(hex!, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const args = [...test.args];
        if (delay7) args.splice(args.indexOf("-coalesce") + 1, 0, "-set", "delay", "7");
        expect(await runConvertCli(args, retained ? { filesystem, cwd: "/" } : files)).toMatchObject({ exitCode: 0, stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
        const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        const meta = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(raw).toString("hex")).toBe(test.raw);
        const expectedMeta = test.meta.split(";").filter(Boolean).map(frame => {
            const [scene, geometry, delay] = frame.split(":");
            return `${scene}:${geometry}:${delay7 ? 7 : delay};`;
        }).join("");
        expect(Buffer.from(meta).toString()).toBe(expectedMeta);
        const decoded = decodeImage(output, { animated: true });
        const delays = test.meta.split(";").filter(Boolean).map(frame => delay7 ? 70 : Number(frame.split(":")[2]) * 10);
        expect(decoded).toMatchObject({ width: 3, height: 2 * delays.length, delay: delays, loop: 3 });
        const rendered = playback(output);
        expect(rendered.background).toEqual([120, 180, 40, 255]);
        // The only transparent raw pixel exposes green after Background disposal.
        const expected = Buffer.from(test.raw, "hex");
        for (let at = 0; at < expected.length; at += 4) if (expected[at + 3] === 0) expected.set([120, 180, 40, 255], at);
        expect(rendered.frames.flat()).toEqual([...expected]);
        if (!test.multi) expect(rendered.disposals).toEqual(test.disposal === "Background" ? [1, 2, 2] : [1, 1, 1]);
    });
}
