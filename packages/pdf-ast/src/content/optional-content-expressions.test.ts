import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNull, cosNumber, cosStream, dictSet, type PdfCosNode } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { isOptionalContentVisible } from "./evaluator.js";

function fixture(indirect = false) {
  const doc = PdfDocument.create(), page = doc.addPage([160, 120]);
  const on = doc.cos.allocateObject(cosDict({ Type: cosName("OCG") }));
  const off = doc.cos.allocateObject(cosDict({ Type: cosName("OCG") }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "OCProperties", cosDict({
    OCGs: cosArray([on, off]), D: cosDict({ ON: cosArray([on]), OFF: cosArray([off]) }),
  }));
  const expression = (operator: string, ...operands: PdfCosNode[]) => {
    const value = cosArray([cosName(operator), ...operands]);
    return indirect ? doc.cos.allocateObject(value) : value;
  };
  const membership = (policy: string, ve?: PdfCosNode) => doc.cos.allocateObject(cosDict({
    Type: cosName("OCMD"), P: cosName(policy), OCGs: cosArray([on, off]), ...(ve ? { VE: ve } : {}),
  }));
  // ISO 32000-1 8.11.2.3; negative /VE results override AnyOn, positives override AllOff.
  const rows = [
    ["ON", on, true], ["OFF", off, false],
    ["AnyOn", membership("AnyOn"), true], ["AllOn", membership("AllOn"), false],
    ["AnyOff", membership("AnyOff"), true], ["AllOff", membership("AllOff"), false],
    ["VE_NOT", membership("AnyOn", expression("Not", on)), false],
    ["VE_AND", membership("AnyOn", expression("And", on, off)), false],
    ["VE_OR", membership("AllOff", expression("Or", off, on)), true],
    ["VE_NESTED", membership("AllOff", expression("Not", expression("And", on, off))), true],
    ["VE_FALSE", membership("AnyOn", expression("Or", off, expression("Not", on))), false],
    ["VE_TRUE", membership("AllOff", expression("And", on, expression("Not", off))), true],
  ] as const;
  dictSet(page.pageDict, "Resources", cosDict({
    Font: cosDict({ F1: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }),
    Properties: cosDict(Object.fromEntries(rows.map(([label, node]) => [label, node]))),
  }));
  page.setRawContentStream(rows.map(([label], index) =>
    `/OC /${label} BDC .2 .6 .8 rg 2 ${index * 10 + 2} 6 6 re f BT /F1 6 Tf 12 ${index * 10 + 2} Td (${label}) Tj ET EMC`
  ).join("\n"));
  return { doc, page, on, off, membership, expression, rows };
}

it.each([false, true])("honors /VE before policy in buffered raster and text (indirect=%s)", indirect => {
  const { page, rows } = fixture(indirect);
  expect(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""))
    .toBe(rows.filter(([, , visible]) => visible).map(([label]) => label).join(""));
  const bitmap = page.renderToBitmap({ scale: 1 });
  rows.forEach(([, , visible], index) => {
    const at = ((119 - (index * 10 + 5)) * bitmap.width + 5) * 4;
    expect([...bitmap.data.slice(at, at + 3)]).toEqual(visible ? [51, 153, 204] : [255, 255, 255]);
  });
});

