import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

const native = readFileSync(new URL("../../image-ast/src/fixtures/miff/exif-xmp.miff", import.meta.url));
const artist = Buffer.from(native.toString("latin1").replace("exif:Artist=me", "exif:Artist=us").replace("me\0", "us\0"), "latin1");
const profiled = Buffer.concat([native, artist]);
const stripped = Buffer.concat(["me", "us"].map(name => Buffer.concat([
    Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=1 rows=1 depth=8\ncolorspace=sRGB\nexif:Artist=${name}\n\f\n:\x1a`),
    Buffer.alloc(4)
])));

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    for (const [profiles, bytes] of [["exif,xmp", profiled], ["", stripped]] as const) {
        it.each(["format", "summary", "verbose", "[0]", "[1]", "[1,0]"])(`${mode}: identifies MIFF frames with profiles '${profiles}' (%s)`, async output => {
            const files = new Map([["/input.miff", bytes]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/input.miff", bytes);
            const original = bytes.slice();
            const selection = output.startsWith("[") ? output : "";
            const args = [...(output === "summary" ? [] : output === "verbose" ? ["-verbose"] : ["-format", "%s|%n|%[profiles]|%[exif:Artist]\n"]), `/input.miff${selection}`];
            let stdout = "", stderr = "";
            const result = mode === "command" ? await createIdentifyCommand().execute({
                command: "identify", args, cwd: "/", env: {}, fs: filesystem,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : mode === "sync" ? runIdentifyCliSync(args, files)
                : await runIdentifyCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            if ("stdout" in result) { stdout = result.stdout; stderr = result.stderr; }
            expect(result.exitCode).toBe(0);
            expect(stderr).toBe("");
            if (output === "summary") {
                expect(stdout.trimEnd().split("\n").map(line => line.split(" ").slice(0, 3).join(" ")))
                    .toEqual(["/input.miff[0] MIFF 1x1", "/input.miff[1] MIFF 1x1"]);
            } else if (output === "verbose") {
                expect(stdout.split("\n").filter(line => line.startsWith("  Geometry:")))
                    .toEqual(["  Geometry: 1x1+0+0", "  Geometry: 1x1+0+0"]);
                expect(stdout.indexOf("exif:Artist: me")).toBeGreaterThan(-1);
                expect(stdout.indexOf("exif:Artist: us")).toBeGreaterThan(stdout.indexOf("exif:Artist: me"));
            } else {
                const scenes = output === "[0]" ? [0] : output === "[1]" ? [1] : output === "[1,0]" ? [1, 0] : [0, 1];
                expect(stdout).toBe(scenes.map(scene => `${scene}|${scenes.length}|${profiles}|${scene === 0 ? "me" : "us"}\n`).join(""));
            }
            expect(files.get("/input.miff")).toEqual(original);
            expect(await readFuseFile(filesystem, "/input.miff")).toEqual(new Uint8Array(original));
        });
    }
}
