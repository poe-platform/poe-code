import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained", "magick", "convert", "fallback"] as const) {
    for (const prefix of [[], ["--"]]) {
        it(`preserves preceding effects when the final output is missing (${mode}, prefix=${prefix.join(" ")})`, async () => {
            const input = await sharp(Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
            for (const effects of [[], ["-write", "/copy.png"], ["-print", "QA prior output\\n"], ["-write", "/copy.png", "-print", "QA prior output\\n"]]) {
                for (const tail of [["-strip"], ["-exit"], ["null:"], ["-strip", "null:"], ["-resize", "50%"], ["-print", "-exit"], ["-set", "comment", "-exit"], ["--", "-exit"]]) {
                    const sentinel = new TextEncoder().encode("preserve existing output");
                    const files = new Map<string, Uint8Array>([["/input.png", input], ["50%", sentinel]]);
                    const memory = new MemoryFileSystem();
                    const filesystem = mode === "fallback" ? new Proxy(memory, { get(target, key) {
                        if (key === "capabilities") return undefined;
                        const value = Reflect.get(target, key, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    } }) : memory;
                    for (const [path, bytes] of files) await filesystem.writeFile(path.startsWith("/") ? path : `/${path}`, bytes);
                    const args = [...prefix, "/input.png", ...effects, ...tail];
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
                    const read = async (path: string) => mode === "buffered" || mode === "sync" ? files.get(path) : filesystem.readFile(path.startsWith("/") ? path : `/${path}`);
                    const succeeds = tail.at(-1) === "null:" || tail.length === 1 && tail[0] === "-exit";
                    expect(result.exitCode).toBe(succeeds ? 0 : tail.length > 1 ? 11 : 1);
                    expect("stdout" in result ? result.stdout : stdout).toBe(effects.includes("-print") ? "QA prior output\n" : "");
                    if (!succeeds) expect("stderr" in result ? result.stderr : stderr).toContain(tail.length === 1 ? "missing output filename '-strip'" : `missing argument '${tail[0]}'`);
                    if (effects.includes("-write")) expect(decodeImage((await read("/copy.png"))!).data).toEqual(decodeImage(input).data);
                    expect(await read("/input.png")).toEqual(input);
                    expect(await read("50%")).toEqual(sentinel);
                    const expected = ["50%", "input.png", ...(effects.includes("-write") ? ["copy.png"] : [])].sort();
                    if (mode === "buffered" || mode === "sync") expect([...files.keys()].map(path => path.startsWith("/") ? path.slice(1) : path).sort()).toEqual(expected);
                    else expect((await filesystem.readdir("/")).map(entry => entry.name).sort()).toEqual(expected);
                }
            }
        });
    }
}
