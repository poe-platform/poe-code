import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { cosName, dictGet, dictSet, type PdfCosNode } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

const identity = (node: PdfCosNode | undefined) => node?.kind === "ref" ? node.objectNumber : undefined;
const bodies: string[] = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/media/optional-content-merge.json", import.meta.url), "utf8"));
function fixture(base: string) {
  const doc = PdfDocument.load(new TextEncoder().encode(`%PDF-1.7\n${bodies.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`));
  const props = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "OCProperties"))!;
  dictSet(doc.cos.resolveDict(dictGet(props, "D"))!, "BaseState", cosName(base));
  return doc;
}
for (const retained of [false, true]) it(`merges source-scoped optional content (${retained ? "retained" : "buffered"})`, async () => {
  const first = fixture("ON"), second = fixture("OFF"), fs = createMemoryFuseFileSystem();
  const storage = { fs, directory: "/" };
  let output: PdfDocument;
  if (retained) {
    await writeFuseFile(fs, "/first", first.save()); await writeFuseFile(fs, "/second", second.save());
    const a = await PdfFileSource.open(fs, "/first"), b = await PdfFileSource.open(fs, "/second");
    const ad = await PdfRetainedDocument.open(a, storage), bd = await PdfRetainedDocument.open(b, storage);
    try {
      const chunks = [];
      for await (const chunk of copyRetainedPagesChunks([{ document: ad, indices: [0] }, { document: bd, indices: [0] }, { document: ad, indices: [0] }], storage)) chunks.push(chunk);
      output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    } finally { await ad.close(); await bd.close(); await a.close(); await b.close(); }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["first", "second"]);
  } else {
    output = PdfDocument.create();
    for (const doc of [first, second, first]) output.copyPagesFrom(doc, [0]);
  }
  const props = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "OCProperties"))!;
  const groups = output.cos.resolveArray(dictGet(props, "OCGs"))!.items;
  expect(groups).toHaveLength(3);
  expect(new Set(groups.map(group => group.kind === "ref" && group.objectNumber)).size).toBe(3);
  const defaults = output.cos.resolveDict(dictGet(props, "D"))!;
  expect(output.cos.resolveArray(dictGet(defaults, "OFF"))!.items.map(identity)).toEqual(groups.map(identity));
  expect(output.cos.resolveArray(dictGet(defaults, "Locked"))!.items.map(identity)).toEqual(groups.map(identity));
  const configs = output.cos.resolveArray(dictGet(props, "Configs"))!.items;
  expect(configs).toHaveLength(3);
  for (const [i, page] of output.getPages().entries()) {
    const resources = page.getResourcesDict(), properties = output.cos.resolveDict(dictGet(resources, "Properties"))!;
    expect(identity(dictGet(properties, "Layer"))).toEqual(identity(groups[i]));
    const membership = output.cos.resolveDict(dictGet(properties, "Membership"))!;
    expect(output.cos.resolveArray(dictGet(membership, "OCGs"))!.items.map(identity)).toEqual([identity(groups[i])]);
    expect(identity(output.cos.resolveArray(dictGet(membership, "VE"))!.items[1])).toEqual(identity(groups[i]));
    const radios = output.cos.resolveArray(dictGet(defaults, "RBGroups"))!.items;
    expect(output.cos.resolveArray(radios[i])!.items.map(identity)).toEqual([identity(groups[i])]);
    const order = output.cos.resolveArray(dictGet(defaults, "Order"))!.items;
    expect(output.cos.resolveArray(order[i * 2 + 1])!.items.map(identity)).toEqual([identity(groups[i])]);
    const config = output.cos.resolveDict(configs[i])!;
    for (const key of ["Order", "Locked"]) expect(output.cos.resolveArray(dictGet(config, key))!.items.map(identity)).toEqual([identity(groups[i])]);
    const radio = output.cos.resolveArray(dictGet(config, "RBGroups"))!.items[0];
    expect(output.cos.resolveArray(radio)!.items.map(identity)).toEqual([identity(groups[i])]);
    expect(dictGet(config, "BaseState")).toMatchObject({ kind: "name", decoded: "Unchanged" });
    expect(output.cos.resolveArray(dictGet(config, "ON"))!.items.map(identity)).toEqual([identity(groups[i])]);
  }
  await fs.destroy();
});
