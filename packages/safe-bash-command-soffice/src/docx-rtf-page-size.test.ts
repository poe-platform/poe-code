import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const section = (width: number, height: number, orientation = "portrait") =>
  `<w:sectPr><w:pgSz w:w="${width}" w:h="${height}" w:orient="${orientation}"/><w:pgMar w:left="360" w:right="540" w:top="720" w:bottom="900"/></w:sectPr>`;
async function convert(body: string) {
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
}

for (const [name, width, height, orientation] of [
  ["5x7", 7200, 10080, "portrait"], ["Letter", 12240, 15840, "portrait"],
  ["landscape", 15840, 12240, "landscape"], ["square landscape", 10080, 10080, "landscape"],
  ["fractional points", 7201, 10083, "portrait"]
] as const) it(`preserves ${name} DOCX page geometry in RTF section controls`, async () => {
  const output = await convert(paragraph("Page dimensions") + section(width, height, orientation));
  assert.ok(output.includes(`\\pgwsxn${width}\\pghsxn${height}`), output);
  assert.equal(output.includes("\\lndscpsxn"), orientation === "landscape");
  assert.ok(output.indexOf("\\sectd") < output.indexOf("Page dimensions"));
});

it("changes geometry at section boundaries and resets landscape for the next portrait section", async () => {
  const output = await convert(paragraph("Landscape") + `<w:p><w:pPr>${section(15840, 12240, "landscape")}</w:pPr></w:p>` +
    paragraph("Portrait") + section(7200, 10080));
  const sections = output.split("\\sectd").slice(1);
  assert.equal(sections.length, 2, output);
  assert.ok(sections[0]!.includes("\\pgwsxn15840\\pghsxn12240\\lndscpsxn"));
  assert.ok(sections[0]!.includes("Landscape"));
  assert.ok(sections[0]!.includes("\\sect\n"));
  assert.ok(sections[1]!.includes("\\pgwsxn7200\\pghsxn10080"));
  assert.ok(sections[1]!.includes("Portrait"));
  assert.ok(!sections[1]!.includes("\\lndscpsxn"));
  assert.ok(!sections[1]!.includes("\\page"), "section transition must not add a second page break");
});

it("keeps dimensions for an empty document", async () => {
  const output = await convert(section(7200, 10080));
  assert.ok(output.includes("\\par"), "an empty RTF still needs a paragraph to carry section properties");
  assert.ok(output.includes("\\pgwsxn7200\\pghsxn10080"), output);
});

it("keeps explicit page breaks within a section", async () => {
  const output = await convert('<w:p><w:r><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r></w:p>' + section(7200, 10080));
  assert.equal(output.split("\\sectd").length, 2);
  assert.equal(output.split("\\page\n").length, 2);
});
