import { readFileSync } from "node:fs";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { editDocumentRevisionDecisions, type RevisionDecisionRequest } from "./revision-decisions.js";
import { extractDocumentText } from "./text.js";
import { getDocumentXml } from "./xml-parts.js";
import { inspectDocumentRevisions } from "./revisions.js";
import { run, textContext, textFixture, w } from "../tests/fixtures/text.js";

const source = '<w:moveFromRangeStart w:id="1" w:name="move"/><w:moveFrom w:id="2"><w:r><w:rPr><w:b/></w:rPr><w:delText>Moved</w:delText></w:r></w:moveFrom><w:moveFromRangeEnd w:id="1"/>';
const destination = '<w:moveToRangeStart w:id="3" w:name="move"/><w:moveTo w:id="4"><w:r><w:rPr><w:i/></w:rPr><w:t>Moved</w:t></w:r></w:moveTo><w:moveToRangeEnd w:id="3"/>';
const inline = `<w:p><w:pPr><w:keepNext/></w:pPr>${source}${run("Middle")}${destination}</w:p>`;
const fixture = (kind: string) => new Uint8Array(readFileSync(new URL(`../tests/fixtures/tracked-moves/track_changes_${kind}.docx`, import.meta.url)));
async function decide(input: Uint8Array, action: "accept" | "reject", options: RevisionDecisionRequest["options"] = { all: true }) {
  const volume = Volume.fromJSON({ "/input": Buffer.from(input), "/out": "" });
  await editDocumentRevisionDecisions(input, { operation: `revisions.${action}`, options: { ...options, output: "-" } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  expect(input).toEqual(new Uint8Array(volume.readFileSync("/input") as Buffer));
  const bytes = new Uint8Array(volume.readFileSync("/out") as Buffer);
  return { bytes, text: (await extractDocumentText(bytes, textContext)).text,
    xml: new TextDecoder().decode(await getDocumentXml(bytes, textContext, { part: "/word/document.xml", raw: true }) as Uint8Array) };
}

it.each(["accept", "reject"] as const)("%s the complete Pandoc move and preserves its unrelated bookmark", async action => {
  const { bytes, text, xml } = await decide(fixture("move"), action);
  const moved = "Here is the text to be moved.";
  expect(text.split(moved)).toHaveLength(2);
  expect(text.indexOf(moved) < text.indexOf("Here is some more text.")).toBe(action === "accept");
  expect(xml).not.toContain("<w:move");
  expect(xml).toContain('<w:bookmarkStart w:id="2" w:name="_GoBack"/>');
  expect(xml).toContain('<w:bookmarkEnd w:id="2"/>');
  expect((await inspectDocumentRevisions(bytes, {}, textContext)).items).toEqual([]);
});

for (const strict of [false, true]) it.each(["accept", "reject"] as const)(`%s an inline pair with properties; strict=${strict}`, async action => {
  const { text, xml } = await decide(await textFixture(inline, {}, strict), action);
  expect(text).toBe(action === "accept" ? "MiddleMoved" : "MovedMiddle");
  expect(xml).toContain('<w:pPr><w:keepNext/></w:pPr>');
  expect(xml).toContain(action === "accept" ? '<w:rPr><w:i/></w:rPr>' : '<w:rPr><w:b/></w:rPr>');
  expect(xml).not.toContain("<w:move");
  expect(xml).not.toContain("delText");
});

for (const kind of ["insertion", "deletion"]) it.each(["accept", "reject"] as const)(`%s Pandoc ${kind} control`, async action => {
  const input = fixture(kind);
  const expected = (await extractDocumentText(input, textContext, { view: action === "accept" ? "final" : "original" })).text;
  const result = await decide(input, action);
  expect(result.text).toBe(expected);
  expect((await inspectDocumentRevisions(result.bytes, {}, textContext)).items).toEqual([]);
});

it.each([
  ["missing endpoint", inline.replace('<w:moveFromRangeEnd w:id="1"/>', ""), "Tracked range start has no matching end.", "invalid-package"],
  ["mismatched endpoint", inline.replace('<w:moveFromRangeEnd w:id="1"/>', '<w:moveFromRangeEnd w:id="8"/>'), "Tracked range end has no matching preceding start.", "invalid-package"],
  ["missing name", inline.replace('w:name="move"', ""), "name"],
  ["mismatched name", inline.replace('w:name="move"', 'w:name="other"'), "pair"],
  ["duplicate name", inline + `<w:p>${source.split('w:id="1"').join('w:id="11"').replace('w:id="2"', 'w:id="12"')}${destination.split('w:id="3"').join('w:id="13"').replace('w:id="4"', 'w:id="14"')}</w:p>`, "duplicate"],
  ["missing wrapper", inline.replace('<w:moveTo w:id="4"><w:r><w:rPr><w:i/></w:rPr><w:t>Moved</w:t></w:r></w:moveTo>', ""), "wrapper"],
  ["unmatched wrapper", `<w:p><w:moveTo w:id="4">${run("Moved")}</w:moveTo></w:p>`, "range"],
  ["overlap", inline.replace(run("Middle"), "").replace('<w:moveFromRangeEnd w:id="1"/>', "").replace('</w:p>', '<w:moveFromRangeEnd w:id="1"/></w:p>'), "overlap"],
  ["nested ranges", `<w:p><w:moveFromRangeStart w:id="8" w:name="outer"/>${source}<w:moveFromRangeEnd w:id="8"/>${destination}</w:p>`, "overlap"],
  ["different text", inline.replace('<w:t>Moved</w:t>', '<w:t>Other</w:t>'), "text"],
  ["ordinary text within a range", inline.replace('<w:moveFromRangeEnd', `${run("Untracked")}<w:moveFromRangeEnd`), "ordinary"],
  ["nested revision", inline.replace('<w:delText>Moved</w:delText>', '<w:ins w:id="9"><w:delText>Moved</w:delText></w:ins>'), "compound"],
  ["unsupported field", inline.replace('<w:delText>Moved</w:delText>', '<w:fldChar w:fldCharType="begin"/><w:instrText>QUOTE</w:instrText><w:fldChar w:fldCharType="separate"/><w:delText>Moved</w:delText><w:fldChar w:fldCharType="end"/>'), "lexical boundaries"],
  ["nonempty endpoint", inline.replace('<w:moveFromRangeEnd w:id="1"/>', '<w:moveFromRangeEnd w:id="1"><w:r/></w:moveFromRangeEnd>'), "endpoint"]
] as const)("refuses %s atomically", async (_name, body, diagnostic, code: string = "unsupported-edit") => {
  const input = await textFixture(`<w:p><w:ins w:id="99">${run("Independent")}</w:ins></w:p>${body}`);
  const original = input.slice();
  const volume = Volume.fromJSON({ "/out": "untouched" });
  await expect(editDocumentRevisionDecisions(input, { operation: "revisions.accept", options: { all: true, output: "-" } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } })).rejects.toMatchObject(code === "invalid-package"
      ? { code, diagnostics: expect.arrayContaining([expect.objectContaining({ message: diagnostic })]) }
      : { code, message: expect.stringContaining(diagnostic!) });
  expect(volume.readFileSync("/out", "utf8")).toBe("untouched");
  expect(input).toEqual(original);
});

it("refuses a single selected side with complete-pair guidance", async () => {
  const input = await textFixture(inline);
  for (let revision = 1; revision <= 6; revision++) {
    await expect(decide(input, "accept", { revision })).rejects.toMatchObject({ code: "unsupported-edit", message: expect.stringContaining("complete move pair") });
  }
});

it("refuses source and destination in different stories", async () => {
  const input = await textFixture(`<w:p>${source}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header1"/></w:sectPr>`,
    { header1: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p>${destination}</w:p></w:hdr>` } });
  await expect(decide(input, "accept", { all: true, scope: "all-stories" })).rejects.toMatchObject({ code: "unsupported-edit", message: expect.stringContaining("same story") });
});

it("decides a complete body pair while preserving unselected header review", async () => {
  const header = `<w:hdr xmlns:w="${w}"><w:p><w:ins w:id="9"><w:r><w:t>Pending</w:t></w:r></w:ins></w:p></w:hdr>`;
  const input = await textFixture(inline + '<w:sectPr><w:headerReference w:type="default" r:id="header1"/></w:sectPr>',
    { header1: { kind: "header", xml: header } });
  const result = await decide(input, "accept");
  expect(result.text).toBe("MiddleMoved");
  expect(new TextDecoder().decode(await getDocumentXml(result.bytes, textContext, { part: "/word/header1.xml", raw: true }) as Uint8Array)).toBe(header);
});

it("matches equivalent integer endpoint IDs without narrowing them", async () => {
  const body = inline.replace('<w:moveFromRangeStart w:id="1"', '<w:moveFromRangeStart w:id="+0009007199254740993"')
    .replace('<w:moveFromRangeEnd w:id="1"', '<w:moveFromRangeEnd w:id="9007199254740993"');
  expect((await decide(await textFixture(body), "reject")).text).toBe("MovedMiddle");
});

it("preserves inherited language and whitespace when lifting a moved run", async () => {
  const body = inline.replace('<w:moveTo w:id="4">', '<w:moveTo w:id="4" xml:lang="ar" xml:space="preserve">');
  const { xml } = await decide(await textFixture(body), "accept");
  expect(xml).toContain('xml:lang="ar" xml:space="preserve"');
});
