import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

const reference = JSON.parse(readFileSync(new URL("./fixtures/imagemagick-preview.json", import.meta.url), "utf8")) as {
    input: string; points: [number, number][]; tileStride: [number, number];
    cases: { type: string; width: number; height: number; tiles: string[] }[];
};

test("bundled ImageMagick previews match recorded Gamma and Rotate contact sheets", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const source = Buffer.from(reference.input, "hex");
    try {
        await writeFuseFile(fs, "/in.ppm", source);
        for (const fixture of reference.cases) {
            // The upstream PREVIEW writer retains the literal coder prefix in its filename.
            const rendered = await shell.exec(`magick /in.ppm -preview ${fixture.type} PREVIEW:out.png`);
            assert.equal(rendered.exitCode, 0, rendered.stderr);
            const png = await readFuseFile(fs, "/PREVIEW:out.png");
            assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
            const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
            assert.deepEqual([header.getUint32(16), header.getUint32(20)], [fixture.width, fixture.height]);
            const decoded = await shell.exec("magick /PREVIEW:out.png -depth 8 rgba:-");
            assert.equal(decoded.exitCode, 0, decoded.stderr);
            assert.equal(decoded.stdoutBytes.length, fixture.width * fixture.height * 4);
            for (const [index, tile] of fixture.tiles.entries()) {
                const expected = Buffer.from(tile, "hex");
                for (const [sample, point] of reference.points.entries()) {
                    const x = point[0] + index % 3 * reference.tileStride[0];
                    const y = point[1] + Math.floor(index / 3) * reference.tileStride[1];
                    const offset = (y * fixture.width + x) * 4;
                    const actual = decoded.stdoutBytes.subarray(offset, offset + 4);
                    for (let channel = 0; channel < 4; channel++) assert.ok(Math.abs(actual[channel]! - expected[sample * 4 + channel]!) <= 2,
                        `${fixture.type} tile ${index} at ${x},${y}, channel ${channel}`);
                }
            }
        }
        assert.equal(Buffer.compare(await readFuseFile(fs, "/in.ppm"), source), 0);
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("preview SDK and Shell preserve diagnostics and allocation limits", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const old = Uint8Array.of(1, 2, 3);
        await writeFuseFile(fs, "/PREVIEW:out.png", old);
        for (const sdk of [false, true]) {
            for (const options of [["-preview", "Banana"], ["-preview", "Gamma", "-limit", "width", "500"], ["-preview", "Rotate", "-limit", "height", "500"]]) {
                const argv = ["-size", "3x3", "xc:red", ...options, "PREVIEW:out.png"];
                let stderr = "", exitCode: number;
                if (sdk) {
                    const args = createCommandArguments(argv);
                    const result = await createMagickCommand().execute({ command: "magick", args: args.args, argumentValues: args,
                        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
                        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
                    exitCode = result.exitCode;
                } else {
                    const result = await shell.exec(`magick ${argv.join(" ")}`);
                    exitCode = result.exitCode; stderr = result.stderr;
                }
                assert.notEqual(exitCode, 0, stderr);
                assert.ok(stderr.includes(options[1] === "Banana" ? "unrecognized preview type" : "exceeds limit"), stderr);
                assert.deepEqual(await readFuseFile(fs, "/PREVIEW:out.png"), old);
            }
        }
        await writeFuseFile(fs, "/in.ppm", Buffer.from(reference.input, "hex"));
        const args = createCommandArguments(["/in.ppm", "-preview", "Gamma", "PREVIEW:sdk.png"]);
        let stderr = "";
        const result = await createMagickCommand().execute({ command: "magick", args: args.args, argumentValues: args,
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(result.exitCode, 0, stderr);
        const decoded = await shell.exec("magick /PREVIEW:sdk.png -depth 8 rgba:-");
        assert.equal(decoded.exitCode, 0, decoded.stderr);
        const gamma = reference.cases[0]!;
        assert.equal(decoded.stdoutBytes.length, gamma.width * gamma.height * 4);
        for (const index of [0, 4, 8]) {
            const [x, y] = reference.points[0]!;
            const offset = ((y + Math.floor(index / 3) * reference.tileStride[1]) * gamma.width + x + index % 3 * reference.tileStride[0]) * 4;
            const expected = Buffer.from(gamma.tiles[index]!, "hex");
            for (let channel = 0; channel < 4; channel++) assert.ok(Math.abs(decoded.stdoutBytes[offset + channel]! - expected[channel]!) <= 2);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});
