import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { makeChunk, PNG_SIGNATURE } from "../../image-ast/src/codecs/png-chunks.js";
import { runMagickCli, runMagickCliSync } from "./index.js";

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
    const filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/input.png", input);
    return runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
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

  it.each(["absent", "length", "zero", "crc", "unit"])(`does not invent properties for %s chunks (${mode})`, async variant => {
    const gamma = makeChunk("gAMA", Buffer.from(variant === "length" ? "0000b1" : variant === "zero" ? "00000000" : "0000b18f", "hex"));
    const phys = makeChunk("pHYs", Uint8Array.of(0, 0, 11, 18, 0, 0, 11, 18, variant === "unit" ? 2 : 1).subarray(0, variant === "length" ? 8 : 9));
    if (variant === "zero") phys.set(makeChunk("pHYs", Uint8Array.of(0, 0, 0, 0, 0, 0, 11, 18, 1)));
    if (variant === "crc") { gamma[gamma.length - 1]! ^= 1; phys[phys.length - 1]! ^= 1; }
    const input = png(variant === "absent" ? [] : variant === "unit" ? [phys] : [gamma, phys]);
    const result = await identify(input, "%[png:*]");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("png:gAMA=");
    expect(result.stdout).not.toContain("png:pHYs=");
    const explicit = await identify(input, "%[png:gAMA]|%[png:pHYs]");
    expect(explicit.stdout).toBe("|");
    expect(explicit.stderr).toContain("unknown image property '%[png:gAMA]'");
    expect(explicit.stderr).toContain("unknown image property '%[png:pHYs]'");
  });
}
