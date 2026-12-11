import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/raw-rgba8.png", import.meta.url));
const cases = { rgb: "123456abcdef", rgba: "12345680abcdef40", bgr: "563412efcdab", gray: "2fc8", graya: "2f80c840" };
for (const [coder, hex] of Object.entries(cases)) {

        it.each([`out.${coder}`, `${coder.toUpperCase()}:out.bin`, `${coder}:-`])(`sync: writes ${coder} bytes to %s`, async target => {

            const files = new Map([["in.png", new Uint8Array(input)]]);

            const args = ["in.png", target];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            const bytes = path === "-" ? result.stdoutBytes : files.get(path);
            expect(Buffer.from(bytes!).toString("hex")).toBe(hex);
            expect([...files.keys()].sort()).toEqual(path === "-" ? ["in.png"] : ["in.png", path].sort());
        });
        it(`sync: supports intermediate ${coder} writes`, async () => {

            const files = new Map([["in.png", new Uint8Array(input)]]);

            const args = ["in.png", "-write", `${coder}:out.bin`, "null:"];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(Buffer.from(files.get("out.bin")!).toString("hex")).toBe(hex);
        });

}
it("streams raw bytes through the command stdout", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/in.png", input);
    const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(["in.png", "rgba:-"]).args,
        cwd: "/", env: {}, fs:fs, stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write(bytes) { errors.push(bytes); } }
    });
    expect(Buffer.concat(errors).toString()).toBe(""); expect(result.exitCode).toBe(0);
    expect(Buffer.concat(chunks).toString("hex")).toBe(cases.rgba);
});

    it.each(Object.entries({"rgb":"34127856bc9a","rgba":"34127856bc9af0de","bgr":"bc9a78563412","gray":"e14c","graya":"e14cf0de"}))(`sync: preserves 16-bit %s samples`, async (coder, hex) => {
        const png = readFileSync(new URL("./fixtures/raw-rgba16.png", import.meta.url));
        const files = new Map([["in.png", new Uint8Array(png)]]);

        const args = ["in.png", `${coder}:-`];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(hex);
    });
