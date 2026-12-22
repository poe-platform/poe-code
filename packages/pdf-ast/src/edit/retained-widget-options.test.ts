import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

it.each(["Btn", "Ch"])("copies widget options according to inherited %s field semantics", async type => {
  const input = PdfDocument.create(), pages = [input.addPage(), input.addPage()];
  const widgets = pages.map(page => cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), P: page.ref,
    Rect: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }));
  const children = widgets.map(widget => input.cos.allocateObject(widget));
  const field = cosDict({ T: cosString("choice"), Kids: cosArray(children),
    Opt: input.cos.allocateObject(cosArray(["Red", "Blue"].map(label => input.cos.allocateObject(cosString(label))))) });
  const fieldRef = input.cos.allocateObject(field);
  const root = input.cos.allocateObject(cosDict({ FT: cosName(type), Ff: cosNumber(type === "Btn" ? 32768 : 0), Kids: cosArray([fieldRef]) }));
  dictSet(field, "Parent", root);
  for (const [index, widget] of widgets.entries()) {
    dictSet(widget, "Parent", fieldRef);
    dictSet(pages[index]!.pageDict, "Annots", cosArray([children[index]!]));
  }
  dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([root]) }));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input.save());
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), storage = { fs, directory: "/scratch", memoryBudget };
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, memoryBudget, signal: new AbortController().signal });
  const source = await PdfFileSource.open(fs, "/input.pdf"), document = await PdfRetainedDocument.open(source, storage);
  try {
    const chunks = [];
    for await (const chunk of copyRetainedPagesChunks([{ document, indices: [1], formState: new IntegerTable(backing) }], storage)) chunks.push(chunk);
    const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    const annotations = output.cos.resolveArray(dictGet(output.getPage(0).pageDict, "Annots"))!;
    const widget = output.cos.resolveDict(annotations.items[0])!, parent = output.cos.resolveDict(dictGet(widget, "Parent"))!;
    expect(output.cos.resolveArray(dictGet(parent, "Kids"))!.items).toHaveLength(1);
    const options = output.cos.resolveArray(dictGet(parent, "Opt"))!;
    expect(options.items.map(item => { const value = output.cos.resolve(item); return value?.kind === "string" && decodePdfString(value); }))
      .toEqual(type === "Btn" ? ["Blue"] : ["Red", "Blue"]);
  } finally { await document.close(); await source.close(); await backing.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  await fs.destroy();
});
