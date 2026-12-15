import { expect, it } from "vitest";
import { Volume } from "memfs";
import { paragraph, textContext, textFixture, w } from "../tests/fixtures/text.js";
import { readArchive } from "./archive.js";
import { writeArchive } from "./archive-write.js";
import { executeDocumentBatch } from "./batch.js";
import { editDocumentControlRepeats } from "./control-repeat.js";
import { inspectDocumentControls } from "./controls.js";
import type { XmlElement } from "./package-xml.js";
import { applyDocumentTemplate } from "./template.js";
import { extractDocumentText } from "./text.js";
import { DocumentXmlEditor } from "./xml-write.js";

const records = (states: readonly boolean[]) => states.map(value => ({ values: [{ binding: "check", value }] }));
const encoding = { order: "input", compression: "store" } as const;
const routes = ["controls.repeat", "template.apply"] as const;
const nodes = (root: XmlElement): XmlElement[] => [root, ...root.children.flatMap(nodes)];
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;

function seed(uncheckedFont = "Arial") {
  return textFixture(paragraph("Outside") + `<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:sdtPr><w:id w:val="1"/><w:tag w:val="checks"/><v:repeatingSection/></w:sdtPr><w:sdtContent><w:sdt><w:sdtPr><w:id w:val="2"/><v:repeatingSectionItem/></w:sdtPr><w:sdtContent><w:p><w:sdt><w:sdtPr><w:id w:val="3"/><w:tag w:val="check"/><w:alias w:val="Approval"/><c:checkbox xmlns:c="http://schemas.microsoft.com/office/word/2010/wordml"><c:checked c:val="0"/><c:checkedState c:val="2612" c:font="Wingdings"/><c:uncheckedState c:val="2610" c:font="${uncheckedFont}"/></c:checkbox></w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/><w:color w:val="123456"/><w:rFonts w:ascii="Original" w:hint="eastAsia"/></w:rPr><w:t>☐</w:t></w:r></w:sdtContent></w:sdt></w:p></w:sdtContent></w:sdt></w:sdtContent></w:sdt><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`);
}

async function fill(input: Uint8Array, states: readonly boolean[], route: typeof routes[number]) {
  const chunks: Uint8Array[] = [];
  const context = { ...textContext, encoding, stdout: { async write(bytes: Uint8Array) { chunks.push(bytes); } } };
  if (route === "controls.repeat") await editDocumentControlRepeats(input, { control: 1, data: records(states), output: "-" }, context);
  else await applyDocumentTemplate(input, { data: records(states), output: "-" }, context);
  return new Uint8Array(Buffer.concat(chunks));
}

for (const route of routes) for (const uncheckedFont of ["Wingdings", "Arial"]) for (const initial of [[true, false], [true, true], [false, false]]) {
  it(`${route} reuses ${uncheckedFont} unchecked fonts from ${initial.join(",")} through fill, clear and refill`, async () => {
    const input = await seed(uncheckedFont), original = await readArchive(input, textContext);
    let saved = input;
    for (const states of [initial, [false, true], [], [true, false]]) {
      saved = await fill(saved, states, route);
      const expected = states.length ? states : [false];
      const archive = await readArchive(saved, textContext);
      const xml = new DocumentXmlEditor(archive.members.find(member => member.name === "word/document.xml")!.bytes);
      const all = nodes(xml.root), boxes = all.filter(node => node.localName === "checkbox");
      expect(boxes.map(box => attr(box.children.find(node => node.localName === "checked")!, "val"))).toEqual(expected.map(value => value ? "1" : "0"));
      expect(all.filter(node => node.localName === "rFonts").map(node => ["ascii", "hAnsi", "eastAsia", "cs"].map(slot => attr(node, slot)))).toEqual(expected.map(value => Array(4).fill(value ? "Wingdings" : uncheckedFont)));
      expect(all.filter(node => node.localName === "rFonts").every(node => attr(node, "hint") === "eastAsia")).toBe(true);
      expect(all.filter(node => node.localName === "b")).toHaveLength(expected.length);
      expect(all.filter(node => node.localName === "color").map(node => attr(node, "val"))).toEqual(expected.map(() => "123456"));
      for (const box of boxes) {
        expect(box.children.filter(node => node.localName.endsWith("State")).map(node => [node.localName, attr(node, "val"), attr(node, "font")])).toEqual([["checkedState", "2612", "Wingdings"], ["uncheckedState", "2610", uncheckedFont]]);
      }
      const controls = (await inspectDocumentControls(saved, {}, textContext)).items;
      expect(new Set(controls.map(item => item.id)).size).toBe(controls.length);
      expect(controls.filter(item => item.tag === "check").map(item => [item.value, item.alias])).toEqual(expected.map(value => [value, "Approval"]));
      expect((await extractDocumentText(saved, textContext)).text).toBe("Outside\n" + expected.map(value => value ? "☒" : "☐").join("\n"));
      expect(xml.sourceXml(all.find(node => node.localName === "sectPr")!)).toBe('<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>');
      expect(archive.members.map(member => member.name)).toEqual(original.members.map(member => member.name));
      for (const member of original.members.filter(member => member.name !== "word/document.xml")) expect(archive.members.find(item => item.name === member.name)!.bytes).toEqual(member.bytes);
    }
  });
}

