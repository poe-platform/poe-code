import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCliSync } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));

for (const mode of ["buffered", "command"] as const) {
    for (const coder of ["label", "caption"]) {
        it(`${mode}: anchors a SouthEast ${coder} at the right pixel`, async () => {
            const argv = ["-font", "/DejaVuSans.ttf", "-pointsize", "11", "-density", "72",
                "-fill", "#123456", "-background", "white", "-gravity", "SouthEast", "-size", "48x32",
                `${coder}:A`, "-write", "png32:/out.gif", "-depth", "8", "-write", "rgba:/out.raw",
                "-format", "%wx%h%O:%z;", "info:/out.meta"];
            const files = new Map([["/DejaVuSans.ttf", font]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/DejaVuSans.ttf", font);
            let stderr = "";
            const result = mode === "buffered" ? runMagickCliSync(argv, files) : await createMagickCommand().execute({
                command: "magick", args: createCommandArguments(argv).args, cwd: "/", env: {}, fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(value) { stderr += value; } }
            });
            expect(result.exitCode, "stderr" in result ? result.stderr : stderr).toBe(0);
            const pixels = mode === "buffered" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
            const meta = mode === "buffered" ? files.get("/out.meta")! : await readFuseFile(fs, "/out.meta");
            expect(new TextDecoder().decode(meta)).toBe("48x32+0+0:8;");
            expect(pixels.length).toBe(48 * 32 * 4);
            const ink = Array.from({ length: 48 * 32 }, (_, i) => i).filter(i => pixels[i * 4] !== 255);
            expect([
                Math.min(...ink.map(i => i % 48)), Math.min(...ink.map(i => Math.floor(i / 48))),
                Math.max(...ink.map(i => i % 48)), Math.max(...ink.map(i => Math.floor(i / 48)))
            ]).toEqual([39, 21, 46, 28]);
            // Identical RGBA recorded from ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
            expect(createHash("sha256").update(pixels).digest("hex")).toBe("9f667bb2c2cdf6e59008f946ca51c3ea31a1f8ea508c65f45b3ad46496307c9f");
        });
    }
}
