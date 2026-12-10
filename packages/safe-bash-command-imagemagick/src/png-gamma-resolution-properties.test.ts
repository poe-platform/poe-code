import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { encodePngImage } from "@poe-code/image-ast";

import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { runIdentifyCli, runMagickCli, runMagickCliSync } from "./index.js";

function png(chunks: Uint8Array[]) {
  return new Uint8Array(Buffer.concat([
    PNG_SIGNATURE, makeChunk("IHDR", Buffer.from("00000001000000010802000000", "hex")),
    ...chunks, makeChunk("IDAT", deflateSync(Uint8Array.of(0, 17, 34, 51))),
    makeChunk("IEND", new Uint8Array())
  ]));
}

for (const mode of ["buffered", "retained", "sync"] as const) {
  async function identify(input: Uint8Array, format: string) {
    const args = ["identify", "-format", format, "/input.png"];
    const files = new Map([["/input.png", input]]);
    if (mode === "sync") return runMagickCliSync(args, files);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", input);
    return runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
  }

  it.each([0, 1])(`exposes source gamma and resolution properties (${mode}, unit=%s)`, async unit => {
    const input = png([
      makeChunk("gAMA", Buffer.from("0000b18f", "hex")),
      makeChunk("pHYs", Uint8Array.of(0, 0, 11, 18, 0, 0, 11, 18, unit))
    ]);
    const gamma = "gamma=0.45455 (See Gamma, above)";
    const phys = `x_res=2834, y_res=2834, units=${unit}`;
    expect(await identify(input, "%x %y %U %[gamma]|%[png:gAMA]|%[png:pHYs]"))
      .toEqual({ exitCode: 0, stdout: `${unit ? "28.34 28.34 PixelsPerCentimeter" : "2834 2834 Undefined"} 0.45455|${gamma}|${phys}`, stderr: "" });
    const wildcard = await identify(input, "%[png:*]");
    expect(wildcard.exitCode).toBe(0);
    expect(wildcard.stderr).toBe("");
    expect(wildcard.stdout).toContain(`png:gAMA=${gamma}\n`);
    expect(wildcard.stdout).toContain(`png:pHYs=${phys}\n`);
  });

  it.each(["absent", "length", "zero", "crc", "unit"])(`reports source properties for %s chunks (${mode})`, async variant => {
    const gamma = makeChunk("gAMA", Buffer.from(variant === "length" ? "0000b1" : variant === "zero" ? "00000000" : "0000b18f", "hex"));
    const phys = makeChunk("pHYs", Uint8Array.of(0, 0, 11, 18, 0, 0, 11, 18, variant === "unit" ? 2 : 1).subarray(0, variant === "length" ? 8 : 9));
    if (variant === "zero") phys.set(makeChunk("pHYs", Uint8Array.of(0, 0, 0, 0, 0, 0, 11, 18, 1)));
    if (variant === "crc") { gamma[gamma.length - 1]! ^= 1; phys[phys.length - 1]! ^= 1; }
    const input = png(variant === "absent" ? [] : variant === "unit" ? [phys] : [gamma, phys]);
    const result = await identify(input, "%[png:*]");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("png:gAMA=");
    // Native ImageMagick exposes valid pHYs bytes even with zero density or unknown units.
    const physical = variant === "zero" ? "x_res=0, y_res=2834, units=1"
      : variant === "unit" ? "x_res=2834, y_res=2834, units=2" : "";
    if (physical) expect(result.stdout).toContain(`png:pHYs=${physical}\n`);
    else expect(result.stdout).not.toContain("png:pHYs=");
    const explicit = await identify(input, "%[png:gAMA]|%[png:pHYs]");
    expect(explicit.stdout).toBe(`|${physical}`);
    expect(explicit.stderr).toContain("unknown image property '%[png:gAMA]'");
    if (physical) expect(explicit.stderr).not.toContain("unknown image property '%[png:pHYs]'");
    else expect(explicit.stderr).toContain("unknown image property '%[png:pHYs]'");
  });
}

for (const unit of [0, 1]) {
  it(`exposes source PNG gamma and resolution properties with unit ${unit}`, async () => {
    const png = encodePngImage({ width: 1, height: 1, data: Uint8Array.of(17, 34, 51, 255),
      format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false });
    const input = Buffer.concat([png.subarray(0, 33),
      makeChunk("gAMA", Uint8Array.of(0, 0, 177, 143)),
      makeChunk("pHYs", Uint8Array.of(0, 0, 11, 18, 0, 0, 22, 36, unit)),
      png.subarray(33)]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", input);
    const gamma = "gamma=0.45455 (See Gamma, above)";
    const physical = `x_res=2834, y_res=5668, units=${unit}`;
    const generic = unit === 1 ? "28.34 56.68 PixelsPerCentimeter 0.45455" : "2834 5668 Undefined 0.45455";
    for (const files of [new Map([["/input.png", input]]), { filesystem: fs, cwd: "/" }]) {
      for (const ping of [[], ["-ping"]]) {
        expect(await runIdentifyCli([...ping, "-format", "%x %y %U %[gamma]|%[png:gAMA]|%[png:pHYs]\n", "/input.png"], files))
          .toEqual({ exitCode: 0, stdout: `${generic}|${gamma}|${physical}\n`, stderr: "" });
        const wildcard = await runIdentifyCli([...ping, "-format", "%[png:*]", "/input.png"], files);
        expect(wildcard).toMatchObject({ exitCode: 0, stderr: "" });
        expect(wildcard.stdout.split("\n")).toContain(`png:gAMA=${gamma}`);
        expect(wildcard.stdout.split("\n")).toContain(`png:pHYs=${physical}`);
      }
    }
  });
}
