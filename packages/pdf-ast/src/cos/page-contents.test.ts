import { expect, it } from "vitest";
import { cosRef, dictGet } from "../ast.js";
import fixtures from "../fixtures/duplicate-contents.json" with { type: "json" };
import { parseCosDocument } from "./parser.js";
import { serializeCosDocument } from "./writer.js";

for (const [name, pdf] of Object.entries(fixtures)) {
  it(`normalizes ${name} page Contents and preserves the effective reference`, () => {
    const warnings: string[] = [];
    const input = Uint8Array.from(pdf, character => character.charCodeAt(0));
    const document = parseCosDocument(input, { onWarning: message => warnings.push(message) });
    const page = document.resolveDict(cosRef(3))!;
    expect(page.entries.filter(entry => entry.key.decoded === "Contents")).toHaveLength(1);
    expect(dictGet(page, "Contents")).toMatchObject({ kind: "ref", objectNumber: name === "new-old" ? 4 : 5 });
    expect(page.entries.map(entry => entry.key.decoded)).toEqual(["Type", "Parent", "MediaBox", "Resources", "Contents"]);
    expect(warnings).toEqual(name === "clean" ? [] : ["dictionary has duplicated key /Contents; last occurrence overrides earlier ones"]);
    const output = serializeCosDocument({ objects: [...document.objects.values()], rootRef: document.rootRef! });
    expect(new TextDecoder().decode(output).split("/Contents")).toHaveLength(2);
    warnings.length = 0;
    const reopened = parseCosDocument(output, { onWarning: message => warnings.push(message) });
    expect(warnings).toEqual([]);
    for (const number of [4, 5]) {
      const original = document.resolve(cosRef(number)), rewritten = reopened.resolve(cosRef(number));
      expect(original?.kind).toBe("stream");
      if (original?.kind !== "stream" || rewritten?.kind !== "stream") throw new Error("Missing content stream");
      expect(rewritten.rawBytes).toEqual(original.rawBytes);
    }
  });
}
