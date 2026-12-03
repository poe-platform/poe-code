import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained", "command", "fallback"] as const) {
    for (const command of ["magick", "convert"] as const) {
        it(`rejects omitted outputs without touching files and preserves valid destinations (${command}, ${mode})`, async () => {
            const input = await sharp(Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
            const sentinel = new TextEncoder().encode("unrelated existing file");
            for (const seeded of [false, true]) {
                for (const tail of [["-strip"], ["-crop"], ["-resize", "50%"], ["-crop", "1x1"], ["-set", "comment"], ["-format", "%wx%h"], ["-write", "/copy.png"], ["-strip", "/out/-strip"], ["null:"], ["-format", "%wx%h", "info:"], ["-write", "/copy.png", "null:"], ["-resize", "50%", "/resized.png"], ["-crop", "1x1+0+0", "/cropped.png"]]) {
                    const target = tail.at(-1)!;
                    const files = new Map<string, Uint8Array>([["/input.png", input], ["/sentinel", sentinel]]);
                    if (seeded) files.set(target, sentinel);
                    const originalFiles = new Map(files);
                    const memory = new MemoryFileSystem();
                    const filesystem = mode === "fallback" ? new Proxy(memory, { get(target, key) {
                        if (key === "capabilities") return undefined;
                        const value = Reflect.get(target, key, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    } }) : memory;
                    await filesystem.mkdir("/out", { recursive: true });
                    for (const [path, bytes] of files) await filesystem.writeFile(path.startsWith("/") ? path : `/${path}`, bytes);
                    const args = ["/input.png", ...tail];
                    const argumentValues = createCommandArguments(args);
                    let stderr = "", stdout = "";
                    const result = (mode === "command" || mode === "fallback") ? await (command === "magick" ? createMagickCommand() : createConvertCommand()).execute({
                        command, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
                        signal: new AbortController().signal, stdin: (async function* () {})(),
                        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
                    }) : mode === "sync" ? (command === "magick" ? runMagickCliSync : runConvertCliSync)(args, files)
                        : await (command === "magick" ? runMagickCli : runConvertCli)(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
                    const read = async (path: string) => mode === "retained" || mode === "command" || mode === "fallback"
                        ? filesystem.readFile(path.startsWith("/") ? path : `/${path}`) : files.get(path);
                    const valid = ["/out/-strip", "null:", "info:", "/resized.png", "/cropped.png"].includes(target) || seeded && tail.length === 1;
                    expect(result.exitCode === 0, JSON.stringify({ tail, seeded })).toBe(valid);
                    if (!valid) {
                        if (tail.length > 1) expect(result.exitCode).toBe(11);
                        if (mode === "buffered" || mode === "sync") expect(files).toEqual(originalFiles);
                        else {
                            expect((await filesystem.readdir("/")).map(entry => entry.name).sort())
                                .toEqual([...originalFiles.keys()].map(path => path.startsWith("/") ? path.slice(1) : path).concat("out").sort());
                            expect(await filesystem.readdir("/out")).toEqual([]);
                        }
                        expect("stderr" in result ? result.stderr : stderr).toContain("missing");
                        if (seeded) expect(await read(target)).toEqual(sentinel);
                        else if (mode === "retained" || mode === "command" || mode === "fallback") await expect(read(target)).rejects.toThrow();
                        else expect(files.has(target)).toBe(false);
                    } else if (target === "info:") expect("stdout" in result ? result.stdout : stdout).toBe("2x1");
                    else if (target !== "null:") {
                        const image = decodeImage((await read(target))!);
                        expect([image.width, image.height]).toEqual(target === "/resized.png" || target === "/cropped.png" ? [1, 1] : [2, 1]);
                        if (tail.length === 1 || target === "/out/-strip") expect(image.data).toEqual(decodeImage(input).data);
                    }
                    if (valid && tail.includes("-write")) expect(decodeImage((await read("/copy.png"))!).data).toEqual(decodeImage(input).data);
                    expect(await read("/input.png")).toEqual(input);
                    expect(await read("/sentinel")).toEqual(sentinel);
                }
            }
        });
    }
}
