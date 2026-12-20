import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

const data = Uint8Array.from([0, 1, 64, 127, 254, 255].flatMap(alpha => [51, 87, 141, alpha]));
const input = Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), data]);

for (const retained of [false, true]) for (const regardWarnings of [false, true]) {
  it(`drops invalid grayscale fallback transparency, retained=${retained}, regardWarnings=${regardWarnings}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const args = ["/in.pam", ...(regardWarnings ? ["-regard-warnings"] : []), "-define", "png:color-type=0", "-define", "png:bit-depth=2", "PNG:/out.png"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
    expect(result.exitCode).toBe(regardWarnings ? 1 : 0);
    expect(result.stderr).toBe("magick: Cannot write image with defined png:bit-depth or png:color-type\nmagick: tRNS chunk has out-of-range samples for bit_depth\nmagick: Ignoring attempt to write 16-bit tRNS chunk when bit_depth is 8\n");
    const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect(Array.from(output.subarray(24, 26))).toEqual([8, 2]);
    expect(decodePngImage(output).data).toEqual(data.map((value, index) => index % 4 === 3 ? 255 : value));
    expect(Buffer.from(retained ? await readFuseFile(fs, "/in.pam") : files.get("/in.pam")!)).toEqual(input);
  });
}