it.each([false, true])("evaluates retained raster and text with stored expressions (indirect=%s)", async indirect => {
  const { doc, rows } = fixture(indirect);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  const retained = await PdfRetainedDocument.open(source, storage, {
    valueArrays: { arrayStorage: backing, storedArrayKeys: ["VE", "ON", "OFF", "OCGs"],
      dictionaryStorage: backing, storedDictionaryKeys: ["OCProperties", "D", "Usage", "View"] },
  });
  try {
    const page = (await retained.pages().next()).value!;
    let text = "";
    for await (const event of page.evaluateSteps(storage, { imageStorage: backing, skipGlyphOutlines: true })) {
      if (event.operation.kind === "glyph") text += event.operation.value.unicode;
    }
    expect(text).toBe(rows.filter(([, , visible]) => visible).map(([label]) => label).join(""));
    const rendered = await renderRetainedPagePixels(page, storage, { scale: 1, imageStorage: backing });
    const chunks = [];
    for await (const chunk of rendered.pixels) chunks.push(chunk);
    const pixels = Buffer.concat(chunks);
    rows.forEach(([, , visible], index) => {
      const at = ((119 - (index * 10 + 5)) * 160 + 5) * 4;
      expect([...pixels.slice(at, at + 3)]).toEqual(visible ? [51, 153, 204] : [255, 255, 255]);
    });
  } finally { await retained.close(); await source.close(); await backing.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("keeps absent/null /VE policy fallback, single members and usage overrides", () => {
  const { doc, on, off, membership, expression } = fixture();
  expect(isOptionalContentVisible(doc.cos, membership("AllOff", cosNull()))).toBe(false);
  expect(isOptionalContentVisible(doc.cos, cosDict({ Type: cosName("OCMD"), OCGs: off }))).toBe(false);
  expect(isOptionalContentVisible(doc.cos, cosDict({ Type: cosName("OCMD") }))).toBe(true);
  dictSet(doc.cos.resolveDict(on)!, "Usage", cosDict({ View: cosDict({ ViewState: cosName("OFF") }) }));
  expect(isOptionalContentVisible(doc.cos, membership("AllOff", expression("Not", on)))).toBe(true);
});

it.each(["empty", "operator", "arity", "operand", "group", "no operands", "root", "cycle", "depth"])("rejects %s expressions without falling back to policy", async mode => {
  const { doc, on, membership, expression, page } = fixture();
  let ve: PdfCosNode;
  if (mode === "empty") ve = cosArray([]);
  else if (mode === "operator") ve = expression("Xor", on);
  else if (mode === "arity") ve = expression("Not", on, on);
  else if (mode === "operand") ve = expression("And", on, cosNumber(1));
  else if (mode === "group") ve = expression("Or", on, cosDict());
  else if (mode === "no operands") ve = expression("And");
  else if (mode === "root") ve = on;
  else {
    const array = cosArray([cosName("Not")]);
    ve = doc.cos.allocateObject(array);
    if (mode === "cycle") array.items.push(ve);
    else {
      array.items.push(on);
      for (let i = 0; i < 150; i++) ve = doc.cos.allocateObject(expression("Not", ve));
    }
  }
  const layer = membership("AnyOn", ve);
  const code = mode === "cycle" || mode === "depth" ? "E_LIMIT" : "E_PARSE";
  expect(() => isOptionalContentVisible(doc.cos, layer)).toThrowError(expect.objectContaining({ code }));
  dictSet(page.getResourcesDict()!, "Properties", cosDict({ Layer: layer }));
  page.setRawContentStream("/OC /Layer BDC 0 0 5 5 re f EMC");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    const selected = (await retained.pages().next()).value!;
    const consume = async () => { for await (const ignored of selected.evaluateSteps(storage)) void ignored; };
    await expect(consume()).rejects.toThrowError(expect.objectContaining({ code }));
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["limit", "cancel"])("propagates %s during expression operand resolution and cleans backing", async mode => {
  const { doc, on, membership, expression, page } = fixture(true);
  const ve = expression("And", ...Array.from({ length: 128 }, () => on));
  dictSet(page.getResourcesDict()!, "Properties", cosDict({ Layer: membership("AllOff", ve) }));
  page.setRawContentStream("/OC /Layer BDC 0 0 5 5 re f EMC");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const retained = await PdfRetainedDocument.open(source, storage);
  const controller = new AbortController(), reason = new Error("cancel expression");
  let operands = 0;
  const lookup = retained.lookup.bind(retained);
  const spy = vi.spyOn(retained, "lookup").mockImplementation(async (...args) => {
    if (args[0]?.kind === "ref" && args[0].objectNumber === on.objectNumber && ++operands === 3 && mode === "cancel") controller.abort(reason);
    return lookup(...args);
  });
  try {
    const selected = (await retained.pages().next()).value!;
    const consume = async () => {
      for await (const ignored of selected.evaluateSteps(storage, { chunkBytes: 8, maxResourceBytes: mode === "limit" ? 8000 : Infinity, signal: controller.signal })) void ignored;
    };
    if (mode === "cancel") await expect(consume()).rejects.toBe(reason);
    else await expect(consume()).rejects.toThrowError(expect.objectContaining({ code: "E_LIMIT" }));
    expect(operands).toBeGreaterThan(0);
  } finally { spy.mockRestore(); await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});


it("shares expression visibility with annotation appearances and stored dictionaries", async () => {
  const { doc, page, on, off, expression, membership } = fixture();
  page.setRawContentStream("");
  const appearance = doc.cos.allocateObject(cosStream(cosDict({
    BBox: cosArray([0, 0, 10, 10].map(value => cosNumber(value))),
  }), new TextEncoder().encode(".2 .6 .8 rg 0 0 10 10 re f")));
  dictSet(page.pageDict, "Annots", cosArray([expression("Not", on), expression("Or", on, off)].map((ve, i) => cosDict({
    Type: cosName("Annot"), Subtype: cosName("Square"), OC: membership("AnyOn", ve),
    Rect: cosArray([i * 20, 0, i * 20 + 10, 10].map(value => cosNumber(value))), AP: cosDict({ N: appearance }),
  }))));
  const expected = page.renderToBitmap({ scale: 1 });
  expect([...expected.data.slice((115 * 160 + 5) * 4, (115 * 160 + 5) * 4 + 3)]).toEqual([255, 255, 255]);
  expect([...expected.data.slice((115 * 160 + 25) * 4, (115 * 160 + 25) * 4 + 3)]).toEqual([51, 153, 204]);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  const retained = await PdfRetainedDocument.open(source, storage, {
    valueArrays: { arrayStorage: backing, storedArrayKeys: ["VE"], dictionaryStorage: backing, storedDictionaryKeys: ["D"] },
  });
  try {
    const selected = (await retained.pages().next()).value!;
    const rendered = await renderRetainedPagePixels(selected, storage, { scale: 1, imageStorage: backing });
    const chunks = [];
    for await (const chunk of rendered.pixels) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected.data));
  } finally { await retained.close(); await source.close(); await backing.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
