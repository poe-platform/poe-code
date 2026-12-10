import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick PerlMagick/t/input.gif at a2f899788762a57a6a1ff8855c822ce373eb2348.
// Expected Riemersma: ImageMagick 7.1.2-32 Q16-HDRI, CacheShift=2
// (the non-Apple setting). Native Apple builds use CacheShift=3 and differ
// on 80 pixels. No-dither and decoded input are identical on both builds.
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/quantize-rose-${name}`, import.meta.url)));
const gif = fixture("input.gif"), png = fixture("native-input.png");
const riemersma = decodeImage(fixture("native-riemersma.png"));
const nodither = decodeImage(fixture("native-nodither.png"));

it("decodes the GIF and lossless PNG control identically", () => {
    expect(decodeImage(gif).data).toEqual(decodeImage(png).data);
});

for (const mode of ["buffered", "retained", "sync", "public"] as const) {
    for (const input of [gif, png]) {
        for (const dither of [[], ["-dither", "Riemersma"], ["+dither"]]) {
            for (const format of ["png", "gif"]) {
                it(`matches native rose assignments (${mode}, ${input === gif ? "GIF" : "PNG"}, ${dither.join(" ") || "default"}, ${format})`, async () => {
                    const fs = createMemoryFuseFileSystem();
                    onTestFinished(() => fs.destroy());
                    const files = new Map([["/in", input]]);
                    await writeFuseFile(fs, "/in", input);
                    const output = `/out.${format}`;
                    const argv = ["/in", ...dither, "-colors", "8", output];
                    const charges: number[] = [];
                    const argumentValues = createCommandArguments(argv);
                    let stderr = "";
                    const result = mode === "public" ? await createMagickCommand().execute({
                        inputBudget: { maxBytes: input.length, check(bytes) { charges.push(bytes); expect(bytes).toBeLessThanOrEqual(input.length); } },
                        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
                        signal: new AbortController().signal, stdin: (async function* () {})(),
                        stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
                    }) : mode === "sync" ? runMagickCliSync(argv, files)
                        : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
                    expect(result.exitCode).toBe(0);
                    expect("stderr" in result ? result.stderr : stderr).toBe("");
                    const actual = decodeImage(mode === "public" || mode === "retained" ? await readFuseFile(fs, output) : files.get(output)!);
                    const expected = dither[0] === "+dither" ? nodither : riemersma;
                    expect([actual.width, actual.height]).toEqual([70, 46]);
                    if (mode === "public") expect(charges).toContain(input.length);
                    expect(actual.data.filter((value, i) => value !== expected.data[i]).length).toBe(0);
                });
            }
        }
    }
}
