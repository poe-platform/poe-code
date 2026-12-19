import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import reference from "./fixtures/dpx.json" with { type: "json" };
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

const bytes = new Uint8Array(gunzipSync(Buffer.from(reference.input, "base64")));
for (const input of ["input.dpx", "dpx:input.dpx", "DPX:input.dpx"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.dpx", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "DPX 64 64;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(createHash("sha256").update(decodeImage(files.get("out.png")!).data).digest("hex")).toBe(reference.sha256);
    });
    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.dpx", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "DPX 64 64;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(createHash("sha256").update(decodeImage(await readFuseFile(filesystem, "/out.png")).data).digest("hex")).toBe(reference.sha256);
    });
}
it("leaves existing output intact when DPX samples are truncated", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.dpx", bytes.subarray(0, -1));
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    expect(await runConvertCli(["dpx:input.dpx", "-depth", "8", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
});
