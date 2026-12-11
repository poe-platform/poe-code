import { expect, it } from "vitest";
import { Volume } from "memfs";
import { DocumentBudget, editDocumentProperties, inspectDocumentProperties, readArchive, validateDocument, validateDocumentArchive } from "./index.js";
import { readPackage } from "../tests/assertions.js";
import { paragraph, textContext, textFixture, w } from "../tests/fixtures/text.js";

const numbering = '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="2"><w:pStyle w:val="QA_List"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
const numPr = (level: string, id = "") => `<w:numPr><w:ilvl w:val="${level}"/>${id ? `<w:numId w:val="${id}"/>` : ""}</w:numPr>`;
async function fixture(level = "10", id = "", strict = false, type = 'w:type="paragraph"', body = paragraph("Keep source"), definitions = numbering) {
  return textFixture(body, {
    styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}"><w:style w:styleId="Normal" w:type="paragraph"/><w:style w:styleId="QA_List" ${type}><w:basedOn w:val="Normal"/><w:pPr><!--retain-->${numPr(level, id)}</w:pPr></w:style></w:styles>` },
    ...(id ? { numbering: { kind: "numbering", xml: `<w:numbering xmlns:w="${w}">${definitions}</w:numbering>` } } : {})
  }, strict);
}

for (const strict of [false, true]) for (const id of ["", "1"]) for (const level of ["10", "0", " +0010 "])
  it(`ignores paragraph-style level metadata without changing stored XML: strict=${strict}, id=${id}, level=${level}`, async () => {
    const input = await fixture(level, id, strict, 'w:type="paragraph"', '<w:p><w:pPr><w:pStyle w:val="QA_List"/></w:pPr><w:r><w:t>Keep source</w:t></w:r></w:p>');
    const original = input.slice();
    expect(await validateDocument(input, textContext)).toMatchObject({ valid: true, profile: "core-v1" });
    const memory = Volume.fromJSON({ "/output": "" });
    await editDocumentProperties(input, { operation: "properties.set", name: "title", value: "Updated", output: "-" }, {
      ...textContext, encoding: { order: "input", compression: "store" },
      stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } }
    });
    const output = new Uint8Array(memory.readFileSync("/output") as Buffer);
    const before = readPackage(input), after = readPackage(output);
    for (const [name, bytes] of before) if (name.startsWith("word/")) expect(after.get(name), name).toEqual(bytes);
    expect((await inspectDocumentProperties(output, { name: "title" }, textContext)).items[0]!.properties[0]!.value).toBe("Updated");
    expect(await validateDocument(output, textContext)).toMatchObject({ valid: true });
    expect(input).toEqual(original);
  });

it("uses the default paragraph style type", async () => {
  expect(await validateDocument(await fixture("10", "", false, ""), textContext)).toMatchObject({ valid: true });
});

it.each(["", "1e1", "0xA", "10.0", "+", "&#xA0;10"])("rejects malformed ignored level lexicals: %s", async level => {
  expect(await validateDocument(await fixture(level), textContext)).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "numbering-level" })]) });
});

