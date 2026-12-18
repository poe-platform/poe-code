import assert from "node:assert/strict";
import { test } from "node:test";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { editTiff, inspectTiff } from "./tiff.js";
import { editPng, inspectPng } from "./png.js";
import { fixture, jpegFrameScan } from "../tests/fixtures.js";

const options = { signal: new AbortController().signal };
// Recorded with ExifTool 13.59 (registry source SHA-256 verified): += shifts
// scalar numbers; -= conditionally deletes them. Date -= subtracts a duration.
test("JPEG exposure and lens writes use EXIF numeric types and preserve image bytes", () => {
  for (const little of [true, false]) {
    const empty = new Uint8Array(little ? [73,73,42,0,8,0,0,0,0,0,0,0,0,0] : [77,77,0,42,0,0,0,8,0,0,0,0,0,0]);
    for (const format of ["JPEG", "TIFF"]) {
      const input = format === "JPEG" ? new Uint8Array([255,216,255,225,0,22,69,120,105,102,0,0,...empty,...jpegFrameScan]) : empty;
      const edit = format === "JPEG" ? editJpeg : editTiff;
      const inspect = format === "JPEG" ? inspectJpeg : inspectTiff;
      const values = { ExposureTime: "1/125", FNumber: "2.8", ISO: "100", FocalLength: "50", LensModel: "Prime", Artist: "Bob" };
      const output = edit(input, Object.entries(values).map(([name, value]) => ({ name, value, operation: "set" })), options);
      const tags = new Map(inspect(output, options).tags.map(tag => [tag.name, tag]));
      assert.equal(tags.get("ExposureTime")?.value, "0.008");
      assert.equal(tags.get("ExposureTime")?.printValue, "1/125");
      for (const [name, value] of Object.entries(values).slice(1)) assert.equal(tags.get(name)?.value, value);
      assert.equal(tags.get("LensModel")?.group, "ExifIFD");
      if (format === "JPEG") assert.deepEqual(output.slice(-jpegFrameScan.length), new Uint8Array(jpegFrameScan));
      const shifted = edit(output, [
        { name: "ISO", operation: "remove", value: "10" },
        { name: "FNumber", operation: "add", value: "1" },
        { name: "LensModel", operation: "remove", value: "Prime" },
        { name: "Artist", operation: "remove", value: "absent" },
      ], options);
      const next = new Map(inspect(shifted, options).tags.map(tag => [tag.name, tag.value]));
      assert.equal(next.get("ISO"), "100");
      assert.equal(next.get("FNumber"), "3.8");
      assert.equal(next.get("LensModel"), undefined);
      assert.equal(next.get("Artist"), "Bob");
    }
  }
});

test("JPEG conditional edits leave absent and unmatched tags byte exact", () => {
  const input = new Uint8Array([255,216,...jpegFrameScan]);
  assert.deepEqual(editJpeg(input, [{ name: "ISO", operation: "add", value: "100" }], options), input);
  const seeded = editJpeg(input, [{ name: "Comment", operation: "set", value: "keep" }], options);
  assert.deepEqual(editJpeg(seeded, [{ name: "Comment", operation: "remove", value: "absent" }], options), seeded);
  assert.deepEqual(editJpeg(seeded, [{ name: "Comment", operation: "remove", value: "keep" }], options), input);
});

test("PNG numeric shifts edit each text instance and preserve conditional deletion", () => {
  const input = fixture("10", "20");
  const shifted = editPng(input, [{ name: "Title", operation: "add", value: "2" }], options);
  const values = (bytes: Uint8Array) => inspectPng(bytes, options).tags.filter(tag => tag.name === "Title").map(tag => tag.value);
  assert.deepEqual(values(shifted), ["12", "22"]);
  assert.deepEqual(editPng(shifted, [{ name: "Title", operation: "remove", value: "2" }], options), shifted);
  assert.deepEqual(values(editPng(shifted, [{ name: "Title", operation: "remove", value: "12" }], options)), ["22"]);
});

test("PNG shifting mixed text instances retains their order and unchanged bytes", () => {
  const input = fixture("10", "not a number");
  const output = editPng(input, [{ name: "Title", operation: "add", value: "2" }], options);
  assert.deepEqual(inspectPng(output, options).tags.filter(tag => tag.name === "Title").map(tag => tag.value), ["12", "not a number"]);
});

for (const format of ["PNG", "JPEG"]) {
  test(`${format} date shifts cross leap-day boundaries and keep neighboring metadata`, () => {
    const edit = format === "PNG" ? editPng : editJpeg;
    const inspect = format === "PNG" ? inspectPng : inspectJpeg;
    const original = format === "PNG" ? fixture("keep") : new Uint8Array([255,216,...jpegFrameScan]);
    const input = edit(original, [{ name: "ModifyDate", operation: "set", value: "2024:02:29 23:30:00" }], options);
    const output = edit(input, [{ name: "ModifyDate", operation: "add", value: "1:30" }], options);
    assert.equal(inspect(output, options).tags.find(tag => tag.name === "ModifyDate")?.value, "2024:03:01 01:00:00");
    const reversed = edit(output, [{ name: "ModifyDate", operation: "remove", value: "1:30" }], options);
    assert.equal(inspect(reversed, options).tags.find(tag => tag.name === "ModifyDate")?.value, "2024:02:29 23:30:00");
    if (format === "PNG") assert.equal(inspect(output, options).tags.find(tag => tag.name === "Title")?.value, "keep");
    assert.throws(() => edit(input, [{ name: "ModifyDate", operation: "add", value: "1:30" }], { ...options, maxOutputBytes: 1 }), /output budget/);
  });
}
