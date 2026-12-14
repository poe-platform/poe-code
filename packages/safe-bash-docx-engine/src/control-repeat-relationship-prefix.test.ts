import { expect, it } from "vitest";
import { layoutContext, layoutFixture, layoutNamespaces } from "../tests/fixtures/image-layout.js";
import { readArchive } from "./archive.js";
import { editDocumentControlRepeats } from "./control-repeat.js";
import { inspectDocumentControls } from "./controls.js";
import { relationshipXmlRows } from "./relationship-xml.js";
import { applyDocumentTemplate } from "./template.js";
import { extractDocumentText } from "./text.js";
import { DocumentXmlEditor } from "./xml-write.js";

async function fixture(prefix: string) {
  return layoutFixture({ inline: true, alter(files) {
    const xml = new DocumentXmlEditor(files.get("word/document.xml")!);
    const paragraph = xml.root.children[0]!.children[0]!;
    const pending = [paragraph], omitted = new Map();
    while (pending.length) {
      const node = pending.pop()!;
      if (["cNvGraphicFramePr", "srcRect", "picLocks"].includes(node.localName)) omitted.set(node, "");
      else pending.push(...node.children);
    }
    const drawing = xml.sourceXml(paragraph, omitted).replace(' rot="12000" flipH="0" flipV="0"', "");
    const link = '<w:hyperlink r:id="link" w:tooltip="Visit harbor"><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>Harbor</w:t></w:r></w:hyperlink>';
    const field = '<w:sdt><w:sdtPr><w:id w:val="12"/><w:tag w:val="name"/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Old</w:t></w:r></w:sdtContent></w:sdt>';
    xml.replaceElement(paragraph, `<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:sdtPr><w:id w:val="10"/><w:tag w:val="items"/><v:repeatingSection/></w:sdtPr><w:sdtContent><w:sdt><w:sdtPr><w:id w:val="11"/><v:repeatingSectionItem/></w:sdtPr><w:sdtContent>${drawing.replace('id="1"', 'id="9"')}<w:p>${link}${field}</w:p></w:sdtContent></w:sdt></w:sdtContent></w:sdt>${drawing}`);
    files.set("word/document.xml", xml.serialize());
    const q = prefix ? prefix + ":" : "";
    files.set("word/_rels/document.xml.rels", new TextEncoder().encode(
      `<${q}Relationships xmlns${prefix ? ":" + prefix : ""}="http://schemas.openxmlformats.org/package/2006/relationships" xmlns:retained="urn:retained"><${q}Relationship Id="media" Type="${layoutNamespaces.r}/image" Target="media/pixel.png"/><${q}Relationship Id="orphan" Type="${layoutNamespaces.r}/image" Target="media/pixel.png"/><${q}Relationship Id="link" Type="${layoutNamespaces.r}/hyperlink" Target="https://example.test/harbor?a=1&amp;b=2" TargetMode="External"/></${q}Relationships>`));
  } });
}

const data = ["One", "Two"].map(value => ({ values: [{ binding: "name", value }] }));
for (const operation of [editDocumentControlRepeats, applyDocumentTemplate]) {
  it.each(["", "pkg", "ns0"])(`${operation.name} preserves hyperlink and PNG graphs with relationship prefix '%s'`, async prefix => {
    const input = await fixture(prefix), baseline = await readArchive(input, layoutContext), chunks: Uint8Array[] = [];
    await operation(input, { ...(operation === editDocumentControlRepeats ? { control: 1 } : {}), data, output: "-" }, { ...layoutContext, stdout: { async write(bytes) { chunks.push(bytes); } } });
    const bytes = Buffer.concat(chunks), saved = await readArchive(bytes, layoutContext);
    expect(new Set(saved.members.map(member => member.name)).size).toBe(saved.members.length);
    for (const member of baseline.members.filter(member => !["word/document.xml", "word/_rels/document.xml.rels"].includes(member.name)))
      expect(saved.members.find(candidate => candidate.name === member.name)!.bytes).toEqual(member.bytes);
    const sourceRels = new DocumentXmlEditor(baseline.members.find(member => member.name === "word/_rels/document.xml.rels")!.bytes);
    const rels = new DocumentXmlEditor(saved.members.find(member => member.name === "word/_rels/document.xml.rels")!.bytes);
    expect(rels.root.name).toBe(sourceRels.root.name);
    expect(rels.root.namespaces).toEqual(sourceRels.root.namespaces);
    const edges = relationshipXmlRows(rels.root);
    expect(edges).toHaveLength(7);
    for (const original of sourceRels.root.children)
      expect(rels.sourceXml(edges.find(edge => edge.rId === original.attributes.find(attr => attr.localName === "Id")!.value)!.element)).toBe(sourceRels.sourceXml(original));
    for (const edge of edges.filter(edge => !["media", "orphan", "link"].includes(edge.rId))) {
      const standalone = new DocumentXmlEditor(new TextEncoder().encode(rels.sourceXml(edge.element)));
      expect(standalone.root.namespace).toBe(sourceRels.root.namespace);
    }
    const xml = new DocumentXmlEditor(saved.members.find(member => member.name === "word/document.xml")!.bytes);
    const pending = [xml.root], links = [], images = [], drawingIds = [];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.localName === "hyperlink") links.push(node);
      if (node.localName === "blip") images.push(node.attributes.find(attr => attr.localName === "embed")!.value);
      if (node.localName === "docPr") drawingIds.push(node.attributes.find(attr => attr.localName === "id")!.value);
      pending.push(...node.children);
    }
    expect(links).toHaveLength(2);
    expect(new Set(links.map(link => link.attributes.find(attr => attr.localName === "id")!.value)).size).toBe(2);
    for (const link of links) {
      expect(link.attributes.find(attr => attr.localName === "tooltip")!.value).toBe("Visit harbor");
      expect(link.children[0]!.children[0]!.children.map(node => node.localName)).toEqual(["b", "i"]);
      expect(edges.find(edge => edge.rId === link.attributes.find(attr => attr.localName === "id")!.value)).toMatchObject({ target_ref: "https://example.test/harbor?a=1&b=2", is_external: true });
    }
    expect(new Set(images).size).toBe(3);
    expect(new Set(drawingIds).size).toBe(3);
    for (const id of images) expect(edges.find(edge => edge.rId === id)).toMatchObject({ target_ref: "media/pixel.png", is_external: false });
    const controls = (await inspectDocumentControls(bytes, {}, layoutContext)).items;
    expect(new Set(controls.map(item => item.id)).size).toBe(controls.length);
    expect((await extractDocumentText(bytes, layoutContext)).text).toBe("\nHarborOne\n\nHarborTwo\n");
  });

  it(`${operation.name} refuses a prefixed repeat atomically when the insertion budget is exceeded`, async () => {
    const input = await fixture("pkg"), original = input.slice(), chunks: Uint8Array[] = [];
    await expect(operation(input, { ...(operation === editDocumentControlRepeats ? { control: 1 } : {}), data, output: "-", limit: [{ name: "insertedNodes", value: 1 }] }, {
      ...layoutContext, stdout: { async write(bytes) { chunks.push(bytes); } }
    })).rejects.toMatchObject({ code: "limit-exceeded" });
    expect(chunks).toEqual([]);
    expect(input).toEqual(original);
  });
}
