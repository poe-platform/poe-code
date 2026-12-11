import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";

import { readImageMetadata, decodeImage } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

// ExifTool t/images/ExifTool.jpg; shared with the EXIF SensingMethod regression.
const input = readFileSync(new URL("./fixtures/exif-sensing.jpg", import.meta.url));
const metadata = readImageMetadata(new Uint8Array(input));
function rawProfiles(bytes: Uint8Array) {
  const profiles: Record<string, Uint8Array> = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at), type = Buffer.from(bytes.subarray(at + 4, at + 8)).toString();
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "zTXt") {
      const end = data.indexOf(0), key = Buffer.from(data.subarray(0, end)).toString();
      if (key.startsWith("Raw profile type ")) {
        const lines = inflateSync(data.subarray(end + 2)).toString().split("\n");
        const profile = Buffer.from(lines.slice(3).join(""), "hex");
        expect(profile.length).toBe(Number(lines[2]));
        profiles[key.slice(17)] = new Uint8Array(profile);
      }
    }
    at += length + 12;
  }
  return profiles;
}

  it(`preserves JPEG IPTC and Photoshop profiles in PNG (sync)`, async () => {
    expect(metadata.photoshop).toHaveLength(1940);
    expect(metadata.iptc).toHaveLength(342);

    const files = new Map([["/input.jpg", new Uint8Array(input)]]);

    const run = async (args: string[]) => {
      return runMagickCliSync(args, files);
    };
    for (const format of ["PNG24:", ""]) for (const options of [[], ["-strip"], ["+profile", "8bim"], ["+profile", "iptc"], ["+profile", "*"]]) {
      expect(await run(["/input.jpg", "-set", "comment", "profile preservation", ...options, `${format}/out.png`])).toMatchObject({ exitCode: 0, stderr: "" });
      const output = files.get("/out.png")!;
      const native = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["-", ...options, `${format || "PNG:"}-`], { input });
      expect(native.status, native.stderr.toString()).toBe(0);
      const actual = rawProfiles(output), expected = rawProfiles(native.stdout);
      for (const name of ["8bim", "iptc"]) expect(actual[name], `${format} ${options.join(" ")} ${name}`).toEqual(expected[name]);
      const decoded = readImageMetadata(output);
      expect(decoded.photoshop).toEqual(actual["8bim"]);
      expect(decoded.iptc).toEqual(actual.iptc);
      expect(decodeImage(output).data).toEqual(new Uint8Array(8 * 8 * 4).fill(255));
      if (!options.includes("-strip") && !options.includes("*")) {
        expect(decoded.properties?.comment).toBe("profile preservation");
        expect(decoded.exif).toBeDefined();
        expect(decoded.xmp).toEqual(metadata.xmp);
        if (format) expect(decoded.icc).toEqual(metadata.icc);
      }
      if (!options.length) {
        expect(await run(["/out.png", `${format}/roundtrip.png`])).toMatchObject({ exitCode: 0, stderr: "" });
        const roundtrip = files.get("/roundtrip.png")!;
        expect(rawProfiles(roundtrip)).toEqual(actual);
        expect(await run(["/out.png", "+profile", "iptc", `${format}/removed.png`])).toMatchObject({ exitCode: 0, stderr: "" });
        const removed = files.get("/removed.png")!;
        expect(rawProfiles(removed).iptc).toBeUndefined();
        expect(rawProfiles(removed)["8bim"]).toHaveLength(1586);
        expect(actual["8bim"]).toEqual(metadata.photoshop);
        expect(actual.iptc).toEqual(metadata.iptc);
        for (const name of ["8bim", "iptc"]) {
          const extracted = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["-", `${name}:-`], { input: output });
          expect(extracted.status, extracted.stderr.toString()).toBe(0);
          expect(new Uint8Array(extracted.stdout)).toEqual(actual[name]);
        }
      }
    }
  });

  it(`synchronizes Photoshop resolution for native reopen and resampling (sync)`, async () => {
    const noExif = Buffer.concat([input.subarray(0, 2), input.subarray(852)]);
    for (const source of [input, noExif]) for (const options of [[], ["-density", "100"], ["-units", "PixelsPerCentimeter", "-density", "40x20"], ["+profile", "iptc"], ["+profile", "8bim"]]) {

      const files = new Map([["/input.jpg", new Uint8Array(source)]]);

      const target = options.includes("100") ? "200" : "144";
      for (const format of ["PNG24", "JPEG"]) {
        const args = ["/input.jpg", ...options, "-resample", target, `${format}:/out`];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        const native = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["-", ...options, "-resample", target, `${format}:-`], { input: source });
        expect(native.status, native.stderr.toString()).toBe(0);
        const actual = readImageMetadata(output), expected = readImageMetadata(new Uint8Array(native.stdout));
        expect(actual.photoshop).toEqual(expected.photoshop);
        expect(actual.iptc).toEqual(expected.iptc);
        expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
        const reopen = (bytes: Uint8Array) => {
          const result = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["-", "-units", "PixelsPerInch", "-resample", target, "-format", "%wx%h|%x|%y", "info:"], { input: bytes });
          expect(result.status, result.stderr.toString()).toBe(0);
          return result.stdout.toString();
        };
        expect(reopen(output)).toBe(reopen(native.stdout));
      }
    }
  });
