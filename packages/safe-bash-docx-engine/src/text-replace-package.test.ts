import { expect, it } from "vitest";
import { Volume } from "memfs";
import * as docx from "./index.js";
import { readPackage } from "../tests/assertions.js";
import { paragraph, run, textContext, textFixture, w } from "../tests/fixtures/text.js";

it.each([false, true])("replaces exact package text including split deleted runs, preserving markup (%s)", async strict => {
  const body = `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Mira </w:t></w:r>${run("Vale")}</w:p>`
    + `<w:p><w:del w:id="9" w:author="Mira Vale" w:date="2026-12-01T12:00:00Z"><w:r><w:delText>Mira </w:delText></w:r><w:r><w:rPr><w:i/></w:rPr><w:delText>Vale requested a version.</w:delText></w:r></w:del></w:p>`
    + paragraph("Mira Valley");
  const input = await textFixture(body, {
    header: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${paragraph("For Mira Vale")}</w:hdr>` },
    footer: { kind: "footer", xml: `<w:ftr xmlns:w="${w}">${paragraph("Mira Vale")}</w:ftr>` },
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="0" w:author="Mira Vale">${paragraph("Mira Vale approved")}</w:comment></w:comments>` }
  }, strict);
  const volume = Volume.fromJSON({ "/output": "" });
  const data = await docx.replaceDocumentText(input, { find: "Mira Vale", with: "Reviewer 7", scope: "package", all: true, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } }
  });
  const before = readPackage(input), after = readPackage(new Uint8Array(volume.readFileSync("/output") as Buffer));
  const xml = new TextDecoder().decode(after.get("word/document.xml"));
  expect(xml).toContain('<w:t>Reviewer 7</w:t>');
  expect(xml).toContain('<w:t></w:t>');
  expect(xml).toContain('<w:delText>Reviewer 7</w:delText>');
  expect(xml).toContain('<w:delText xml:space="preserve"> requested a version.</w:delText>');
  expect(xml).toContain('w:author="Reviewer 7"');
  expect(xml).toContain('w:id="9"');
  expect(xml).toContain('<w:rPr><w:i/></w:rPr>');
  expect(xml).toContain('Mira Valley');
  expect(data.changes).toHaveLength(7);
  for (const [name, bytes] of before) {
    if (["word/document.xml", "word/header.xml", "word/footer.xml", "word/comments.xml"].includes(name)) continue;
    expect(after.get(name)).toEqual(bytes);
  }
});

async function replace(input: Uint8Array, options: Partial<docx.TextReplaceOptions> = {}) {
  const chunks: Uint8Array[] = [];
  const data = await docx.replaceDocumentText(input, { find: "Mira Vale", with: "Reviewer 7", scope: "package", all: true, output: "-", ...options }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
  });
  return { data, parts: readPackage(new Uint8Array(Buffer.concat(chunks))) };
}

it("replaces decoded properties, descriptions and custom XML, retaining unrelated bytes", async () => {
  const input = await textFixture(paragraph("Mira Valley"));
  const parts = readPackage(input);
  const encode = (value: string) => new TextEncoder().encode(value);
  const types = new docx.DocumentXmlEditor(parts.get("[Content_Types].xml")!);
  types.insertChildren(types.root, '<Default Extension="data" ContentType="application/xml"/><Default Extension="bin" ContentType="application/octet-stream"/>');
  parts.set("[Content_Types].xml", types.serialize());
  parts.set("customXml/people.data", encode('<people owner="Mira &#86;ale" descr="For Mira Vale"><person>Mira <![CDATA[Vale]]></person><other>Mira Valley</other><!--retained comment--></people>'));
  parts.set("docProps/properties.data", encode('<properties><creator>Mira Vale</creator><description>Mira Vale review</description></properties>'));
  parts.set("media/retained.bin", encode("Mira Vale binary payload"));
  const chunks: Uint8Array[] = [];
  await docx.writeArchive({ comment: new Uint8Array(), members: [...parts].map(([name, bytes]) => ({ name, bytes, directory: false, modified: new Date("2025-01-01T00:00:00Z") })) },
    { async write(bytes) { chunks.push(bytes.slice()); } }, { order: "input", compression: "store" }, textContext);
  const result = await replace(Buffer.concat(chunks));
  expect(result.data.changes).toHaveLength(5);
  expect(new TextDecoder().decode(result.parts.get("customXml/people.data"))).toBe('<people owner="Reviewer 7" descr="For Reviewer 7"><person>Reviewer 7<![CDATA[]]></person><other>Mira Valley</other><!--retained comment--></people>');
  expect(new TextDecoder().decode(result.parts.get("docProps/properties.data"))).toBe('<properties><creator>Reviewer 7</creator><description>Reviewer 7 review</description></properties>');
  for (const [name, bytes] of parts) if (!["customXml/people.data", "docProps/properties.data"].includes(name)) expect(result.parts.get(name)).toEqual(bytes);
});

