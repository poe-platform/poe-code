import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (complex: boolean) => complex
  ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PA</w:instrText></w:r><w:r><w:instrText>GE \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("99") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  : '<w:fldSimple w:instr=" PAGE ">' + run("99") + '</w:fldSimple>';
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="3600"/><w:pgMar w:top="1080" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
async function convert(input: Uint8Array, mode: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--headless", "--convert-to", "txt", "/doc.docx"];
    let diagnostic = "";
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/doc.txt"));
  } finally { await fs.destroy(); }
}
for (const mode of ["command", "file"] as const) {
  for (const [fixture, expected] of [["body-field", "Body page: 1"], ["body-page-start-5", "Body page: 5\n\nBody page: 6"]]) {
    it(`expands supplied DOCX PAGE fields in TXT: ${fixture} (${mode})`, async () => {
      assert.equal((await convert(new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.docx`, import.meta.url))), mode)).trim(), expected);
    });
  }
  for (const complex of [false, true]) {
    it(`preserves literal numbers and scopes section restarts in TXT (${mode}, ${complex})`, async () => {
      const paragraph = (before = "") => `<w:p>${before}${run("Body page: ")}${field(complex)}${run(" literal 99")}</w:p>`;
      const input = document(paragraph() + paragraph('<w:pPr><w:pageBreakBefore/></w:pPr>') + paragraph('<w:pPr><w:sectPr><w:pgNumType w:start="5"/></w:sectPr></w:pPr>') + paragraph());
      assert.equal((await convert(input, mode)).trim(), "Body page: 5 literal 99\nBody page: 6 literal 99\nBody page: 6 literal 99\nBody page: 7 literal 99");
    });
    it(`expands fields in a table on the second page (${mode}, ${complex})`, async () => {
      const input = document(`<w:p>${run("First")}</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:tbl><w:tr><w:tc><w:p>${run("Table: ")}${field(complex)}${run(" literal 99")}</w:p></w:tc></w:tr></w:tbl>`);
      assert.ok((await convert(input, mode)).includes("Table: 2 literal 99"));
    });
    it(`expands fields after automatic pagination (${mode}, ${complex})`, async () => {
      const output = await convert(document(`<w:p>${Array.from({length: 12}, (_, index) => (index ? '<w:r><w:br/></w:r>' : "") + run("Page: ") + field(complex)).join("")}</w:p>`), mode);
      assert.ok(output.startsWith("Page: 1\n"));
      assert.ok(output.includes("Page: 2\n"));
      assert.ok(output.includes("Page: 3"));
      assert.ok(!output.includes("99"));
    });
    it(`preserves other cached fields in TXT (${mode}, ${complex})`, async () => {
      assert.equal((await convert(document(`<w:p>${run("Before 99 ")}${field(complex)}<w:fldSimple w:instr="NUMPAGES">${run("77")}</w:fldSimple>${run(" after 99")}</w:p>`), mode)).trim(), "Before 99 177 after 99");
    });
  }
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and destination and cleans up DOCX TXT page fields on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel page-field conversion");
  const input = document(`<w:p>${run("Page: ")}${field(false)}</w:p>`), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.txt", previous);
    const operation = runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 1} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally { await fs.destroy(); }
});
