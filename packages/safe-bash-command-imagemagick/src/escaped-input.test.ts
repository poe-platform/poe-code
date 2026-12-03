import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained", "magick", "convert", "fallback"] as const) {
    for (const name of ["input.png", "-input.png", "-exit", "--"]) {
        for (const operation of ["missing-output", "resize", "control", "repeated", "prior-effects", "literal-output", "leading-operator"] as const) {
            if (operation === "leading-operator" && mode !== "convert") continue;
            it(`${mode}: -- escapes one ${name} input (${operation})`, async () => {
                const input = await sharp(new Uint8Array(8 * 6 * 4).fill(255), { raw: { width: 8, height: 6, channels: 4 } }).png().toBuffer();
                const sentinel = new TextEncoder().encode("preserve existing output");
                const outputName = operation === "literal-output" ? "-strip" : "result.png";
                const files = new Map([[name, input], [outputName, sentinel]]);
                const memory = new MemoryFileSystem();
                const filesystem = mode === "fallback" ? new Proxy(memory, { get(target, key) {
                    if (key === "capabilities") return undefined;
                    const value = Reflect.get(target, key, target);
                    return typeof value === "function" ? value.bind(target) : value;
                } }) : memory;
                for (const [path, bytes] of files) await filesystem.writeFile(`/${path}`, bytes);
                const fails = operation === "missing-output" || operation === "prior-effects";
                const args = [...(operation === "leading-operator" ? ["-resize", "50%"] : []), ...(operation === "missing-output" && name === "input.png" ? [] : ["--"]), name,
                    ...(operation === "prior-effects" ? ["-write", "copy.png", "-print", "prior output"] : []),
                    ...(fails ? ["--"] : operation === "resize" ? ["-resize", "50%"] : operation === "repeated" ? ["--", name, "-delete", "1", "-resize", "50%"] : []),
                    outputName];
                const argumentValues = createCommandArguments(args);
                let stdout = "", stderr = "";
                const result = mode === "magick" || mode === "convert" || mode === "fallback"
                    ? await (mode === "convert" ? createConvertCommand() : createMagickCommand()).execute({
                        command: mode === "convert" ? "convert" : "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
                        signal: new AbortController().signal, stdin: (async function* () {})(),
                        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
                    }) : mode === "sync" ? runMagickCliSync(args, files)
                        : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
                const read = async (path: string) => mode === "buffered" || mode === "sync" ? files.get(path) : filesystem.readFile(`/${path}`);
                expect(result.exitCode).toBe(fails ? 11 : 0);
                expect("stdout" in result ? result.stdout : stdout).toBe(operation === "prior-effects" ? "prior output" : "");
                if (fails) {
                    expect("stderr" in result ? result.stderr : stderr).toContain("missing argument '--'");
                    expect(await read(outputName)).toEqual(sentinel);
                } else {
                    expect("stderr" in result ? result.stderr : stderr).toBe("");
                    const image = decodeImage((await read(outputName))!);
                    expect([image.width, image.height]).toEqual(["control", "literal-output"].includes(operation) ? [8, 6] : [4, 3]);
                    if (["control", "literal-output"].includes(operation)) expect(image.data).toEqual(decodeImage(input).data);
                }
                expect(await read(name)).toEqual(input);
                if (operation === "prior-effects") expect(decodeImage((await read("copy.png"))!).data).toEqual(decodeImage(input).data);
            });
        }
    }
}
