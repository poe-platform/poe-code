import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { replaceDocumentImage } from "./image-replacement.js";
import { readDocumentArchive } from "./admission.js";
import { DocumentPackage } from "./package.js";
import { DocumentXmlEditor } from "./xml-write.js";
import {
  replacementFixture, replacementBinary, replacementContext, textContext,
  rewriteReplacementFixture
} from "../tests/fixtures/image-replacement.js";

const dpiNamespace = "http://schemas.microsoft.com/office/drawing/2010/main";
const dpiUri = "{28A0092B-C50C-407E-A947-70E740481C1C}";
const extension = (value: string) => `<di:extLst><di:ext uri="${dpiUri}"><dpi:useLocalDpi xmlns:dpi="${dpiNamespace}" val="${value}"/></di:ext></di:extLst>`;
const replacement = new Uint8Array(readFileSync(new URL("../tests/fixtures/local-dpi/replacement.png", import.meta.url)));

it.each(["0", "1", "true", "false"].flatMap(value => [false, true].map(shared => ({ value, shared }))))(
  "preserves local DPI $value, crop and other parts when replacing shared=$shared",
  async ({ value, shared }) => {
    const input = await rewriteReplacementFixture(await replacementFixture(), files => {
      const xml = new TextDecoder().decode(files.get("word/document.xml"));
      files.set("word/document.xml", new TextEncoder().encode(xml
        .replaceAll('<di:blip ri:embed="rId2"/>', `<di:blip ri:embed="rId2">${extension(value)}</di:blip>`)
        .replaceAll("<di:stretch>", '<di:srcRect l="123" r="456" t="789" b="12"/><di:stretch>')));
    });
    const original = input.slice();
    const volume = Volume.fromJSON({ "/out": "" });
    const result = await replaceDocumentImage(input, {
      operation: "images.replace",
      options: { image: 1, file: replacementBinary(replacement), shared, output: "-" }
    }, { ...replacementContext, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
    expect(input).toEqual(original);
    const before = await readDocumentArchive(input, textContext);
    const after = await readDocumentArchive(new Uint8Array(volume.readFileSync("/out") as Uint8Array), textContext);
    const document = (archive: typeof before) => new TextDecoder().decode(archive.members.find(item => item.name === "word/document.xml")!.bytes);
    expect(document(after)).toBe(shared ? document(before) : document(before).replace('ri:embed="rId2"', 'ri:embed="rId3"'));
    const graph = new DocumentPackage(after, textContext.limits);
    const edges = graph.relationships("/word/document.xml").filter(edge => edge.reltype.endsWith("/image"));
    expect(edges).toHaveLength(shared ? 1 : 2);
    expect(edges.find(edge => edge.rId === (shared ? "rId2" : "rId3"))!.target_part.bytes).toEqual(replacement);
    expect(result.changes).toHaveLength(shared ? 2 : 1);
    for (const member of before.members) {
      if (["word/document.xml", "word/_rels/document.xml.rels", "[Content_Types].xml"].includes(member.name)) continue;
      if (shared && member.name === "word/media/image-1.png") continue;
      expect(after.members.find(item => item.name === member.name)).toEqual(member);
    }
  }
);

it("replaces the Word-generated raster fixture while preserving its DPI metadata and unrelated package content", async () => {
  const context = { ...replacementContext, limits: { ...textContext.limits, maxExtraBytes: 65536 } };
  const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/local-dpi/input.docx", import.meta.url)));
  const original = input.slice();
  const volume = Volume.fromJSON({ "/out": "" });
  await replaceDocumentImage(input, {
    operation: "images.replace", options: { image: 1, file: replacementBinary(replacement), output: "-" }
  }, { ...context, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  expect(input).toEqual(original);
  const before = await readDocumentArchive(input, context);
  const after = await readDocumentArchive(new Uint8Array(volume.readFileSync("/out") as Uint8Array), context);
  const graph = new DocumentPackage(after, context.limits);
  const edge = graph.relationships("/word/document.xml").find(edge => edge.reltype.endsWith("/image"))!;
  expect(edge.target_part.bytes).toEqual(replacement);
  for (const member of before.members) {
    if (["word/_rels/document.xml.rels", "[Content_Types].xml", "word/media/image1.png"].includes(member.name)) continue;
    const actual = after.members.find(item => item.name === member.name)!;
    if (member.name === "word/document.xml") {
      expect(new TextDecoder().decode(actual.bytes)).toBe(new TextDecoder().decode(member.bytes).replace('r:embed="rId5"', `r:embed="${edge.rId}"`));
    } else expect(actual.bytes).toEqual(member.bytes);
  }
});

it.each([
  extension("2"),
  extension("0").replace(dpiNamespace, "urn:unknown"),
  extension("0").replace(dpiUri, "urn:unknown"),
  extension("0").replace('val="0"', 'val="0" future="1"'),
  extension("0").replace("<di:extLst>", '<di:extLst future="1">'),
  extension("0").replace('<di:ext uri=', '<di:ext future="1" uri='),
  extension("0").replace("</di:ext>", '<dpi:future xmlns:dpi="urn:unknown"/></di:ext>'),
  extension("0").replace("</di:extLst>", '<di:ext uri="urn:unknown"/></di:extLst>'),
  extension("0") + extension("1"),
  extension("0").replace('val="0"/>', 'val="0"><dpi:future/></dpi:useLocalDpi>')
])("refuses unsupported DPI extension semantics before source acquisition (%s)", async markup => {
  const input = await rewriteReplacementFixture(await replacementFixture(1), files => {
    files.set("word/document.xml", new TextEncoder().encode(new TextDecoder().decode(files.get("word/document.xml"))
      .replace('<di:blip ri:embed="rId2"/>', `<di:blip ri:embed="rId2">${markup}</di:blip>`)));
  });
  let reads = 0, writes = 0;
  await expect(replaceDocumentImage(input, {
    operation: "images.replace", options: { image: 1, file: { kind: "vfs", path: "/replacement.png", capability: "test" }, output: "-" }
  }, {
    ...replacementContext,
    binaryResolver: { capability: "test", async *open() { reads++; yield replacement; } },
    stdout: { async write() { writes++; } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(reads).toBe(0);
  expect(writes).toBe(0);
});

it("keeps the DPI extension opaque while permitting the image relationship attribute", () => {
  const source = `<di:blip xmlns:di="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="old">${extension("0")}</di:blip>`;
  const editor = new DocumentXmlEditor(new TextEncoder().encode(source));
  const ext = editor.root.children[0]!.children[0]!;
  expect(() => editor.setAttribute(ext.children[0]!, "val", "1")).toThrow();
  expect(() => editor.replaceElement(ext, "")).toThrow();
  editor.setAttribute(editor.root, "r:embed", "new");
  expect(new TextDecoder().decode(editor.serialize())).toBe(source.replace('r:embed="old"', 'r:embed="new"'));
});

it.each(["conflict", "cancelled", "limit-exceeded"] as const)("preserves source and existing output on %s with local DPI metadata", async failure => {
  const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/local-dpi/input.docx", import.meta.url)));
  const filesystem = createMemoryFuseFileSystem();
  const sentinel = new TextEncoder().encode("existing output");
  await writeFuseFile(filesystem, "/input.docx", input);
  await writeFuseFile(filesystem, "/output.docx", sentinel);
  const stat = await statFusePath(filesystem, "/input.docx", { followFinal: false });
  const controller = new AbortController();
  if (failure === "cancelled") controller.abort();
  const context = { ...replacementContext, filesystem, signal: controller.signal,
    limits: { ...textContext.limits, maxExtraBytes: 65536 } };
  await expect(replaceDocumentImage(input, {
    operation: "images.replace", input: { path: "/input.docx", stat },
    options: { image: 1, file: replacementBinary(replacement), output: "/output.docx",
      force: failure !== "conflict", ...(failure === "limit-exceeded" ? { limit: [{ name: "embeddedMediaBytes", value: 1 }] } : {}) }
  }, context)).rejects.toMatchObject({ code: failure });
  expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  expect(await readFuseFile(filesystem, "/output.docx")).toEqual(sentinel);
  if (failure === "conflict") {
    await replaceDocumentImage(input, {
      operation: "images.replace", input: { path: "/input.docx", stat },
      options: { image: 1, file: replacementBinary(replacement), output: "/output.docx", force: true }
    }, context);
    const archive = await readDocumentArchive(await readFuseFile(filesystem, "/output.docx"), context);
    const graph = new DocumentPackage(archive, context.limits);
    expect(graph.relationships("/word/document.xml").find(edge => edge.reltype.endsWith("/image"))!.target_part.bytes).toEqual(replacement);
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  }
});
