import { expect, it } from "vitest";
import { parseId3v1 } from "./id3.js";

it.each([0, 32])("omits ID3v1 text fields padded with byte %i", padding => {
  const bytes = new Uint8Array(128).fill(padding);
  bytes.set(new TextEncoder().encode("TAG"));
  bytes[125] = 0;
  bytes[126] = 4;
  bytes[127] = 17;
  expect(parseId3v1(bytes)).toEqual({ track: "4", genre: "17" });
});

it("keeps the full ID3v1.0 comment without inventing a track", () => {
  const bytes = new Uint8Array(128);
  bytes.set(new TextEncoder().encode("TAG"));
  bytes.set(new TextEncoder().encode("A comment with thirty letters!"), 97);
  bytes[127] = 17;
  expect(parseId3v1(bytes)).toEqual({ comment: "A comment with thirty letters!", genre: "17" });
});

it("omits an entirely empty trailer with unspecified genre", () => {
  const bytes = new Uint8Array(128);
  bytes.set(new TextEncoder().encode("TAG"));
  bytes[127] = 255;
  expect(parseId3v1(bytes)).toEqual({});
});
