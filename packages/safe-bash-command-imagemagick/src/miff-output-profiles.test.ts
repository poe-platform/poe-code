import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { spawnSync } from "node:child_process";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

// ExifTool t/images/RIFF.webp at 3d7a0538324e9b04aa8930201b007009491321d2.
const input = Buffer.from("UklGRkICAABXRUJQVlA4WAoAAAAcAAAAAAAAAAAAQUxQSAwAAAARBxAR/Q9ERP8DAABWUDggGAAAABQBAJ0BKgEAAQAAAP4AAA3AAP7mtQAAAEVYSUZiAAAATU0AKgAAABBFeGlmTWV0YQAFARoABQAAAAEAAABSARsABQAAAAEAAABaASgAAwAAAAEAAgAAATsAAgAAAANtZQAAAhMAAwAAAAEAAQAAAAAAAAAAAEgAAAABAAAASAAAAAFYTVAghQEAADw/eHBhY2tldCBiZWdpbj0n77u/JyBpZD0nVzVNME1wQ2VoaUh6cmVTek5UY3prYzlkJz8+Cjx4OnhtcG1ldGEgeG1sbnM6eD0nYWRvYmU6bnM6bWV0YS8nIHg6eG1wdGs9J0ltYWdlOjpFeGlmVG9vbCAxMi40Nic+CjxyZGY6UkRGIHhtbG5zOnJkZj0naHR0cDovL3d3dy53My5vcmcvMTk5OS8wMi8yMi1yZGYtc3ludGF4LW5zIyc+CjxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PScnCnhtbG5zOmRjPSdodHRwOi8vcHVybC5vcmcvZGMvZWxlbWVudHMvMS4xLyc+PGRjOnN1YmplY3Q+PHJkZjpCYWc+PHJkZjpsaT50ZXN0PC9yZGY6bGk+PC9yZGY6QmFnPjwvZGM6c3ViamVjdD48L3JkZjpEZXNjcmlwdGlvbj48L3JkZjpSREY+CjwveDp4bXBtZXRhPgo8P3hwYWNrZXQgZW5kPSd3Jz8+AA==", "base64");
const exif = Buffer.concat([Buffer.from("Exif\0\0"), input.subarray(90, 188)]);
const xmp = input.subarray(196, 585);
const nativeMagick = spawnSync("magick", ["-version"]).status === 0;

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`preserves MIFF EXIF and XMP through WebP and PNG conversion (${mode})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.webp", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.webp", input);
    const run = (args: string[]) => mode === "sync" ? runConvertCliSync(args, files)
      : runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    const read = (path: string) => mode === "retained" ? readFuseFile(filesystem, path) : files.get(path)!;
    expect(await run(["/input.webp", "/input.png"])).toMatchObject({ exitCode: 0, stderr: "" });
    for (const source of ["/input.webp", "/input.png"]) for (const compression of ["None", "Zip"]) for (const strip of [false, true]) {
      expect(await run([source, "-compress", compression, "-set", "label", "keep label", ...(strip ? ["-strip"] : []), "/out.miff"])).toMatchObject({ exitCode: 0, stderr: "" });
      const output = Buffer.from(await read("/out.miff"));
      let offset = output.indexOf(Buffer.from([12, 10, 58, 26])) + 4;
      const header = output.subarray(0, offset).toString();
      if (strip) expect(header).not.toContain("profile=");
      else {
        expect(header).toContain("profile=exif\nprofile=xmp\n");
        expect(header).toContain("label={keep label}");
        for (const profile of [exif, xmp]) {
          expect(output.readUInt32BE(offset)).toBe(profile.length);
          offset += 4;
          expect(output.subarray(offset, offset + profile.length)).toEqual(profile);
          offset += profile.length;
        }
      }
      if (nativeMagick) {
        const pixels = spawnSync("magick", ["miff:-", "-depth", "8", "rgba:-"], { input: output });
        expect(pixels.status, pixels.stderr.toString()).toBe(0);
        expect([...pixels.stdout]).toEqual([0, 0, 0, 0]);
        if (!strip) {
          const metadata = spawnSync("magick", ["identify", "-format", "%[profiles]|%[exif:Artist]|%l", "miff:-"], { input: output });
          expect(metadata.status, metadata.stderr.toString()).toBe(0);
          expect(metadata.stdout.toString()).toBe("exif,xmp|me|keep label");
        }
      }
    }
  });
}
