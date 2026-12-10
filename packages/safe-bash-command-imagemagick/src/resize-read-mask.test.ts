import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync", "command"] as const) {
    it.each([
        { operation: "-sample", geometry: "2x2!", removal: "none", expected: "2x2 0.823529" },
        { operation: "-resize", geometry: "2x2!", removal: "none", expected: "2x2 0.771323" },
        { operation: "-scale", geometry: "2x2!", removal: "none", expected: "2x2 0.754902" },
        { operation: "-thumbnail", geometry: "2x2!", removal: "none", expected: "2x2 0.778638" },
        { operation: "-sample", geometry: "2x2!", removal: "before", expected: "2x2 0.411765" },
        { operation: "-sample", geometry: "2x2!", removal: "after", expected: "2x2 0.411765" },
        { operation: "-sample", geometry: "4x3!", removal: "none", expected: "4x3 0.527059" },
    ])(`uses the resized read mask for $operation $geometry (removal=$removal, ${mode})`, async ({ operation, geometry, removal, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
        const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
        const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 0, 0, 255, 255])]);
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
        const args = ["/in.ppm", "-read-mask", "/mask.pgm", ...(removal === "before" ? ["+read-mask"] : []), operation, geometry, ...(removal === "after" ? ["+read-mask"] : []), "-format", "%wx%h %[fx:mean.r]", "info:/out"];
        const argumentValues = createCommandArguments(args);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect({ exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
}
