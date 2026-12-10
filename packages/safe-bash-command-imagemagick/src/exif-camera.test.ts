import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { readExifTextProperties } from "./exif-text.js";

import fixture from "./exif-camera-fixture.json" with { type: "json" };
import { runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick JPEG with camera, exposure and GPS metadata from ExifTool.
const bytes = Buffer.from(fixture, "base64");
const tags = ["Make", "Model", "Orientation", "DateTimeOriginal", "FNumber", "ExposureTime", "PhotographicSensitivity", "FocalLength", "GPSLatitude", "XResolution"];
for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const identify of [true, false]) {
    it(`reads camera EXIF and enumerates tags (${mode}, identify=${identify})`, async () => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/photo.jpg", bytes);
      const run = (format: string) => {
        const args = identify ? ["identify", "-format", format, "/photo.jpg"] : ["/photo.jpg", "-format", format, "info:"];
        const files = new Map([["/photo.jpg", bytes]]);
        return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      };
      expect(await run(tags.map(tag => `%[exif:${tag}]`).join("|"))).toEqual({ exitCode: 0, stderr: "", stdout: "Canon|EOS 5D|6|2024:01:02 03:04:05|14/5|1/125|200|50/1|50/1,30/1,0/1|300/1" });
      const result = await run("%[exif:*]");
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(`exif:Artist=Jane
exif:ColorSpace=65535
exif:ComponentsConfiguration=...
exif:DateTimeOriginal=2024:01:02 03:04:05
exif:ExifOffset=170
exif:ExifVersion=0232
exif:ExposureTime=1/125
exif:FNumber=14/5
exif:FocalLength=50/1
exif:GPSInfo=316
exif:GPSLatitude=50/1,30/1,0/1
exif:GPSLatitudeRef=N
exif:GPSVersionID=....
exif:Make=Canon
exif:Model=EOS 5D
exif:Orientation=6
exif:PhotographicSensitivity=200
exif:ResolutionUnit=2
exif:XResolution=300/1
exif:YCbCrPositioning=1
exif:YResolution=300/1
`);
      expect(await run("%[exif:GPSLat*]")).toEqual({ exitCode: 0, stderr: "", stdout: "exif:GPSLatitude=50/1,30/1,0/1\nexif:GPSLatitudeRef=N\n" });
    });
  }
}

for (const little of [true, false]) {
  it(`bounds subdirectories and signed rationals (little=${little})`, () => {
    const profile = new Uint8Array(80), view = new DataView(profile.buffer);
    profile.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, 8, little);
    view.setUint16(8, 1, little);
    view.setUint16(10, 34665, little);
    view.setUint16(12, 4, little);
    view.setUint32(14, 1, little);
    view.setUint32(18, 26, little);
    view.setUint16(26, 2, little);
    view.setUint16(28, 37380, little);
    view.setUint16(30, 10, little);
    view.setUint32(32, 1, little);
    view.setUint32(36, 60, little);
    view.setInt32(60, -1, little);
    view.setInt32(64, 3, little);
    // A cyclic subdirectory pointer must not loop or erase valid metadata.
    view.setUint16(40, 34665, little);
    view.setUint16(42, 4, little);
    view.setUint32(44, 1, little);
    view.setUint32(48, 26, little);
    expect(readExifTextProperties(profile)["exif:ExposureBiasValue"]).toBe("-1/3");
    view.setUint32(48, 0xffffffff, little);
    expect(readExifTextProperties(profile)["exif:ExposureBiasValue"]).toBe("-1/3");
    view.setUint32(32, 0xffffffff, little);
    expect(readExifTextProperties(profile)["exif:ExposureBiasValue"]).toBeUndefined();
    view.setUint32(32, 1, little);
    view.setUint32(36, 76, little);
    expect(readExifTextProperties(profile)["exif:ExposureBiasValue"]).toBeUndefined();
  });
}
