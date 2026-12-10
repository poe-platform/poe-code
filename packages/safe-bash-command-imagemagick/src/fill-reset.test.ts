import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI point-drawing outputs.
const unchanged = "07305982abd4fd264f78a1caf31c456e97c0e9123b648db6";
const red = "ff0000ffabd4fd264f78a1caf31c456e97c0e9123b648db6";

for (const command of ["magick", "mogrify"])
for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    it.each([
        { fill: ["-fill", "red", "+fill"], expected: unchanged },
        { fill: ["-fill", "none"], expected: unchanged },
        { fill: ["-fill", "red"], expected: red },
        { fill: [], expected: "000000ffabd4fd264f78a1caf31c456e97c0e9123b648db6" },
        { fill: ["+fill"], expected: unchanged },
        { fill: ["+fill", "-fill", "red"], expected: red },
    ])(`${command} ${mode}: point drawing with $fill`, async ({ fill, expected }) => {
        const input = Buffer.concat([
            Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
            Buffer.from(Array.from({ length: 24 }, (_, i) => (i * 41 + 7) % 256)),
        ]);
        const destination = command === "mogrify" ? "im.rgba" : "out";
        const files = new Map([["im.pam", input], [destination, Buffer.from("KEEP")]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, `/${path}`, bytes);
        const options = [...fill, "-draw", "point 0,0", "-depth", "8"];
        const argv = command === "mogrify" ? ["mogrify", ...options, "-format", "rgba", "im.pam"]
            : ["im.pam", ...options, "rgba:out"];
        const argumentValues = createCommandArguments(argv);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, `/${destination}`) : files.get(destination)!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
}
