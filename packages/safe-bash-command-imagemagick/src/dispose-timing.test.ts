import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";

// ImageMagick 7.1.2-37 Q16-HDRI recordings, independently checked against the GIF frames.
const samples = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/dispose-timing.json.gz", import.meta.url))).toString()) as {
    name: string; gif: string; metadata: string;
}[];

for (const retained of [false, true])
it.each(samples)(`preserves each disposed frame's metadata: $name (retained=${retained})`, async sample => {
    const input = new Uint8Array(Buffer.from(sample.gif, "hex"));
    const files = new Map([["/in.gif", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", input);

    const result = await runConvertCli([
        "/in.gif", "-layers", "Dispose", "-format", "%s|%w,%h|%W,%H|%X,%Y|%T|%D;",
        "-write", "info:/out.meta", "+append", "-depth", "8", "RGBA:/out.raw",
    ], retained ? { filesystem: fs, cwd: "/" } : files);

    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const metadata = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
    expect(new TextDecoder().decode(metadata)).toBe(sample.metadata);
});
