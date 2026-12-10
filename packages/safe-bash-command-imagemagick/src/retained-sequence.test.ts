import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runMagickCli } from "./index.js";

const operations = [
    ...["Mean", "Median", "Min", "Max", "Add", "Sum", "Abs", "Subtract", "Divide", "Multiply", "m-e_a-n"].map(op => ["-evaluate-sequence", op]),
    ["-poly", "0.5,1,0.5,2"], ["-clut"], ["-channel", "RA", "-hald-clut"], ["-combine"], ["-channel", "RGBA", "-separate", "-combine"], ["-separate", "-append"], ["-morph", "2", "-append"]
];
for (const operation of operations)
for (const magick of [false, true])
it(`retains ${operation.join(" ")} via ${magick ? "magick" : "convert"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    for (let frame = 0; frame < 4; frame++) {
        const width = frame % 2 ? 11 : 13, height = 7 + frame;
        const bytes = await sharp(Uint8Array.from({ length: width * height * 4 }, (_, index) => (index * 73 + frame * 31) % 256), { raw: { width, height, channels: 4 } }).png().toBuffer();
        files.set("f" + frame, bytes); await writeFuseFile(fs, "/f" + frame, bytes);
    }
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file sequence I/O forbidden"); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const args = ["f0", "f1", "f2", "f3", ...operation, "out.png"], expected = await runConvertCli(args, files);
    expect(expected.exitCode).toBe(0);
    expect(await (magick ? runMagickCli : runConvertCli)(magick ? ["convert", ...args] : args, { filesystem, cwd: "/" })).toEqual(expected);
    const outputs = [...files.keys()].filter(path => path.startsWith("out"));
    for (const path of outputs) expect(decodeImage(await readFuseFile(fs, `/${path}`))).toEqual(decodeImage(files.get(path)!));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["f0", "f1", "f2", "f3", ...outputs].sort());
});

it("preserves stable median ordering after frame metadata eviction", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args: string[] = [];
    for (let frame = 0; frame < 141; frame++) {
        const bytes = await sharp(Uint8Array.of(frame, 255 - frame, 0, 19), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
        await writeFuseFile(fs, "/f" + frame, bytes); args.push("f" + frame);
    }
    const result = await runConvertCli([...args, "-evaluate-sequence", "Median", "out.png"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect(decodeImage(await readFuseFile(fs, "/out.png")).data).toEqual(Uint8Array.of(70, 185, 0, 19));
    expect((await readFuseDirectory(fs, "/")).length).toBe(142);
});

it.each([["-evaluate-sequence", "Median"], ["-poly", "0.5,1,0.5,2"]])("cancels %s output before publication and removes caller scratch", async (operation, argument) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = await sharp({ create: { width: 271, height: 277, channels: 3, background: "red" } }).png().toBuffer(), controller = new AbortController(), failure = new Error("cancel sequence");
    await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/output.png", new TextEncoder().encode("previous"));
    let writes = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "write") return async (...args: Parameters<NonNullable<typeof target.write>>) => { const written = await target.write!(...args); if (++writes === 8) controller.abort(failure); return written; };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    await expect(runConvertCli(["input", "+clone", "-morph", "3", operation, argument, "output.png"], { filesystem, cwd: "/" }, undefined, controller.signal)).rejects.toBe(failure);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/output.png"))).toBe("previous");
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "output.png"]);
});
