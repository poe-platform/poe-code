import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: -depth 8 rgba:-, hashed with SHA-256.
const fixtures = [
    ["logo", 640, 480, "b8ccd9e3e8d093405a2c4f79806f1dc3f76f89b9b9f7642b74760cc1493bf7ce", "256 0.894907 srgb(255,255,255)"],
    ["wizard", 480, 640, "2e34dd5d60e8561d75b78be12c51ef4e351d277cd572958dd8fbdb84ee550984", "256 0.853785 srgb(255,255,255)"],
    ["granite", 128, 128, "f3a768e24c505210ed38c2b8b53b52b796e581b35d28050a786bc0e17031f520", "12 0.697152 srgb(178,178,178)"],
    ["rose", 70, 46, "1252b2f3facc0fb67fcfacfc01938843566acbb9480bbe077a4c6f6af528eb4e", "3019 0.412341 srgb(246,47,55)"],
    ["netscape", 216, 144, "5af3cf46b652c3c6a8fa90ef07543c9513b34d8a07014627ab9506208dad72d4", "216 0.5 srgb(204,153,51)"]
] as const;

for (const mode of ["buffered", "retained", "command"] as const) {
    it.each(fixtures)(`reads the native %s image (${mode})`, async (name, width, height, hash, stats) => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const argv = [`${name}:`, "-write", "/image.png", "-format", "%wx%h %k %[fx:mean] %[pixel:p{35,23}]", "info:"];
        let stdout = "", stderr = "", exitCode: number;
        if (mode === "command") {
            const args = createCommandArguments(argv);
            ({ exitCode } = await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {},
                signal: new AbortController().signal, stdin: (async function* () {})(), fs: filesystem,
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }));
        } else {
            ({ exitCode, stdout, stderr } = await runMagickCli(argv, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" }));
        }
        expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: `${width}x${height} ${stats}`, stderr: "" });
        const image = decodeImage(mode === "buffered" ? files.get("/image.png")! : await readFuseFile(filesystem, "/image.png"));
        expect([image.width, image.height, image.hasAlpha]).toEqual([width, height, false]);
        expect(createHash("sha256").update(image.data).digest("hex")).toBe(hash);
    });
}

for (const mode of ["buffered", "retained"] as const) {
    it(`resizes the logo at its native size and preserves the source on repeated reads (${mode})`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const input = mode === "buffered" ? new Map<string, Uint8Array>() : { filesystem: (fixtureFs1), cwd: "/" };
        const result = await runMagickCli(["-size", "10x10", "LoGo:", "-resize", "50%", "logo:", "-format", "%wx%h ", "info:"], input);
        expect(result).toEqual({ exitCode: 0, stdout: "320x240 640x480 ", stderr: "" });
    });

    it.each([
        [["rose:[20x15+10+5]"], 20, 15, "538885a89c8209d7929c0db1bbb22566bd327b9257caa3b894748845fa30c36b"],
        [["-size", "200x100", "tile:granite:"], 200, 100, "279f494385d3af5b1d284fc44fbf6eb47f30056ff5c779f3fa11dd9180a8b584"]
    ] as const)(`preserves native crop/tile pixels for %j (${mode})`, async (args, width, height, hash) => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        expect(await runMagickCli([...args, "/image.png"], mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" }))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const image = decodeImage(mode === "buffered" ? files.get("/image.png")! : await readFuseFile(filesystem, "/image.png"));
        expect([image.width, image.height]).toEqual([width, height]);
        expect(createHash("sha256").update(image.data).digest("hex")).toBe(hash);
    });
}
