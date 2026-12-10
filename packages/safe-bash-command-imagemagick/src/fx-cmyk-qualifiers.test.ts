import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const [label, pixels, expected] of [
    ["reported ink", [255, 255, 255, 10, 255, 255, 255, 50, 255, 255, 255, 10, 255, 255, 255, 200], ["1", "1", "1", "0.0392157"]],
    ["distinct inks", [51, 102, 153, 204], ["0.2", "0.4", "0.6", "0.8"]],
] as const) {
    it.each(["c", "m", "y", "r", "g", "b", "k", "u.c", "u.m", "u.y", "u.r", "u.g", "u.b", "u.k"])(`${label}: evaluates %s through the public command`, async qualifier => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const header = new TextEncoder().encode(`P7\nWIDTH ${pixels.length / 4}\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE CMYK\nENDHDR\n`);
        await writeFuseFile(filesystem, "/ink.pam", Uint8Array.from([...header, ...pixels]));
        await writeFuseFile(filesystem, "/out", new TextEncoder().encode("KEEP"));
        const argumentValues = createCommandArguments(["ink.pam", "-format", `%[fx:${qualifier}]`, "info:out"]);
        let stderr = "";
        const result = await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues,
            fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), registerCleanup() {},
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const symbol = qualifier.at(-1)!;
        const channel = symbol === "k" ? 3 : ["cr", "mg", "yb"].findIndex(aliases => aliases.includes(symbol));
        expect(new TextDecoder().decode(await readFuseFile(filesystem, "/out"))).toBe(expected[channel]);
    });
}

for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each([
        { operation: [], format: "c=%[fx:c] m=%[fx:m] y=%[fx:y] k=%[fx:k]", expected: "c=0.1 m=0.2 y=0.3 k=0.4" },
        { operation: ["-fx", "c+m"], format: "%[fx:u.c]", expected: "0.3" },
        { operation: ["-fx", "y"], format: "%[fx:u.y]", expected: "0.3" },
    ])(`${mode}: evaluates bare CMYK symbols $operation $format`, async ({ operation, format, expected }) => {
        const args = ["xc:cmyk(10%,20%,30%,40%)", ...operation, "-format", format, "info:"];
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const result = mode === "sync" ? runConvertCliSync(args, new Map())
            : await runConvertCli(args, mode === "retained" ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: expected });
    });
}
