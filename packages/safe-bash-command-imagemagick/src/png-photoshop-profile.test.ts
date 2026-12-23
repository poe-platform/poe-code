import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";

import { readImageMetadata, decodeImage } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

// ExifTool t/images/ExifTool.jpg; shared with the EXIF SensingMethod regression.
const input = readFileSync(new URL("./fixtures/exif-sensing.jpg", import.meta.url));
const metadata = readImageMetadata(new Uint8Array(input));
// ImageMagick 7.1.2-35 Q16-HDRI recorded references.
const references = JSON.parse(readFileSync(new URL("./fixtures/png-photoshop-native.json", import.meta.url), "utf8"));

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
      const warning = !format && !options.includes("-strip") && !options.includes("*")
        ? "magick: profile 'icc': 'RGB ': RGB color space not permitted on grayscale PNG\n" : "";
      expect(await run(["/input.jpg", "-set", "comment", "profile preservation", ...options, `${format}/out.png`])).toMatchObject({ exitCode: 0, stderr: warning });
      const output = files.get("/out.png")!;
      const actual = rawProfiles(output), expected = references["original " + [...options, `${format || "PNG:"}-`].join(" ")];
      expect(actual["8bim"] ? createHash("sha256").update(actual["8bim"]).digest("hex") : null).toBe(expected.photoshop);
      expect(actual.iptc ? createHash("sha256").update(actual.iptc).digest("hex") : null).toBe(expected.iptc);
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
        const actual = readImageMetadata(output), expected = references[(source === input ? "original " : "no-exif ") + [...options, "-resample", target, `${format}:-`].join(" ")];
        expect(actual.photoshop ? createHash("sha256").update(actual.photoshop).digest("hex") : null).toBe(expected.photoshop);
        expect(actual.iptc ? createHash("sha256").update(actual.iptc).digest("hex") : null).toBe(expected.iptc);
        expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
        expect(actual.resolution ?? null).toEqual(expected.resolution);
      }
    }
  });
