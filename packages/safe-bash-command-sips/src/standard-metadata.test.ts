import { expect, it } from "vitest";
import sharp, { readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";

// The sips manual documents these as writable image properties. Verify the
// encoded metadata independently of sips' own property queries.
for (const format of ["png", "jpeg", "tiff", "webp"] as const) {
  it(`writes standard ${format} metadata and deletes the actual tags`, async () => {
    const original = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).toFormat(format).toBuffer();
    const originalCopy = new Uint8Array(original);
    const files = new Map([["/in", original]]);
    const result = await runSipsCli(["-s", "make", "Camera", "-s", "model", "Model", "-s", "artist", "Artist", "-s", "dpiWidth", "300", "-s", "dpiHeight", "150", "/in"], files);
    expect(result).toEqual({ exitCode: 0, stdout: "/in\n  /in\n", stderr: "" });
    expect(new Uint8Array(original)).toEqual(originalCopy);
    expect(await sharp(files.get("/in")!).raw().toBuffer()).toEqual(await sharp(original).raw().toBuffer());
    const meta = readImageMetadata(files.get("/in")!);
    expect(meta.resolution).toBeDefined();
    const scale = meta.resolution?.unit === "meter" ? 0.0254 : meta.resolution?.unit === "cm" ? 2.54 : 1;
    expect(meta.resolution!.x * scale).toBeCloseTo(300, 1);
    expect(meta.resolution!.y * scale).toBeCloseTo(150, 1);
    expect(format === "tiff" ? meta.properties?.["tiff:make"] : new TextDecoder().decode(meta.exif)).toContain("Camera");
    expect(new TextDecoder().decode(files.get("/in")!)).not.toContain("safe-bash-sips");
    expect((await runSipsCli(["-d", "make", "/in"], files)).exitCode).toBe(0);
    expect((await runSipsCli(["-g", "make", "-g", "model", "-g", "pixelWidth", "/in"], files)).stdout).toBe("/in\n  make: <nil>\n  model: Model\n  pixelWidth: 3\n");
    const edited = files.get("/in")!, profile = format === "tiff" ? edited : readImageMetadata(edited).exif!;
    const directory = new DataView(profile.buffer, profile.byteOffset, profile.byteLength), little = profile[0] === 73;
    const start = directory.getUint32(4, little), count = directory.getUint16(start, little);
    const tags = Array.from({ length: count }, (_, index) => directory.getUint16(start + 2 + index * 12, little));
    expect(tags).not.toContain(271);
    expect(tags).toContain(272);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", original);
    expect(await runSipsCli(["-s", "artist", "Retained", "/in"], { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    const retainedMeta = readImageMetadata(await readFuseFile(fs, "/in"));
    expect(format === "tiff" ? retainedMeta.properties?.["tiff:artist"] : new TextDecoder().decode(retainedMeta.exif)).toContain("Retained");
  });
}

it.each(["pixelWidth", "pixelHeight", "typeIdentifier", "space", "samplesPerPixel", "bitsPerSample", "hasAlpha", "creation", "software", "arbitrary"])("rejects edits to %s without side effects", async key => {
  const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  for (const args of [["-s", key, "123"], ["-d", key]]) {
    const files = new Map([["in", bytes]]);
    const result = await runSipsCli([...args, "in", "-o", "out"], files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(key);
    expect(files).toEqual(new Map([["in", bytes]]));
  }
});

it("changes one DPI axis without resetting the other", async () => {
  const original = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).withMetadata({ density: 144 }).jpeg().toBuffer();
  const files = new Map([["in", original]]);
  expect((await runSipsCli(["-s", "dpiHeight", "150.5", "in"], files)).exitCode).toBe(0);
  expect(readImageMetadata(files.get("in")!).resolution).toEqual({ x: 144, y: 150.5, unit: "inch" });
  expect((await runSipsCli(["-d", "dpiHeight", "in"], files)).exitCode).toBe(0);
  expect(readImageMetadata(files.get("in")!).resolution).toEqual({ x: 144, y: 72, unit: "inch" });
});
