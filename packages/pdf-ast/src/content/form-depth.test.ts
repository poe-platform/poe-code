import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { trackAnonymousFiles } from "../../testing/fuse.js";

function nestedForms(depth: number, cycle = false) {
  const document = PdfDocument.create(), page = document.addPage([200, 100]);
  const xobjects = cosDict();
  const resources = cosDict({ XObject: xobjects, Font: cosDict({ F1: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
  }) }) });
  let content = "BT /F1 12 Tf 20 40 Td (DEPTH) Tj ET";
  for (let index = 0; index < depth; index++) {
    const form = document.cos.allocateObject(cosStream(cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"),
      BBox: cosArray([0, 0, 200, 100].map(value => cosNumber(value))),
    }), new TextEncoder().encode(cycle ? `/F${index} Do` : content)));
    dictSet(xobjects, `F${index}`, form);
    content = `/F${index} Do`;
  }
  dictSet(page.pageDict, "Resources", resources);
  page.setRawContentStream(new TextEncoder().encode(content));
  return document.save();
}

async function retained(bytes: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  const live = trackAnonymousFiles(fs);
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", bytes);
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const storage = { fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(source, storage);
  return { document, storage, page: (await document.pages().next()).value!,
    async close() {
      await document.close(); await source.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(live.size).toBe(0);
    },
  };
}

async function collect(chunks: AsyncIterable<Uint8Array>) {
  const output = []; for await (const chunk of chunks) output.push(chunk);
  return Buffer.concat(output);
}

it.each([8, 9, 16])("extracts and renders %i nested Forms with the same appearance", async depth => {
  const bytes = nestedForms(depth), document = PdfDocument.load(bytes);
  expect(document.extractText().trim()).toBe("DEPTH");
  const expected = PdfDocument.load(nestedForms(8)).getPage(0).renderToBitmap({ scale: 1 });
  const f = await retained(bytes);
  try {
    expect((await collect(f.page.streamLayoutText(f.storage))).toString().trim()).toBe("DEPTH");
    const rendered = await renderRetainedPagePixels(f.page, f.storage, { scale: 1, maxResourceBytes: 64 * 1024 * 1024 });
    expect(rendered.width).toBe(expected.width); expect(rendered.height).toBe(expected.height);
    expect(await collect(rendered.pixels)).toEqual(Buffer.from(expected.data));
  } finally { await f.close(); }
});

it("uses an explicit evaluation limit independently of COS parser depth", () => {
  const document = PdfDocument.load(nestedForms(16), { maxRecursionDepth: 64 });
  expect(() => document.extractText({ maxFormDepth: 8 })).toThrow("PDF Form nesting limit exceeded");
  expect(document.extractText({ maxFormDepth: 16 }).trim()).toBe("DEPTH");
  expect(() => document.renderPageToPng(0, { maxFormDepth: 8 })).toThrow("PDF Form nesting limit exceeded");
  const deeper = PdfDocument.load(nestedForms(101));
  expect(() => deeper.extractText()).toThrow("PDF Form nesting limit exceeded");
  expect(deeper.extractText({ maxFormDepth: 101 }).trim()).toBe("DEPTH");
});

it.each([-1, 1.5, NaN, Infinity])("rejects invalid Form depth %s", maxFormDepth => {
  expect(() => PdfDocument.load(nestedForms(1)).extractText({ maxFormDepth })).toThrow("Invalid maxFormDepth");
});

it.each(["depth", "resource", "staging", "cancel", "cycle"])("cleans retained Form cursors after %s refusal", async mode => {
  const f = await retained(nestedForms(mode === "cycle" ? 1 : 16, mode === "cycle"));
  const controller = new AbortController(), reason = new Error("cancel nested Forms");
  let admitted = 0;
  const options = {
    maxFormDepth: mode === "depth" || mode === "cycle" ? 8 : 16,
    ...(mode === "resource" ? { maxResourceBytes: 200_000 } : {}),
    ...(mode === "staging" ? { maxStagingBytes: 0 } : {}),
    signal: controller.signal,
    onAllocation(bytes: number) {
      admitted += bytes;
      if (mode === "cancel" && admitted > 200_000) controller.abort(reason);
    },
  };
  try {
    const work = collect(f.page.streamLayoutText(f.storage, options));
    if (mode === "cancel") await expect(work).rejects.toBe(reason);
    else await expect(work).rejects.toMatchObject({ code: "E_LIMIT" });
    if (mode !== "cycle") expect((await collect(f.page.streamLayoutText(f.storage, { maxFormDepth: 16 }))).toString().trim()).toBe("DEPTH");
  } finally { await f.close(); }
});

it("bounds circular buffered Forms", () => {
  expect(() => PdfDocument.load(nestedForms(1, true)).extractText({ maxFormDepth: 8 }))
    .toThrow("PDF Form nesting limit exceeded");
});

it("allows ordinary page content with a zero Form limit", () => {
  expect(PdfDocument.load(nestedForms(0)).extractText({ maxFormDepth: 0 }).trim()).toBe("DEPTH");
  expect(() => PdfDocument.load(nestedForms(1)).getPage(0).renderToBitmap({ maxFormDepth: 0 }))
    .toThrow("PDF Form nesting limit exceeded");
});

it("honors the caller's Form limit in retained rendering", async () => {
  const f = await retained(nestedForms(16));
  try {
    const rendered = await renderRetainedPagePixels(f.page, f.storage, { scale: 1, maxFormDepth: 8 });
    await expect(collect(rendered.pixels)).rejects.toThrow("PDF Form nesting limit exceeded");
  } finally { await f.close(); }
});
