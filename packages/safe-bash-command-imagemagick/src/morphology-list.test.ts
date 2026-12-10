import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// Native ImageMagick fixture: an 11x7 white block with a one-pixel tail.
const pixels = Uint8Array.from({ length: 16 * 12 * 3 }, (_, index) => {
    const x = Math.floor(index / 3) % 16, y = Math.floor(index / 48);
    return (x >= 2 && x <= 12 && y >= 2 && y <= 8) || (y === 5 && x >= 12) ? 255 : 0;
});
const input = Buffer.concat([Buffer.from("P6\n16 12\n255\n"), pixels]);

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    async function run(options: string[]) {
        const destination = Buffer.from("existing output");
        const files = new Map([["/in.ppm", input], ["/out.ppm", destination]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, data] of files) await writeFuseFile(fs, path, data);
        const args = ["/in.ppm", ...options, "/out.ppm"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { write: async () => {} }, stderr: { write: async data => { stderr += new TextDecoder().decode(data); } },
        }) : mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        return { ...result, stderr: "stderr" in result ? result.stderr : stderr,
            output: mode === "buffered" || mode === "sync" ? files.get("/out.ppm")! : await readFuseFile(fs, "/out.ppm") };
    }

    for (const [method, kernels, white] of [
        ["Erode", "Diamond;Square", 21],
        ["Dilate", "Plus:1;Cross:1", 166],
        ["Open", "Disk:1;Square:1", 73],
        ["Close", "Disk:1;Square:1", 82],
        ["Open:2", "Disk:1;Square:1", 59],
        ["Erode:0", "Diamond;Square", 80],
        ["Erode:2", "Diamond;Square", 0],
    ] as const) it(`applies ${method} kernels in sequence (${mode})`, async () => {
        const result = await run(["-morphology", method, kernels]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const control = await run(kernels.split(";").flatMap(kernel => ["-morphology", method, kernel]));
        expect(control).toMatchObject({ exitCode: 0 });
        const actual = decodeImage(result.output);
        expect(actual.data).toEqual(decodeImage(control.output).data);
        expect(actual.data.filter((_, index) => index % 4 === 0 && actual.data[index] === 255).length).toBe(white);
    });

    for (const compose of ["Lighten", "Darken"])
    it(`combines independent kernels with ${compose} (${mode})`, async () => {
        const result = await run(["-define", `morphology:compose=${compose}`, "-morphology", "Dilate", "Plus:1;Cross:1"]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const first = decodeImage((await run(["-morphology", "Dilate", "Plus:1"])).output);
        const second = decodeImage((await run(["-morphology", "Dilate", "Cross:1"])).output);
        expect(decodeImage(result.output).data).toEqual(first.data.map((value, index) =>
            compose === "Lighten" ? Math.max(value, second.data[index]!) : Math.min(value, second.data[index]!)));
    });

    it(`preserves unselected channels across a kernel list (${mode})`, async () => {
        const result = await run(["-channel", "R", "-morphology", "Dilate", "Plus:1;Cross:1", "+channel"]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const actual = decodeImage(result.output);
        const control = decodeImage((await run(["-morphology", "Dilate", "Plus:1", "-morphology", "Dilate", "Cross:1"])).output);
        expect(actual.data).toEqual(control.data.map((value, index) => index % 4 === 1 || index % 4 === 2
            ? pixels[Math.floor(index / 4) * 3]! : value));
    });

    for (const kernels of ["Diamond;NoSuchKernel", "Plus:1;NoSuchKernel:1"])
    it(`rejects invalid list members without replacing output: ${kernels} (${mode})`, async () => {
        const result = await run(["-morphology", "Dilate", kernels]);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("invalid morphology kernel");
        expect(new TextDecoder().decode(result.output)).toBe("existing output");
    });
}