it.each([
  ["operative paragraph level", "numbering-level", () => fixture("10", "1", false, 'w:type="paragraph"', `<w:p><w:pPr>${numPr("10", "1")}</w:pPr></w:p>`)],
  ["paragraph level without instance", "numbering-level", () => fixture("10", "", false, 'w:type="paragraph"', `<w:p><w:pPr>${numPr("10")}</w:pPr></w:p>`)],
  ["unmatched paragraph level", "numbering-level", () => fixture("10", "1", false, 'w:type="paragraph"', `<w:p><w:pPr>${numPr("0", "1")}</w:pPr></w:p>`)],
  ["numbering style", "numbering-level", () => fixture("10", "", false, 'w:type="numbering"')],
  ["foreign style type attribute", "numbering-level", () => fixture("10", "", false, 'xmlns:x="urn:opaque" x:type="paragraph" w:type="numbering"')],
  ["undefined instance", "numbering-reference", () => fixture("10", "9")],
  ["malformed instance", "numbering-reference", () => fixture("10", "1e0")],
  ["undefined abstract", "numbering-reference", () => fixture("10", "1", false, 'w:type="paragraph"', paragraph("Keep"), numbering.replace('w:val="0"', 'w:val="9"'))],
  ["duplicate abstract", "abstractNum-id", () => fixture("10", "1", false, 'w:type="paragraph"', paragraph("Keep"), numbering + '<w:abstractNum w:abstractNumId="0"/>')],
  ["duplicate instance", "num-id", () => fixture("10", "1", false, 'w:type="paragraph"', paragraph("Keep"), numbering + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>')],
  ["duplicate level", "numbering-level", () => fixture("10", "1", false, 'w:type="paragraph"', paragraph("Keep"), numbering.replace('</w:abstractNum>', '<w:lvl w:ilvl="2"/></w:abstractNum>'))]
] as const)("preserves rejection of %s", async (_name, code, makeInput) => {
  const input = await makeInput();
  expect(await validateDocument(input, textContext)).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code })]) });
  const memory = Volume.fromJSON({ "/output": "Keep destination" });
  await expect(editDocumentProperties(input, { operation: "properties.set", name: "title", value: "Denied", output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } }
  })).rejects.toMatchObject({ code: "invalid-package" });
  expect(memory.readFileSync("/output", "utf8")).toBe("Keep destination");
});

it("retains validation work limits and cancellation for ignored style metadata", async () => {
  const input = await fixture();
  const archive = await readArchive(input, textContext);
  expect(() => validateDocumentArchive(archive, {}, new DocumentBudget({ work: 1 }))).toThrowError(expect.objectContaining({ code: "limit-exceeded" }));
  const controller = new AbortController(); controller.abort();
  await expect(validateDocument(input, { ...textContext, signal: controller.signal })).rejects.toThrow();
  let writes = 0;
  await expect(editDocumentProperties(input, { operation: "properties.set", name: "title", value: "Denied", output: "-" }, {
    ...textContext, signal: controller.signal, encoding: { order: "input", compression: "store" },
    stdout: { async write() { writes++; } }
  })).rejects.toThrow();
  expect(writes).toBe(0);
});

it.each([
  ["foreign style", '<x:style w:type="paragraph"><w:pPr>' + numPr("10") + '</w:pPr></x:style>', false],
  ["foreign paragraph properties", '<w:style w:styleId="QA_List"><x:pPr>' + numPr("10") + '</x:pPr></w:style>', false],
  ["nested paragraph", '<w:style w:styleId="QA_List"><w:p><w:pPr>' + numPr("10") + '</w:pPr></w:p></w:style>', false],
  ["foreign level", '<w:style w:styleId="QA_List"><w:pPr><w:numPr><x:ilvl w:val="invalid"/></w:numPr></w:pPr></w:style>', true],
  ["active MCE style", '<mc:AlternateContent><mc:Choice Requires="w"><w:style w:styleId="QA_List"><w:pPr>' + numPr("10") + '</w:pPr></w:style></mc:Choice><mc:Fallback><w:style w:styleId="Unused"><w:pPr>' + numPr("invalid") + '</w:pPr></w:style></mc:Fallback></mc:AlternateContent>', true]
] as const)("respects namespace and context boundaries: %s", async (_name, styles, valid) => {
  const input = await textFixture(paragraph("Keep"), { styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}" xmlns:x="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">${styles}</w:styles>` } });
  expect(await validateDocument(input, textContext)).toMatchObject({ valid });
});

it("does not treat a paragraph-style lookalike in the document as style metadata", async () => {
  const input = await textFixture(`<w:style w:styleId="QA_List" w:type="paragraph"><w:pPr>${numPr("10")}</w:pPr></w:style><w:p/>`);
  expect(await validateDocument(input, textContext)).toMatchObject({ valid: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "numbering-level" })]) });
});