it("keeps matches inside their paragraph, revision, field and container boundaries", async () => {
  const body = paragraph("Mira ") + paragraph("Vale")
    + `<w:p>${run("Mira ")}<w:del w:id="1" w:author="Reviewer"><w:r><w:delText>Vale</w:delText></w:r></w:del></w:p>`
    + `<w:p>${run("Mira ")}<w:hyperlink w:anchor="local">${run("Vale")}</w:hyperlink></w:p>`
    + `<w:p>${run("Mira ")}<w:r><w:tab/></w:r>${run("Vale")}</w:p>`;
  const input = await textFixture(body);
  await expect(replace(input)).rejects.toMatchObject({ code: "missing-selection" });
  expect((await replace(input, { allowEmpty: true })).data.changed).toBe(false);
});

it("applies cardinality to original matches and leaves identical substitutions untouched", async () => {
  const input = await textFixture(paragraph("Mira Vale Mira Vale"));
  const second = await replace(input, { all: undefined, occurrence: 2 });
  expect(new TextDecoder().decode(second.parts.get("word/document.xml"))).toContain("Mira Vale Reviewer 7");
  expect(second.data.changes).toHaveLength(1);
  const first = await replace(input, { all: undefined, first: true, with: "Mira Vale Mira Vale" });
  expect(new TextDecoder().decode(first.parts.get("word/document.xml"))).toContain("Mira Vale Mira Vale Mira Vale");
  const same = await replace(input, { with: "Mira Vale" });
  expect(same.data.changed).toBe(false);
  expect(same.parts).toEqual(readPackage(input));
});

it("fails without publishing for locked content, incompatible options and exhausted budgets", async () => {
  const locked = await textFixture(`<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${paragraph("Mira Vale")}</w:sdtContent></w:sdt>`);
  for (const options of [{}, { paragraph: 1 }, { view: "all" as const }, { bold: true }, { limit: [{ name: "matches" as const, value: 0 }] }, { limit: [{ name: "serializedOutput" as const, value: 1 }] }]) {
    let writes = 0;
    await expect(docx.replaceDocumentText(locked, { scope: "package", all: true, find: "Mira Vale", with: "Reviewer 7", output: "-", ...options }, {
      ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write() { writes++; } }
    })).rejects.toBeDefined();
    expect(writes).toBe(0);
  }
});

it("supports consecutive package replacements in an ordered batch", async () => {
  const input = await textFixture(`<w:p><w:del w:id="9" w:author="Mira Vale"><w:r><w:delText>Mira </w:delText></w:r><w:r><w:delText>Vale</w:delText></w:r></w:del></w:p>`);
  const chunks: Uint8Array[] = [];
  const data = await docx.executeDocumentBatch(input, { version: 1, operations: [
    { operation: "text.replace", arguments: { scope: "package", find: "Mira Vale", with: "Reviewer 7", all: true } },
    { operation: "text.replace", arguments: { scope: "package", find: "Reviewer 7", with: "Reviewer 8", all: true } }
  ] }, { output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
  });
  expect(data.results.map(result => result.affected)).toEqual([2, 2]);
  const xml = new TextDecoder().decode(readPackage(new Uint8Array(Buffer.concat(chunks))).get("word/document.xml"));
  expect(xml).toContain('w:author="Reviewer 8"');
  expect(xml).toContain('<w:delText>Reviewer 8</w:delText>');
  expect(xml).not.toContain("Mira Vale");
  expect(xml).not.toContain("Reviewer 7");
});
