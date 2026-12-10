import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";
import { readExifTextProperties } from "./exif-text.js";

// ExifTool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/Minolta.jpg.
// SHA256 adddfd71a847396fce34bce473bb800cde31bc8fb4eb4ad5ec2f0fcf26e6cbad.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-thumbnail.jpg", import.meta.url)));
for (const route of ["command", "async", "sync"] as const) {
  it(`reports independent thumbnail metadata in exact, wildcard and verbose output (${route})`, async () => {
    for (const orientation of [1, 3]) {
      const bytes = jpeg.slice();
      const tiff = bytes.indexOf(77, 6);
      const view = new DataView(bytes.buffer, tiff);
      const ifd = view.getUint32(4);
      const thumbnail = view.getUint32(ifd + 2 + view.getUint16(ifd) * 12);
      for (let i = 0; i < view.getUint16(thumbnail); i++) {
        const entry = thumbnail + 2 + i * 12;
        if (view.getUint16(entry) === 274) view.setUint16(entry + 8, orientation);
      }
      const files = new Map([["/input.jpg", bytes]]);
      expect(runMagickCliSync(["/input.jpg", "-strip", "/stripped.png"], files).exitCode).toBe(0);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      for (const [path, data] of files) await writeFuseFile(fs, path, data);
      const run = async (args: string[]) => {
        if (route === "sync") return runIdentifyCliSync(args, files);
        if (route === "async") return runIdentifyCli(args, files);
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
        return { ...result, stdout, stderr };
      };
      const properties = { Orientation: "1", "Thumbnail.Orientation": String(orientation), "Thumbnail.Compression": "6", "Thumbnail.XResolution": "72/1", "Thumbnail.YResolution": "72/1", "Thumbnail.ResolutionUnit": "2", "Thumbnail.JPEGInterchangeFormat": "13212", "Thumbnail.JPEGInterchangeFormatLength": "28", "Thumbnail.YCbCrPositioning": "1" };
      expect(await run(["-format", Object.keys(properties).map(tag => `%[exif:${tag}]`).join("|"), "/input.jpg"]))
        .toEqual({ exitCode: 0, stderr: "", stdout: Object.values(properties).join("|") });
      for (const verbose of [false, true]) {
        const result = await run(verbose ? ["-verbose", "/input.jpg"] : ["-format", "%[exif:*]", "/input.jpg"]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const [tag, value] of Object.entries(properties)) expect(result.stdout).toContain(`exif:${tag}${verbose ? ": " : "="}${value}\n`);
      }
      expect(await run(["-format", "%[exif:Thumbnail.*]", "/stripped.png"]))
        .toEqual({ exitCode: 0, stderr: "", stdout: "" });
    }
  });
}

for (const little of [false, true]) for (const thumbnail of [26, 44]) {
  it(`bounds thumbnail links and preserves main properties (little=${little}, offset=${thumbnail})`, () => {
    const profile = new Uint8Array(thumbnail + 18), view = new DataView(profile.buffer);
    profile.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, 8, little);
    for (const [offset, orientation] of [[8, 1], [thumbnail, 3]] as const) {
      view.setUint16(offset, 1, little);
      view.setUint16(offset + 2, 274, little);
      view.setUint16(offset + 4, 3, little);
      view.setUint32(offset + 6, 1, little);
      view.setUint16(offset + 10, orientation, little);
    }
    view.setUint32(22, thumbnail, little);
    view.setUint32(thumbnail + 14, 8, little);
    expect(readExifTextProperties(profile)).toEqual({ "exif:Orientation": "1", "exif:Thumbnail.Orientation": "3" });
    for (const offset of [0, 8, profile.length - 1, 0xffffffff]) {
      view.setUint32(22, offset, little);
      expect(readExifTextProperties(profile)).toEqual({ "exif:Orientation": "1" });
    }
    expect(readExifTextProperties(profile.subarray(0, 24))).toEqual({ "exif:Orientation": "1" });
  });
}
