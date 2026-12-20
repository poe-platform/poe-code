import { expect, it } from "vitest";
import { parseId3v1 } from "./id3.js";

it.each(["Café", "Zoë", "\tTitle\n\r\t", "\ufeffTitle", "Title\u00a0", "Title\0ignored"])(
  "preserves ID3v1 UTF-8 and control bytes in %j", value => {
    const bytes = new Uint8Array(128).fill(32);
    bytes.set(new TextEncoder().encode("TAG"));
    for (const offset of [3, 33, 63, 97]) bytes.set(new TextEncoder().encode(value), offset);
    const tags = parseId3v1(bytes);
    for (const key of ["title", "artist", "album", "comment"])
      expect(tags[key]).toBe(value.split("\0", 1)[0]);
  }
);

it("replaces invalid UTF-8 in ID3v1 without Latin-1 transcoding", () => {
  const bytes = new Uint8Array(128);
  bytes.set([84, 65, 71, 0xe9, 116, 0xe9]);
  expect(parseId3v1(bytes).title).toBe("�t�");
});
