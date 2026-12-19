import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, inspectJpeg } from "./index.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
// Header offsets and labels from ICC v4 and ExifTool 13.59 ICC_Profile.pm.
// Serialize independently of the reader, including chunks split inside signatures.
function jpeg(chunks: number, reverse: boolean, signatures: readonly string[] = ["APPL", "mntr", "MSFT", "APPL", "APPL"]): { bytes: Uint8Array; profile: Buffer } {
  const profile = Buffer.alloc(132);
  profile.writeUInt32BE(profile.length);
  [4, 12, 40, 48, 80].forEach((offset, index) => profile.write(signatures[index]!, offset, 4, "ascii"));
  profile.writeUInt16BE(0x0430, 8);
  profile.write("RGB ", 16);
  profile.write("XYZ ", 20);
  profile.write("acsp", 36);
  profile.write("TEST", 52);
  profile.writeUInt32BE(1, 64);
  const parts = Array.from({ length: chunks }, (_, index) => {
    const payload = Buffer.concat([Buffer.from("ICC_PROFILE\0"), Buffer.from([index + 1, chunks]),
      profile.subarray(Math.floor(index * profile.length / chunks), Math.floor((index + 1) * profile.length / chunks))]);
    return Buffer.concat([Buffer.from([255, 226, (payload.length + 2) >>> 8, (payload.length + 2) & 255]), payload]);
  });
  if (reverse) parts.reverse();
  return { bytes: new Uint8Array(Buffer.concat([Buffer.from([255, 216]), ...parts, Buffer.from(jpegFrameScan)])), profile };
}

const raw = {
  ProfileCMMType: "APPL", ProfileClass: "mntr", PrimaryPlatform: "MSFT", DeviceManufacturer: "APPL", ProfileCreator: "APPL",
  ProfileVersion: 1072, RenderingIntent: 1, ColorSpaceData: "RGB ", ProfileConnectionSpace: "XYZ ", ProfileFileSignature: "acsp", DeviceModel: "TEST",
};
const displayed = {
  ...raw, ProfileCMMType: "Apple Computer Inc.", ProfileClass: "Display Device Profile", PrimaryPlatform: "Microsoft Corporation",
  DeviceManufacturer: "Apple Computer Inc.", ProfileCreator: "Apple Computer Inc.", ProfileVersion: "4.3.0", RenderingIntent: "Media-Relative Colorimetric",
};

for (const [chunks, reverse] of [[1, false], [2, false], [3, true], [7, true]] as const) {
  for (const mode of ["display", "numeric", "tag#"] as const) {
    test(`ICC header ${mode}, ${chunks} chunks${reverse ? " reversed" : ""}`, async () => {
      const { bytes, profile } = jpeg(chunks, reverse);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/image.jpg", bytes);
      const args = ["-j", ...(mode === "numeric" ? ["-n"] : []),
        ...Object.keys(raw).map(name => "-" + name + (mode === "tag#" ? "#" : "")), "image.jpg"];
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const expected = [{ SourceFile: "image.jpg", ...(mode === "display" ? displayed : raw) }];
      assert.deepEqual(JSON.parse(stdout), expected);
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => bytes)!), expected);
      assert.deepEqual(inspectJpeg(bytes, { signal }).tags.find(tag => tag.name === "ICC_Profile")?.raw, new Uint8Array(profile));
      assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
    });
  }
}

for (const [signatures, expected] of [
  [["lcms", "scnr", "SGI ", "HP  ", "ADBE"], ["Little CMS", "Input Device Profile", "Silicon Graphics Inc.", "Hewlett-Packard", "Adobe Systems Inc."]],
  [["appl", "prtr", "SUNW", "MSFT", "NONE"], ["Apple Computer Inc.", "Output Device Profile", "Sun Microsystems Inc.", "Microsoft Corporation", "none"]],
  [["zzzz", "zzzz", "zzzz", "zzzz", "zzzz"], ["zzzz", "zzzz", "zzzz", "zzzz", "zzzz"]],
] as const) {
  test(`ICC signature tables preserve case and padding: ${signatures.join(", ")}`, () => {
    const { bytes } = jpeg(1, false, signatures);
    const args = ["-s3", "-ProfileCMMType", "-ProfileClass", "-PrimaryPlatform", "-DeviceManufacturer", "-ProfileCreator", "image.jpg"];
    assert.equal(evalSyncExiftool(undefined, args, () => bytes), expected.join("\n") + "\n");
    const numeric = JSON.parse(evalSyncExiftool(undefined, ["-n", "-j", ...args.slice(1)], () => bytes)!);
    assert.deepEqual(numeric, [{ SourceFile: "image.jpg", ...Object.fromEntries(args.slice(1, -1).map((tag, index) => [tag.slice(1), signatures[index]])) }]);
  });
}
