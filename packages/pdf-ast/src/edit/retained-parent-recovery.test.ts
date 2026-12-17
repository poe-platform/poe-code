import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictDelete, dictGet, dictSet } from "../ast.js";
import { serializeCosDocument } from "../cos/writer.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { editRetainedDocument } from "./retained-graph.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

for (const edit of [undefined, false, true]) for (const backed of [false, true]) it.each(["clean", "missing", "dangling", "wrong-branch", "wrong-ancestor"])(`selects pages using actual Kids inheritance with %s Parent (backed=${backed}, prune=${edit})`, async mode => {
  const original = PdfDocument.create();
  for (const text of ["PAGE1", "PAGE2", "PAGE3"]) original.addPage([240, 180]).drawText(text, { x: 20, y: 40, size: 14 });
  const pages = original.getPages(), rootRef = dictGet(pages[0]!.dict, "Parent")!;
  const root = original.cos.resolveDict(rootRef)!;
  dictSet(root, "MediaBox", dictGet(pages[0]!.dict, "MediaBox")!);
  dictSet(root, "Resources", dictGet(pages[0]!.dict, "Resources")!);
  dictSet(root, "Rotate", cosNumber(0));
  const branch = original.cos.allocateObject(cosDict({ Type: cosName("Pages"), Parent: rootRef, Kids: cosArray(pages.slice(0, 2).map(page => page.ref)), Count: cosNumber(2),
    CropBox: cosArray([5, 10, 230, 170].map(value => cosNumber(value))), Rotate: cosNumber(90) }));
  dictSet(root, "Kids", cosArray([branch, pages[2]!.ref]));
  for (const page of pages) {
    dictDelete(page.dict, "MediaBox"); dictDelete(page.dict, "Resources"); dictSet(page.dict, "Parent", branch);
  }
  dictSet(pages[2]!.dict, "Parent", rootRef);
  const wrong = original.cos.allocateObject(cosDict({ Type: cosName("Pages"), MediaBox: cosArray([0, 0, 400, 300].map(value => cosNumber(value))), Rotate: cosNumber(180) }));
  if (mode === "missing") dictDelete(pages[1]!.dict, "Parent");
  if (mode === "dangling") dictSet(pages[1]!.dict, "Parent", cosRef(999));
  if (mode === "wrong-branch") dictSet(pages[1]!.dict, "Parent", wrong);
  if (mode === "wrong-ancestor") dictSet(original.cos.resolveDict(branch)!, "Parent", wrong);
  // Explicit page values override the actual ancestry.
  dictSet(pages[0]!.dict, "MediaBox", cosArray([0, 0, 120, 100].map(value => cosNumber(value))));
  dictSet(pages[0]!.dict, "CropBox", cosArray([0, 0, 110, 90].map(value => cosNumber(value))));
  dictSet(pages[0]!.dict, "Rotate", cosNumber(0));
  dictSet(pages[0]!.dict, "Resources", cosDict({ Font: cosDict({ F1: original.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") })) }) }));
  const bytes = serializeCosDocument({ objects: [...original.cos.objects.values()], rootRef: original.cos.rootRef });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const backing = backed ? new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }) : undefined;
  const retained = await PdfRetainedDocument.open(source, storage, backing ? { valueArrays: { arrayStorage: backing, storedArrayKeys: ["Kids"] } } : {});
  const edited = edit === undefined ? undefined : await editRetainedDocument(retained, storage, { removeUnreferencedResources: edit });
  try {
    const chunks = []; for await (const chunk of copyRetainedPagesChunks(edited?.document ?? retained, [1, 0, 2], storage)) chunks.push(chunk);
    const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    expect(output.getPages().map(page => page.extractText())).toEqual(["PAGE2", "PAGE1", "PAGE3"]);
    expect(output.getPages().map(page => page.getMediaBox())).toEqual([[0, 0, 240, 180], [0, 0, 120, 100], [0, 0, 240, 180]]);
    expect(output.getPages().map(page => page.getCropBox())).toEqual([[5, 10, 230, 170], [0, 0, 110, 90], [0, 0, 240, 180]]);
    expect(output.getPages().map(page => page.getRotation())).toEqual([90, 0, 0]);
    for (const [index, page] of output.getPages().entries()) {
      const resources = output.cos.resolveDict(dictGet(page.dict, "Resources"))!;
      const fonts = output.cos.resolveDict(dictGet(resources, "Font"))!;
      const font = output.cos.resolveDict(dictGet(fonts, "F1"))!;
      expect(dictGet(font, "BaseFont")).toMatchObject({ kind: "name", decoded: index === 1 ? "Courier" : "Helvetica" });
    }
  } finally { await edited?.close(); await retained.close(); await source.close(); await backing?.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
