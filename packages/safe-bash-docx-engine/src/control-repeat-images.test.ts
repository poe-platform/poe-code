import { expect, it } from "vitest";
import { layoutContext, layoutFixture, layoutNamespaces } from "../tests/fixtures/image-layout.js";
import { readArchive } from "./archive.js";
import { executeDocumentBatch } from "./batch.js";
import { DocumentBudget } from "./budget.js";
import { DocumentXmlEditor } from "./xml-write.js";
import { applyDocumentTemplate } from "./template.js";
import { relationshipXmlRows } from "./relationship-xml.js";
import { extractDocumentText } from "./text.js";
import { inspectDocumentControls } from "./controls.js";

const field = '<w:sdt><w:sdtPr><w:id w:val="12"/><w:tag w:val="name"/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Old</w:t></w:r></w:sdtContent></w:sdt>';
const region = (content: string) => `<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:sdtPr><w:id w:val="10"/><w:tag w:val="items"/><v:repeatingSection/></w:sdtPr><w:sdtContent><w:sdt><w:sdtPr><w:id w:val="11"/><v:repeatingSectionItem/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt></w:sdtContent></w:sdt>`;
const records = (count: number) => Array.from({ length: count }, (_, index) => ({ values: [{ binding: "name", value: `Item ${index}` }] }));

async function fixture(retained: "none" | "shared" | "opaque" | "inactive" = "none") {
  return layoutFixture({ inline: true, alter(files) {
    const xml = new DocumentXmlEditor(files.get("word/document.xml")!);
    const paragraph = xml.root.children[0]!.children[0]!;
    const pending = [paragraph], omitted = new Map();
    while (pending.length) {
      const node = pending.pop()!;
      if (["cNvGraphicFramePr", "srcRect", "picLocks"].includes(node.localName)) omitted.set(node, "");
      else pending.push(...node.children);
    }
    const original = xml.sourceXml(paragraph, omitted).replace(' rot="12000" flipH="0" flipV="0"', "");
    const outside = retained === "shared" ? original : retained === "opaque"
      ? '<w:p xmlns:x="urn:opaque" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x"><x:picture x:reference="media" r:future="media"/></w:p>'
      : retained === "inactive" ? '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x="urn:unknown"><mc:Choice Requires="x"><w:p><x:picture r:embed="media"/></w:p></mc:Choice><mc:Fallback><w:p/></mc:Fallback></mc:AlternateContent>' : "";
    // An outside drawing shares the source edge, but keeps its own drawing ID.
    xml.replaceElement(paragraph, region(original.replace('id="1"', 'id="9"') + `<w:p>${field}</w:p>`) + outside);
    files.set("word/document.xml", xml.serialize());
    const rels = new DocumentXmlEditor(files.get("word/_rels/document.xml.rels")!);
    rels.insertChildren(rels.root, `<Relationship Id="unreferenced" Type="${layoutNamespaces.r}/image" Target="media/pixel.png"/>`);
    files.set("word/_rels/document.xml.rels", rels.serialize());
  } });
}

it.each(["none", "shared", "opaque", "inactive"] as const)("bounds saved image edges through fills/clear/refill while retaining %s references", async retained => {
  const original = await fixture(retained), baseline = await readArchive(original, layoutContext);
  const originalXml = new DocumentXmlEditor(baseline.members.find(member => member.name === "word/document.xml")!.bytes);
  const outside = originalXml.root.children[0]!.children.slice(1).map(node => originalXml.sourceXml(node));
  let input = original;
  const sizes = new Map<number, number>();
  for (const count of [1, 1, 3, 0, 3, 1]) {
    const chunks: Uint8Array[] = [];
    await applyDocumentTemplate(input, { data: records(count), output: "-" }, { ...layoutContext, stdout: { async write(bytes) { chunks.push(bytes); } } });
    input = Buffer.concat(chunks);
    const archive = await readArchive(input, layoutContext);
    const member = archive.members.find(member => member.name === "word/_rels/document.xml.rels")!;
    const edges = relationshipXmlRows(new DocumentXmlEditor(member.bytes).root);
    expect(edges).toHaveLength(Math.max(1, count) + 1 + (retained === "none" ? 0 : 1));
    expect(edges.find(edge => edge.rId === "unreferenced")).toMatchObject({ target_ref: "media/pixel.png" });
    expect(edges.some(edge => edge.rId === "media")).toBe(retained !== "none");
    if (sizes.has(count)) expect(member.bytes.length).toBe(sizes.get(count));
    sizes.set(count, member.bytes.length);
    for (const member of baseline.members.filter(member => !["word/document.xml", "word/_rels/document.xml.rels"].includes(member.name)))
      expect(archive.members.find(candidate => candidate.name === member.name)!.bytes).toEqual(member.bytes);
    const xml = new DocumentXmlEditor(archive.members.find(member => member.name === "word/document.xml")!.bytes);
    expect(xml.root.children[0]!.children.slice(1).map(node => xml.sourceXml(node))).toEqual(outside);
    const pending = [xml.root], refs: string[] = [], drawingIds: string[] = [];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.localName === "blip" && node.namespace === layoutNamespaces.a) refs.push(node.attributes.find(attr => attr.localName === "embed")!.value);
      if (node.localName === "docPr") drawingIds.push(node.attributes.find(attr => attr.localName === "id")!.value);
      pending.push(...node.children);
    }
    expect(new Set(refs).size).toBe(refs.length);
    expect(new Set(drawingIds).size).toBe(drawingIds.length);
    for (const id of refs) expect(edges.find(edge => edge.rId === id)).toMatchObject({ target_ref: "media/pixel.png" });
    const controls = (await inspectDocumentControls(input, {}, layoutContext)).items;
    expect(new Set(controls.map(item => item.id)).size).toBe(controls.length);
    const paragraphs = Array.from({ length: Math.max(1, count) }, (_, index) => ["", count ? `Item ${index}` : ""]).flat();
    if (retained !== "none") paragraphs.push("");
    expect((await extractDocumentText(input, layoutContext)).text).toBe(paragraphs.join("\n"));
  }
});

it("keeps image replacement atomic on cancellation, explicit budgets and a failed later batch edit", async () => {
  const input = await fixture(), original = new Uint8Array(input), writes: Uint8Array[] = [];
  const context = { ...layoutContext, stdout: { async write(bytes: Uint8Array) { writes.push(bytes); } } };
  const options = { data: records(2), output: "-" };
  const controller = new AbortController(); controller.abort();
  await expect(applyDocumentTemplate(input, options, { ...context, signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
  for (const name of ["work", "retainedBytes", "insertedNodes"] as const)
    await expect(applyDocumentTemplate(input, { ...options, limit: [{ name, value: 1 }] }, context)).rejects.toMatchObject({ code: "limit-exceeded" });
  const budget = new DocumentBudget({}, context.signal);
  await expect(executeDocumentBatch(input, { version: 1, operations: [
    { id: "images", operation: "template.apply", arguments: { data: records(2) } },
    { id: "missing", operation: "tables.set", arguments: { table: 999, cell: "A1", text: "Invalid" } }
  ] }, { output: "-" }, { ...context, budget })).rejects.toMatchObject({ operationIndex: 1, operationId: "missing" });
  expect(writes).toEqual([]);
  expect(input).toEqual(original);
});
