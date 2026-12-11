import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readArchive } from "./archive.js";
import { createDocument } from "./create.js";
import { DocumentBudget } from "./budget.js";
import { readPackage } from "../tests/assertions.js";
import { saveFixture } from "../tests/fixtures/save-output.js";
import { textContext, textFixture, paragraph } from "../tests/fixtures/text.js";

const context = { ...textContext, limits: { ...textContext.limits, maxExtraBytes: 1024 } };

const content = { version: 1, blocks: [
  { kind: "paragraph", text: "Appendix note" },
  { kind: "table", rows: [[{ blocks: [{ kind: "paragraph", text: "Table note" }] }]] }
] } as const;

it.each(["points", "twips", "libreoffice"])("creates from the Strict %s template without rewriting its geometry or prior content", async name => {
  const template = new Uint8Array(readFileSync(new URL(`../tests/fixtures/strict-page-measures/${name}.docx`, import.meta.url)));
  const original = template.slice();
  const before = new Map((await readArchive(template, context)).members.map(member => [member.name, member.bytes]));
  const output = await saveFixture();
  await createDocument({ template, content }, { output: "-" }, {
    ...context, stdout: output.sink, encoding: { order: "name", compression: "store" }
  });
  const after = readPackage(await output.bytes());
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  for (const [part, bytes] of before) if (part !== "word/document.xml") expect(after.get(part)).toEqual(bytes);
  const source = new TextDecoder().decode(before.get("word/document.xml"));
  const xml = new TextDecoder().decode(after.get("word/document.xml"));
  const sectionStart = source.indexOf("<w:sectPr");
  expect(xml.startsWith(source.slice(0, sectionStart))).toBe(true);
  expect(xml.endsWith(source.slice(sectionStart))).toBe(true);
  expect(xml).toContain("http://purl.oclc.org/ooxml/wordprocessingml/main");
  expect(xml).toContain("Appendix note");
  expect(xml).toContain("Table note");
  expect(xml).toContain(`w:w="${name === "libreoffice" ? 5512 : 9360}"`);
  expect(template).toEqual(original);
  expect(output.events.at(-1)).toBe("commit");
});

it.each(["", "0x2fd0", "1e4", "612px", "612 pt", "NaN", "Infinity", "-1pt", "9007199254740992", "9007199254740992pt", "9".repeat(310) + "pt"])("rejects invalid or overflowing template geometry %j before publication", async measure => {
  for (const attribute of ["w", "left"]) {
    const template = await textFixture(paragraph("Original note") + `<w:sectPr><w:pgSz w:w="${attribute === "w" ? measure : "612pt"}" w:h="792pt"/><w:pgMar w:left="${attribute === "left" ? measure : "72pt"}"/></w:sectPr>`, {}, true);
    const original = template.slice(), output = await saveFixture();
    await expect(createDocument({ template, content }, { output: "-" }, {
      ...context, stdout: output.sink, encoding: { order: "name", compression: "store" }
    })).rejects.toBeDefined();
    expect(output.sink.stage).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await output.bytes())).toBe("previous");
    expect(template).toEqual(original);
  }
});

it.each(["budget", "cancel"])("retains template and destination when %s stops creation", async failure => {
  const template = new Uint8Array(readFileSync(new URL("../tests/fixtures/strict-page-measures/points.docx", import.meta.url)));
  const original = template.slice(), output = await saveFixture();
  await expect(createDocument({ template, content }, { output: "-" }, {
    ...context, stdout: output.sink, encoding: { order: "name", compression: "store" },
    ...(failure === "budget" ? { budget: new DocumentBudget({ insertedNodes: 1 }) } : { signal: AbortSignal.abort() })
  })).rejects.toMatchObject({ code: failure === "budget" ? "limit-exceeded" : "cancelled" });
  expect(output.sink.stage).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await output.bytes())).toBe("previous");
  expect(template).toEqual(original);
});
