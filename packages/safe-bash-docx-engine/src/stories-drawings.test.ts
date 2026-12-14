import { expect, it, onTestFinished, vi } from "vitest";
import { Volume } from "memfs";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import * as docx from "./index.js";
import { documentDialects } from "./dialect.js";
import { inlineImageRun } from "./inline-image-xml.js";
import { textContext, textFixture } from "../tests/fixtures/text.js";
import { assertPackageLinks, readPackage } from "../tests/assertions.js";

const encoding = { order: "input", compression: "store" } as const;
const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC", "base64"));
async function fixture(strict = false, annotation = "") {
  const ns = documentDialects[strict ? "strict" : "transitional"];
  const picture = (id: number) => `<w:p>${inlineImageRun(ns, id, "pixel", { width: 19050, height: 19050, crop: "" }, { alt: "Shared pixels", filename: "pixel.png" }).run}</w:p>`;
  const refs = '<w:headerReference w:type="default" r:id="header1"/><w:footerReference w:type="default" r:id="footer1"/>';
  const input = await textFixture(picture(1).replace('docPr id="1"', 'docPr id="01"') + `<w:p><w:pPr><w:sectPr>${refs}</w:sectPr></w:pPr></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:sectPr/>`, {
    header1: { kind: "header", xml: `<w:hdr xmlns:w="${ns.w}"><!--retain-->${picture(2)}${picture(777)}<w:p>${annotation}</w:p></w:hdr>` },
    footer1: { kind: "footer", xml: `<w:ftr xmlns:w="${ns.w}">${picture(3)}${picture(888)}</w:ftr>` }
  }, strict);
  const archive = await docx.readArchive(input, textContext);
  const members = archive.members.map(member => {
    if (member.name !== "[Content_Types].xml" && member.name !== "word/_rels/document.xml.rels") return member;
    const xml = new docx.DocumentXmlEditor(member.bytes);
    xml.insertChildren(xml.root, member.name === "[Content_Types].xml"
      ? '<Default xmlns="http://schemas.openxmlformats.org/package/2006/content-types" Extension="png" ContentType="image/png"/>'
      : `<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="pixel" Type="${ns.r}/image" Target="media/pixel.png"/>`);
    return { ...member, bytes: xml.serialize() };
  });
  for (const name of ["header1", "footer1"]) members.push({ name: `word/_rels/${name}.xml.rels`, directory: false, modified: new Date(0), bytes: new TextEncoder().encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="pixel" Type="${ns.r}/image" Target="media/pixel.png"/></Relationships>`) });
  members.push({ name: "word/media/pixel.png", directory: false, modified: new Date(0), bytes: png });
  const volume = Volume.fromJSON({ "/input": "" });
  await docx.writeArchive({ ...archive, members }, { async write(bytes) { volume.appendFileSync("/input", bytes); } }, encoding, textContext);
  return new Uint8Array(volume.readFileSync("/input") as Buffer);
}
function drawings(xml: docx.DocumentXmlEditor) {
  const result: docx.XmlElement[] = [], pending = [xml.root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.localName === "docPr" && Object.values(documentDialects).some(ns => node.namespace === ns.wp)) result.push(node);
    pending.push(...node.children);
  }
  return result;
}
function drawingIds(bytes: Uint8Array) {
  return drawings(new docx.DocumentXmlEditor(bytes)).map(node => Number(node.attributes.find(a => a.name === "id")!.value));
}

it.each([
  ["headers", false, false], ["footers", false, true], ["headers", true, true], ["footers", true, false]
] as const)("clones %s drawings with distinct IDs (strict %s, in-place %s)", async (kind, strict, inPlace) => {
  const input = await fixture(strict), source = readPackage(input), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  expect(docx.validateDocumentArchive(await docx.readArchive(input, textContext)).valid).toBe(true);
  await writeFuseFile(filesystem, "/input.docx", input);
  await writeFuseFile(filesystem, "/output.docx", new TextEncoder().encode("DRAWING-GUARD"));
  const context = { ...textContext, filesystem, encoding }, name = kind === "headers" ? "header" : "footer";
  const output = inPlace ? "/input.docx" : "/output.docx";
  let bytes: Uint8Array = input;
  for (let iteration = 0; iteration < 2; iteration++) {
    const before = readPackage(bytes), taken = new Set([...before].filter(([part]) => part.endsWith(".xml")).flatMap(([, part]) => drawingIds(part)));
    const path = iteration ? output : "/input.docx";
    const result = await docx.editDocumentStories(bytes, {
      operation: `${kind}.set`, input: { path, stat: await statFusePath(filesystem, path, { followFinal: false }) },
      options: { section: 2, linkToPrevious: false, ...(inPlace || iteration ? { inPlace: true } : { output, force: true }) }
    }, context);
    expect(result.affectedSections).toEqual([2]);
    bytes = await readFuseFile(filesystem, output);
    const parts = readPackage(bytes), sections = (await docx.inspectDocumentSections(bytes, {}, textContext)).items;
    const part = sections[1]![kind].default.part!.slice(1);
    expect(sections.map(section => section[kind].default.part)).toEqual([`/word/${name}1.xml`, `/${part}`, `/word/${name}1.xml`]);
    const ids = drawingIds(parts.get(part)!);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every(id => !taken.has(id))).toBe(true);
    const restored = new docx.DocumentXmlEditor(parts.get(part)!);
    const original = drawings(new docx.DocumentXmlEditor(source.get(`word/${name}1.xml`)!));
    drawings(restored).forEach((node, i) => restored.setAttribute(node, "id", original[i]!.attributes.find(a => a.name === "id")!.value));
    expect(restored.serialize()).toEqual(source.get(`word/${name}1.xml`));
    for (const retained of ["word/header1.xml", "word/footer1.xml", "word/media/pixel.png", "word/_rels/header1.xml.rels", "word/_rels/footer1.xml.rels"]) expect(parts.get(retained)).toEqual(source.get(retained));
    expect(parts.get(`word/_rels/${part.slice(5)}.rels`)).toEqual(source.get(`word/_rels/${name}1.xml.rels`));
    expect(drawingIds(parts.get("word/document.xml")!)).toEqual([1]);
    expect(docx.validateDocumentArchive(await docx.readArchive(bytes, textContext)).valid).toBe(true);
    assertPackageLinks(parts);
  }
  if (!inPlace) expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  for (const operation of [`${kind}.set`, `${kind}.remove`] as const) {
    await docx.editDocumentStories(bytes, { operation, options: { section: 2, ...(operation.endsWith(".set") ? { linkToPrevious: true } : {}), output: "/clean.docx", force: true } }, context);
    const cleaned = await readFuseFile(filesystem, "/clean.docx"), parts = readPackage(cleaned);
    expect(parts.has(`word/${name}3.xml`)).toBe(false);
    expect(parts.has(`word/_rels/${name}3.xml.rels`)).toBe(false);
    expect(parts.get("word/media/pixel.png")).toEqual(png);
    expect(parts.get(`word/${name}1.xml`)).toEqual(source.get(`word/${name}1.xml`));
    assertPackageLinks(parts);
    expect(docx.validateDocumentArchive(await docx.readArchive(cleaned, textContext)).valid).toBe(true);
  }
});

it.each(["abort", "late failure", "annotation"])("preserves the source and destination after %s during drawing cloning", async failure => {
  const input = await fixture(false, failure === "annotation" ? '<w:bookmarkStart w:id="4" w:name="Keep"/><w:bookmarkEnd w:id="4"/>' : "");
  const filesystem = createMemoryFuseFileSystem(), controller = new AbortController();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.docx", input);
  const sentinel = new TextEncoder().encode("DRAWING-GUARD");
  await writeFuseFile(filesystem, "/output.docx", sentinel);
  const publish = vi.spyOn(filesystem, "publish");
  if (failure === "late failure") publish.mockRejectedValue(new Error("offline"));
  if (failure === "abort") controller.abort();
  await expect(docx.editDocumentStories(input, { operation: "headers.set", options: { section: 2, linkToPrevious: false, output: "/output.docx", force: true } }, { ...textContext, signal: controller.signal, filesystem, encoding })).rejects.toMatchObject({ code: failure === "annotation" ? "unsupported-edit" : failure === "abort" ? "cancelled" : "sink-failure" });
  if (failure === "late failure") expect(publish).toHaveBeenCalledOnce();
  else expect(publish).not.toHaveBeenCalled();
  expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  expect(await readFuseFile(filesystem, "/output.docx")).toEqual(sentinel);
  expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.docx", "output.docx"]);
});
