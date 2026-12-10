import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

import { readExifTextProperties } from "./exif-text.js";

// ExifTool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/OlympusE1.jpg.
// SHA256 7d76d6421265420326bb43845e15732c45d1ffe5866df2a63553ae0bc8e228f8.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-olympus-e1.jpg", import.meta.url)));

for (const route of ["sync", "buffered", "retained"] as const) {
  it(`exposes interoperability EXIF tags and preserves pixels and profiles (${route})`, async () => {
    for (const version of ["0100", "0200"]) {
      const bytes = jpeg.slice();
      bytes.set(new TextEncoder().encode(version), 6986);
      const files = new Map([["/input.jpg", bytes]]);
      expect(runMagickCliSync(["/input.jpg", "/output.png"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const original = decodeImage(bytes), output = decodeImage(files.get("/output.png")!);
      expect(output.data).toEqual(original.data);
      // Conversion already updates stale EXIF pixel dimensions to the 8x8 raster.
      const expectedExif = original.exif!.slice();
      const dimensions = new DataView(expectedExif.buffer);
      dimensions.setUint32(770, 8, true);
      dimensions.setUint32(782, 8, true);
      expect(output.exif).toEqual(expectedExif);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      for (const [path, data] of files) await writeFuseFile(fs, path, data);
      const run = async (args: string[]) => {
        if (route === "sync") return runIdentifyCliSync(args, files);
        if (route === "buffered") return runIdentifyCli(args, files);
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
        return { ...result, stdout, stderr };
      };
      const properties = { InteroperabilityOffset: "6952", "Thumbnail.InteroperabilityIndex": "R98", "Thumbnail.InteroperabilityVersion": version, Make: "OLYMPUS CORPORATION    ", Model: "E-1             " };
      for (const path of files.keys()) {
        for (const ping of [[], ["-ping"]]) {
          expect(await run([...ping, "-format", Object.keys(properties).map(tag => `%[exif:${tag}]`).join("|"), path]))
            .toEqual({ exitCode: 0, stderr: "", stdout: Object.values(properties).join("|") });
          for (const verbose of [false, true]) {
            const all = await run([...ping, ...(verbose ? ["-verbose"] : ["-format", "%[exif:*]"]), path]);
            expect(all).toMatchObject({ exitCode: 0, stderr: "" });
            for (const [tag, value] of Object.entries(properties)) expect(all.stdout).toContain(`exif:${tag}${verbose ? ": " : "="}${value}\n`);
          }
        }
      }
      expect(await readFuseFile(fs, "/input.jpg")).toEqual(bytes);
    }
  });
}

for (const little of [false, true]) {
  it(`bounds interoperability pointers without confusing GPS tags (little=${little})`, () => {
    const profile = new Uint8Array(128), view = new DataView(profile.buffer);
    profile.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, 8, little);
    for (const [ifd, entries] of [
      [8, [[34665, 4, 1, 38], [34853, 4, 1, 86]]],
      [38, [[40965, 4, 1, 56]]],
      [56, [[1, 2, 4, 0], [2, 7, 4, 0]]],
      [86, [[1, 2, 2, 0]]]
    ] as const) {
      view.setUint16(ifd, entries.length, little);
      entries.forEach(([tag, type, count, value], index) => {
        const at = ifd + 2 + index * 12;
        view.setUint16(at, tag, little);
        view.setUint16(at + 2, type, little);
        view.setUint32(at + 4, count, little);
        view.setUint32(at + 8, value, little);
      });
    }
    profile.set([82, 57, 56, 0], 66);
    profile.set([48, 49, 48, 48], 78);
    profile.set([78, 0], 96);
    expect(readExifTextProperties(profile)).toMatchObject({
      "exif:Thumbnail.InteroperabilityIndex": "R98",
      "exif:Thumbnail.InteroperabilityVersion": "0100",
      "exif:GPSLatitudeRef": "N"
    });
    for (const offset of [0, 8, 38, 127, 0xffffffff]) {
      view.setUint32(48, offset, little);
      const properties = readExifTextProperties(profile);
      expect(properties["exif:Thumbnail.InteroperabilityIndex"]).toBeUndefined();
      expect(properties["exif:Thumbnail.InteroperabilityVersion"]).toBeUndefined();
      expect(properties["exif:GPSLatitudeRef"]).toBe("N");
    }
  });
}