async function alter(input: Uint8Array, change: (xml: DocumentXmlEditor, all: XmlElement[]) => void) {
  const archive = await readArchive(input, textContext), member = archive.members.find(member => member.name === "word/document.xml")!;
  const xml = new DocumentXmlEditor(member.bytes); change(xml, nodes(xml.root));
  const chunks: Uint8Array[] = [];
  await writeArchive({ ...archive, members: archive.members.map(item => item === member ? { ...item, bytes: xml.serialize() } : item) }, { async write(bytes) { chunks.push(bytes); } }, encoding, textContext);
  return new Uint8Array(Buffer.concat(chunks));
}

it("keeps genuine style, font and declaration conflicts atomic after an independently valid batch edit", async () => {
  const input = await fill(await seed(), [true, false], "controls.repeat");
  const changes: ((xml: DocumentXmlEditor, all: XmlElement[]) => void)[] = [
    (xml, all) => xml.insertChildren(all.filter(node => node.localName === "rPr")[1]!, `<w:i xmlns:w="${w}"/>`),
    (xml, all) => xml.setAttribute(all.filter(node => node.localName === "color")[1]!, { namespace: w, localName: "val" }, "654321"),
    (xml, all) => xml.setAttribute(all.filter(node => node.localName === "rFonts")[1]!, { namespace: w, localName: "cs" }, "Unexpected"),
    (xml, all) => { for (const slot of ["ascii", "hAnsi", "eastAsia", "cs"]) xml.setAttribute(all.filter(node => node.localName === "rFonts")[1]!, { namespace: w, localName: slot }, "Wingdings"); },
    (xml, all) => xml.setAttribute(all.filter(node => node.localName === "rFonts")[1]!, { namespace: w, localName: "hint" }, "default"),
    (xml, all) => xml.replaceElement(all.filter(node => node.localName === "rFonts")[1]!, `<w:rFonts xmlns:w="${w}" w:hint="eastAsia" w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial" w:asciiTheme="minorHAnsi"/>`),
    (xml, all) => xml.replaceElement(all.filter(node => node.localName === "rFonts")[1]!, `<w:rFonts xmlns:w="${w}" w:hint="eastAsia" w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>`),
    (xml, all) => xml.insertChildren(all.filter(node => node.localName === "p")[2]!, `<w:r xmlns:w="${w}"><w:t>Different layout</w:t></w:r>`),
    (xml, all) => { const state = all.filter(node => node.localName === "checkedState")[1]!; xml.setAttribute(state, { namespace: state.namespace, localName: "font" }, "Symbol"); },
    (xml, all) => { const state = all.filter(node => node.localName === "uncheckedState")[1]!; xml.setAttribute(state, { namespace: state.namespace, localName: "val" }, "2611"); },
  ];
  for (const change of changes) for (const route of routes) {
    const source = await alter(input, change), before = source.slice();
    const fs = Volume.fromJSON({ "/out": "KEEP" });
    const context = { ...textContext, encoding, stdout: { async write(bytes: Uint8Array) { fs.appendFileSync("/out", bytes); } } };
    const first = { operation: "text.replace", arguments: { find: "Outside", with: "Changed", all: true } };
    const positive: Uint8Array[] = [];
    await executeDocumentBatch(source, { version: 1, operations: [first] }, { output: "-" }, { ...context, stdout: { async write(bytes: Uint8Array) { positive.push(bytes); } } });
    expect((await extractDocumentText(new Uint8Array(Buffer.concat(positive)), textContext)).text).toContain("Changed");
    for (const states of [[false, true], []]) {
      await expect(executeDocumentBatch(source, { version: 1, operations: [first, { operation: route, arguments: { ...(route === "controls.repeat" ? { control: 1 } : {}), data: records(states) } }] }, { output: "-" }, context)).rejects.toThrow("conflicting declaration schemas or layouts");
    }
    expect(source).toEqual(before); expect(fs.readFileSync("/out", "utf8")).toBe("KEEP");
  }
});

it("preserves cancellation and caller limits for mixed checkbox reuse and recovers afterwards", async () => {
  const input = await fill(await seed(), [true, false], "template.apply"), before = input.slice();
  const fs = Volume.fromJSON({ "/out": "KEEP" });
  const context = { ...textContext, encoding, stdout: { async write(bytes: Uint8Array) { fs.appendFileSync("/out", bytes); } } };
  const controller = new AbortController(); controller.abort();
  for (const route of routes) {
    const operation = { operation: route, arguments: { ...(route === "controls.repeat" ? { control: 1 } : {}), data: records([false, true]) } };
    await expect(executeDocumentBatch(input, { version: 1, operations: [operation] }, { output: "-" }, { ...context, signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
    await expect(executeDocumentBatch(input, { version: 1, operations: [operation] }, { output: "-", limit: [{ name: "matches", value: 1 }] }, context)).rejects.toMatchObject({ code: "limit-exceeded" });
    if (route === "template.apply") await expect(executeDocumentBatch(input, { version: 1, operations: [operation] }, { output: "-", limit: [{ name: "templateRepeatItems", value: 1 }] }, context)).rejects.toMatchObject({ code: "limit-exceeded" });
    expect((await extractDocumentText(await fill(input, [false, true], route), textContext)).text).toBe("Outside\n☐\n☒");
  }
  expect(input).toEqual(before); expect(fs.readFileSync("/out", "utf8")).toBe("KEEP");
});
