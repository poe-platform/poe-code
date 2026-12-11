import { expect, it } from "vitest";
import { DocumentBudget, DocumentXmlEditor, NumberingGraph, numberingAttribute } from "./pandoc-adapter.js";
import { editDocumentLists } from "./index.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";
import { readPackage } from "../tests/assertions.js";

function numbering(attributes: string, content = "", override = false, namespace = w) {
  const level = `<w:lvl w:ilvl="0" ${attributes}><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>${content}</w:lvl>`;
  return new TextEncoder().encode(`<w:numbering xmlns:w="${namespace}"><w:abstractNum w:abstractNumId="0">${override ? level.replace(attributes, "") : level}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/>${override ? `<w:lvlOverride w:ilvl="0">${level}</w:lvlOverride>` : ""}</w:num></w:numbering>`);
}

for (const namespace of [w, "http://purl.oclc.org/ooxml/wordprocessingml/main"]) for (const override of [false, true]) {
  it.each(["08090001", "00000000", "FFFFFFFF", "aBcD1234", " &#x9;08090001&#xA; "])(`projects template codes without changing numbering or bytes; namespace=${namespace}, override=${override}: %s`, code => {
    const source = numbering(`w:tplc="${code}" w:tentative="1"`, "", override, namespace);
    const budget = new DocumentBudget(), xml = new DocumentXmlEditor(source, {}, undefined, budget);
    const graph = new NumberingGraph(xml, undefined, budget), resolved = graph.resolve(1);
    expect(resolved.levels.size).toBe(1);
    const level = resolved.levels.get(0)!;
    expect(numberingAttribute(graph.child(level, "numFmt"))).toBe("bullet");
    expect(numberingAttribute(graph.child(level, "lvlText"))).toBe("•");
    expect(numberingAttribute(graph.child(level, "start"))).toBe("1");
    expect(numberingAttribute(level, "tplc")).toBeDefined();
    expect(xml.serialize()).toEqual(source);
  });
  it.each(["", "0809000", "080900010", "0008090001", "0809000G", "+8090001", "0x090001", "0809 001", "&#xA0;08090001"])(`rejects invalid template codes; namespace=${namespace}, override=${override}: %s`, code => {
    const budget = new DocumentBudget(), source = numbering(`w:tplc="${code}"`, "", override, namespace);
    const xml = new DocumentXmlEditor(source, {}, undefined, budget);
    expect(() => new NumberingGraph(xml, undefined, budget).resolve(1)).toThrow("template code");
    expect(xml.serialize()).toEqual(source);
  });
}

it.each([
  ['w:tplc="08090001" w:unknown="1"', ""],
  ['xmlns:x="urn:unknown" x:tplc="08090001"', ""],
  ['w:tplc="08090001"', '<w:unknown/>'],
])("keeps unknown active numbering rejected: %s %s", (attributes, content) => {
  const budget = new DocumentBudget(), xml = new DocumentXmlEditor(numbering(attributes, content), {}, undefined, budget);
  expect(() => new NumberingGraph(xml, undefined, budget).resolve(1)).toThrow();
});

it("retains numbering metadata when restarting through the public list editor", async () => {
  const definitions = numbering('w:tplc="aBcD1234" w:tentative="1"', "<!--keep metadata-->", true);
  const input = await textFixture('<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Apple</w:t></w:r></w:p>', {
    numbering: {kind: "numbering", xml: new TextDecoder().decode(definitions)}
  });
  const before = input.slice(), chunks: Uint8Array[] = [];
  await editDocumentLists(input, {operation: "lists.set", options: {paragraph: 1, restart: true, start: 3, output: "-"}}, {
    ...textContext, encoding: {order: "input", compression: "store"}, stdout: {async write(bytes) {chunks.push(bytes.slice());}}
  });
  const output = readPackage(new Uint8Array(Buffer.concat(chunks)));
  for (const [name, bytes] of readPackage(input)) {
    if (name !== "word/document.xml" && name !== "word/numbering.xml") expect(output.get(name), name).toEqual(bytes);
  }
  const budget = new DocumentBudget(), xml = new DocumentXmlEditor(output.get("word/numbering.xml")!, {}, undefined, budget);
  const graph = new NumberingGraph(xml, undefined, budget);
  const document = new DocumentXmlEditor(output.get("word/document.xml")!, {}, undefined, budget);
  graph.project(document.root);
  const paragraph = graph.child(graph.child(document.root, "body"), "p")!;
  const binding = graph.paragraph(paragraph)!;
  expect(binding.id).not.toBe(1);
  const resolved = graph.resolve(binding.id), level = resolved.levels.get(0)!;
  expect(numberingAttribute(level, "tplc")).toBe("aBcD1234");
  expect(numberingAttribute(level, "tentative")).toBe("1");
  expect(xml.sourceXml(level)).toContain("<!--keep metadata-->");
  expect(numberingAttribute(resolved.starts.get(0))).toBe("3");
  expect(input).toEqual(before);
  for (const cancelled of [false, true]) {
    const controller = new AbortController();
    if (cancelled) controller.abort();
    let writes = 0;
    await expect(editDocumentLists(input, {operation: "lists.set", options: {paragraph: 1, restart: true, output: "-"}}, {
      ...textContext, budget: new DocumentBudget({work: cancelled ? 1000000 : 1}, controller.signal),
      encoding: {order: "input", compression: "store"}, stdout: {async write() {writes++;}}
    })).rejects.toMatchObject({code: cancelled ? "cancelled" : "limit-exceeded"});
    expect(writes).toBe(0);
    expect(input).toEqual(before);
  }
});

it("keeps projection work limits and cancellation", () => {
  const source = numbering('w:tplc="08090001"');
  for (const cancelled of [false, true]) {
    const controller = new AbortController(), budget = new DocumentBudget({work: 100000}, controller.signal);
    const xml = new DocumentXmlEditor(source, {}, undefined, budget);
    const graph = new NumberingGraph(xml, undefined, budget);
    if (cancelled) controller.abort();
    else budget.charge("work", budget.limits.work - budget.usage.work);
    expect(() => graph.resolve(1)).toThrowError(expect.objectContaining({code: cancelled ? "cancelled" : "limit-exceeded"}));
    expect(source).toEqual(numbering('w:tplc="08090001"'));
  }
});
