import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { openRetainedXmlDocument } from "./retained-xml-document.js";
import { characters } from "./retained-values.js";

async function* chunks(value: string, size: number) {
  const bytes = new TextEncoder().encode(value);
  for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
}

for (const size of [1, 17]) {
  for (const value of ["alpha", "\ufeffalpha", "a\ufefflpha", "\ufeff\ufeffalpha", "雪😀", "\ufeff", ""]) {
    it(`preserves retained value characters ${JSON.stringify(value)} in ${size}-byte chunks`, async () => {
      let actual = "";
      for await (const character of characters(chunks(value, size))) actual += character;
      expect(actual).toBe(value);
    });
  }
  for (const [xml, expected] of [
    ["<r>alpha</r>", "alpha"],
    ["<r>\ufeffalpha</r>", "\ufeffalpha"],
    ["<r><![CDATA[\ufeffalpha]]></r>", "\ufeffalpha"],
    ["<r>&#xFEFF;alpha</r>", "\ufeffalpha"],
    ["<r>\ufeff\ufeffalpha</r>", "\ufeff\ufeffalpha"],
    ["<r>\ufeff</r>", "\ufeff"],
    ["<r>a\ufefflpha 雪😀</r>", "a\ufefflpha 雪😀"],
    ["\ufeff<r>alpha</r>", "alpha"],
    ["\ufeff<r>\ufeffalpha</r>", "\ufeffalpha"]
  ]) {
    it(`preserves XML content separately from its encoding signature: ${JSON.stringify(xml)} / ${size}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const document = await openRetainedXmlDocument(chunks(xml!, size), { workingStorage: { fs, directory: "/", cacheBytes: 16384 } });
      try {
        const output: Uint8Array[] = [];
        for await (const bytes of document.text(document.root)) output.push(bytes);
        expect(Buffer.concat(output).toString("utf8")).toBe(expected);
      } finally { await document.close(); await fs.destroy(); }
    });
  }
}
