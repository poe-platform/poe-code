import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { decodeImage, getImageProperty, readImageMetadata } from "@poe-code/image-ast";
import { makeChunk } from "../tests/png-chunk.js";
import { runMagickCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// vcl/qa/cppunit/graphicfilter/data/png/pass/black.png (original GIMP output).
const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAIAAAADnC86AAAAAXNSR0IArs4c6QAAAAlwSFlzAAALEwAACxMBAJqcGAAAAAd0SU1FB9wEEQsoB3thNCYAAAAZdEVYdENvbW1lbnQAQ3JlYXRlZCB3aXRoIEdJTVBXgQ4XAAAAHElEQVRYw+3BAQ0AAADCoPdPbQ43oAAAAADg3wAS6AABpoziywAAAABJRU5ErkJggg==", "base64");
const comment = "Created with GIMP";
const variants = [
  { name: "original tEXt", bytes: original },
  ...["tEXt", "zTXt"].flatMap(type => (type === "tEXt" ? ["comment"] : ["comment", "Comment"]).map(key => {
    const start = original.indexOf("tEXt") - 4;
    const end = start + original.readUInt32BE(start) + 12;
    const payload = Buffer.concat([Buffer.from(key + "\0"), type === "zTXt" ? Buffer.concat([Buffer.of(0), deflateSync(comment)]) : Buffer.from(comment)]);
    return { name: `${key} ${type}`, bytes: Buffer.concat([original.subarray(0, start), makeChunk(type, payload), original.subarray(end)]) };
  }))
];

it.each(variants)("preserves $name comments and the recorded black pixels", ({ bytes }) => {
  const files = new Map<string, Uint8Array>([["/in.png", bytes]]);
  expect(runMagickCliSync(["identify", "-format", "%c|%[comment]", "/in.png"], files))
    .toEqual({ exitCode: 0, stdout: `${comment}|${comment}`, stderr: "" });
  for (const { edits, expected } of [
    { edits: [], expected: comment },
    { edits: ["-set", "comment", "Explicit 614"], expected: "Explicit 614" },
    { edits: ["-set", "CoMmEnT", "mixed"], expected: "mixed" },
    { edits: ["+set", "comment"], expected: "" },
    { edits: ["-strip"], expected: "" }
  ]) {
    for (const format of ["gif", "tiff", "png"]) {
      const output = `/out.${format}`;
      expect(runMagickCliSync(["/in.png", ...edits, output], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const data = files.get(output)!;
      const metadata = readImageMetadata(data);
      expect(getImageProperty(metadata.properties, "comment") ?? "").toBe(expected);
      const image = decodeImage(data);
      expect([image.width, image.height]).toEqual([40, 40]);
      expect(image.data).toEqual(Uint8Array.from({ length: 40 * 40 * 4 }, (_, index) => index % 4 === 3 ? 255 : 0));
      if (format !== "gif" && edits.length === 0) {
        expect(metadata.density).toBeCloseTo(readImageMetadata(bytes).density!, 1);
        if (format === "png") expect(metadata.properties).toMatchObject(Object.fromEntries(Object.entries(readImageMetadata(bytes).properties!).filter(([key]) => key.toLowerCase() === "comment")));
      }
    }
  }
  expect(files.get("/in.png")).toEqual(bytes);
});
