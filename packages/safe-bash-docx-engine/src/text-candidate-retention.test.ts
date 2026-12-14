import { expect, it } from "vitest";
import { Volume } from "memfs";
import { DocumentBudget, documentXmlCache } from "./budget.js";
import { DocumentXmlEditor } from "./xml-write.js";
import { parseDocumentXml } from "./package-xml.js";
import { readDocumentArchive } from "./admission.js";
import { replaceDocumentText } from "./text-replace.js";
import { extractDocumentText } from "./text.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";

for (const strict of [false, true]) it(`bounds split-run candidate roots and preserves formatting; strict=${strict}`, async () => {
  const count = 8;
  const body = '<w:p>' + '<w:r><w:rPr><w:b/></w:rPr><w:t>TO</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>KEN </w:t></w:r>'.repeat(count) + '</w:p>';
  const input = await textFixture(body, { header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p><w:r><w:t>Untouched</w:t></w:r></w:p></w:hdr>` } }, strict);
  const original = new Uint8Array(input);
  const budget = new DocumentBudget();
  const cache = budget[documentXmlCache];
  const before = await readDocumentArchive(input, { ...textContext, budget });
  const baseline = [...cache.entries!.values()].flat();
  const volume = Volume.fromJSON({ "/output": "" });
  await replaceDocumentText(input, { find: "TOKEN", with: "R😀", all: true, output: "-" }, {
    ...textContext, budget, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } }
  });
  const entries = [...cache.entries!.values()].flat();
  expect(entries.filter(entry => entry.document.root.localName === "document")).toHaveLength(2);
  for (const entry of baseline) expect(entries).toContain(entry);
  const output = volume.readFileSync("/output") as Uint8Array;
  const after = await readDocumentArchive(output, textContext);
  for (const member of before.members.filter(member => member.name !== "word/document.xml"))
    expect(after.members.find(item => item.name === member.name)?.bytes).toEqual(member.bytes);
  const text = await extractDocumentText(output, textContext, { scope: "body" });
  expect(text.text).toBe("R😀 ".repeat(count));
  expect(text.segments.map(segment => [segment.text, segment.formatting.bold, segment.formatting.italic]))
    .toEqual(Array.from({ length: count }, () => [["R😀", true, null], [" ", null, true]]).flat());
  expect(input).toEqual(original);
});

it("retains admitted baselines and the last valid candidate after a late dialect failure", () => {
  const budget = new DocumentBudget(), cache = budget[documentXmlCache];
  cache.entries = new Map(); cache.admitted = new WeakSet();
  const bytes = new TextEncoder().encode(`<w:p xmlns:w="${w}"><w:r><w:t>First</w:t><w:t>Second</w:t></w:r></w:p>`);
  cache.admitted.add(bytes);
  const baseline = parseDocumentXml(bytes, {}, budget);
  const editor = new DocumentXmlEditor(bytes, {}, undefined, budget);
  const [first, second] = editor.root.children[0]!.children;
  editor.replaceElement(first!, '<w:t>Changed</w:t>');
  const valid = editor.serialize();
  const candidate = parseDocumentXml(valid, {}, budget);
  const reserved = budget.usage.retainedBytes;
  expect(() => editor.replaceElement(second!, '<w:t xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main">Bad</w:t>')).toThrow();
  expect(editor.serialize()).toEqual(valid);
  expect([...cache.entries.values()].flat().map(entry => entry.document)).toEqual([baseline, candidate]);
  expect(parseDocumentXml(valid, {}, budget)).toBe(candidate);
  expect(budget.usage.retainedBytes).toBeGreaterThan(reserved);
  editor.replaceElement(second!, '<w:t>Final</w:t>');
  expect([...cache.entries.values()].flat().map(entry => entry.document)).not.toContain(candidate);
  expect(parseDocumentXml(bytes, {}, budget)).toBe(baseline);
});

it("keeps byte-identical candidates and never releases an existing admitted tree", () => {
  const budget = new DocumentBudget(), cache = budget[documentXmlCache];
  cache.entries = new Map(); cache.admitted = new WeakSet();
  const source = `<w:p xmlns:w="${w}"><w:r><w:t>First</w:t><w:t>Second</w:t><w:t>Third</w:t></w:r></w:p>`;
  const bytes = new TextEncoder().encode(source);
  const existing = new TextEncoder().encode(source.replace("First", "Changed"));
  cache.admitted.add(bytes); cache.admitted.add(existing);
  const baseline = parseDocumentXml(bytes, {}, budget), shared = parseDocumentXml(existing, {}, budget);
  const editor = new DocumentXmlEditor(bytes, {}, undefined, budget);
  const [first, second, third] = editor.root.children[0]!.children;
  editor.replaceElement(first!, '<w:t>Changed</w:t>');
  editor.replaceElement(second!, '<w:t>Changed too</w:t>');
  const current = parseDocumentXml(editor.serialize(), {}, budget);
  editor.replaceElement(third!, '<w:t>Third</w:t>');
  expect(parseDocumentXml(editor.serialize(), {}, budget)).toBe(current);
  expect([...cache.entries.values()].flat().map(entry => entry.document)).toEqual([baseline, shared, current]);
});
