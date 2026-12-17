import { expect, it } from "vitest";
import sharp, { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import fixture from "./exif-camera-fixture.json" with { type: "json" };
import { runSipsCli } from "./index.js";
import { writeProperties } from "./properties.js";

const photo = Buffer.from(fixture, "base64");
for (const little of [true, false]) {
  it(`bounds EXIF ASCII fields and reads inline values (little=${little})`, async () => {
    const exif = new Uint8Array(26), view = new DataView(exif.buffer);
    exif.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, 8, little);
    view.setUint16(8, 1, little);
    view.setUint16(10, 271, little);
    view.setUint16(12, 2, little);
    view.setUint32(14, 4, little);
    exif.set([65, 38, 66, 0], 18);
    const query = async () => {
      const bytes = encodeImage({ ...decodeImage(photo), exif }, { format: "png" }).data;
      return runSipsCli(["-g", "make", "-g", "allxml", "photo.png"], new Map([["photo.png", bytes]]));
    };
    expect((await query()).stdout).toContain("<string>A&amp;B</string>");
    view.setUint32(14, 100, little);
    view.setUint32(18, 0xffffffff, little);
    expect((await query()).stdout).toContain("<key>make</key>\n  <string></string>");
    view.setUint32(14, 4, little);
    view.setUint16(12, 4, little);
    expect((await query()).stdout).toContain("<key>make</key>\n  <string></string>");
  });
}

for (const retained of [false, true]) {
  it(`reads EXIF camera properties in individual, all and XML queries (retained=${retained})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/photo.jpg", photo);
    const input = retained ? { filesystem:fs, cwd: "/" } : new Map([["/photo.jpg", photo]]);
    const result = await runSipsCli(["-g", "make", "-g", "model", "-g", "artist", "-g", "orientation", "-g", "creation", "/photo.jpg"], input);
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "/photo.jpg\n  make: Canon\n  model: EOS 5D\n  artist: Jane\n  orientation: <nil>\n  creation: <nil>\n" });
    const all = await runSipsCli(["-g", "all", "/photo.jpg"], input);
    const xml = await runSipsCli(["-g", "allxml", "/photo.jpg"], input);
    for (const [key, value] of [["make", "Canon"], ["model", "EOS 5D"], ["artist", "Jane"]]) {
      expect(all.stdout).toContain(`  ${key}: ${value}\n`);
      expect(xml.stdout).toContain(`<key>${key}</key>\n  <string>${value}</string>`);
    }
  });
}

it("edits and deletes the standard EXIF camera fields", async () => {
  const bytes = writeProperties(photo, "jpeg", new Map([["make", "Other"], ["model", null], ["artist", "A&B"]]), readImageMetadata(photo));
  const result = await runSipsCli(["-g", "make", "-g", "model", "-g", "artist", "photo.jpg"], new Map([["photo.jpg", bytes]]));
  expect(result.stdout).toBe("photo.jpg\n  make: Other\n  model: <nil>\n  artist: A&B\n");
});

it("reports missing EXIF properties as nil individually and omits them from all", async () => {
  const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  const input = new Map([["plain.png", bytes]]);
  expect((await runSipsCli(["-g", "make", "plain.png"], input)).stdout).toContain("  make: <nil>\n");
  const all = await runSipsCli(["-g", "all", "plain.png"], input);
  for (const key of ["make", "model", "artist"]) expect(all.stdout).not.toContain(`  ${key}:`);
});
