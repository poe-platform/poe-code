import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { readImageMetadata } from "@poe-code/image-ast/portable";

import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("../../image-ast/src/fixtures/avif/icc_profile.avif", import.meta.url));
for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) for (const ping of [false, true]) {
    it(`requires ping for embedded AVIF ICC without decoding (${command}, ${mode}, ping=${ping})`, async () => {
      const files = new Map([["/input.avif", avif]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.avif", avif);
      const args = [...(command === "magick" ? ["identify"] : []), ...(ping ? ["-ping"] : []), "-format", "%m %wx%h %[profiles]|%[icc:description]", "/input.avif"];
      const runSync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;
      const run = command === "magick" ? runMagickCli : runIdentifyCli;
      const result = mode === "sync" ? runSync(args, files) : await run(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      if (ping) expect(result).toEqual({ exitCode: 0, stdout: "AVIF 57x57 icc|sRGB IEC61966-2.1", stderr: "" });
      else {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
      }
    });
  }
}

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`retains the same ICC in TIFF metadata-only inspection (${mode})`, async () => {
    const icc = avif.subarray(244, 3388);
    const tiff = readFileSync(new URL("../../image-ast/src/fixtures/avif/icc_profile.tif", import.meta.url));
    expect(new Uint8Array(readImageMetadata(tiff).icc!)).toEqual(new Uint8Array(icc));
    const files = new Map([["/control.tif", tiff]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/control.tif", tiff);
    const args = ["-ping", "-format", "%m %wx%h %[profiles]|%[icc:description]", "/control.tif"];
    const result = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "TIFF 57x57 icc|sRGB IEC61966-2.1", stderr: "" });
  });
}

for (const mode of ["sync", "retained"] as const) {
  it.each(["offset", "count", "type"])(`ignores an invalid TIFF ICC %s (${mode})`, async field => {
    const tiff = readFileSync(new URL("../../image-ast/src/fixtures/avif/icc_profile.tif", import.meta.url));
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength), little = tiff[0] === 73;
    const directory = view.getUint32(4, little), count = view.getUint16(directory, little);
    let found = false;
    for (let i = 0; i < count; i++) {
      const entry = directory + 2 + i * 12;
      if (view.getUint16(entry, little) !== 34675) continue;
      if (field === "type") view.setUint16(entry + 2, 3, little);
      else view.setUint32(entry + (field === "offset" ? 8 : 4), 0xffffffff, little);
      found = true;
    }
    expect(found).toBe(true);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.tif", tiff);
    const args = ["-ping", "-format", "%[profiles]", "/input.tif"];
    const result = mode === "sync" ? runIdentifyCliSync(args, new Map([["/input.tif", tiff]]))
      : await runIdentifyCli(args, { filesystem:filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });
}
