import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

for (const [name, formula, input, cached, expected] of [
  ["65536", "SUM([.A$1:.A$65536])", 0, false, 285],
  ["65537", "SUM([.A$1:.A$65537])", 0, false, 285],
  ["full column", "SUM([.A$1:.A$1048576])", 0, false, 285],
  ["far blank", "[.A65537]", 0, false, 0],
  ["cached", "SUM([.A$1:.A$1048576])", 0, true, 285],
  ["edited cached", "SUM([.A$1:.A$1048576])", 10, true, 295],
  ["edited uncached", "SUM([.A$1:.A$1048576])", 10, false, 295],
] as const) it(`exports sparse ODS references through command and byte SDK: ${name}`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const bytes = createStoredZipArchive({ mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row><table:table-cell office:value-type="string"><text:p>mm regen</text:p></table:table-cell></table:table-row>
    <table:table-row><table:table-cell office:value-type="float" office:value="${input}"/><table:table-cell table:formula="of:=${formula}" office:value-type="float" ${cached ? 'office:value="285"' : ''}>${cached ? '<text:p>285</text:p>' : ''}</table:table-cell></table:table-row>
    <table:table-row><table:table-cell office:value-type="float" office:value="285"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const original = bytes.slice(), files = new Map([["/input.ods", bytes]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", bytes);
  for (const target of ["csv", "pdf"]) {
    const args = ["--headless", "--convert-to", target, "/input.ods"];
    const sdk = await runSofficeCli(args, files);
    assert.equal(sdk.exitCode, 0, sdk.stderr);
    assert.equal(sdk.stderr, "");
    let stderr = "";
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    assert.equal(command.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = files.get(`/input.${target}`)!;
    assert.deepEqual(await readFuseFile(fs, `/input.${target}`), output);
    if (target === "csv") assert.equal(new TextDecoder().decode(output).split("\n")[1]!.trim(), `${input},${expected}`);
    else {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = new Map<number, typeof glyphs>();
      for (const glyph of glyphs) lines.set(glyph.baselineY, [...lines.get(glyph.baselineY) ?? [], glyph]);
      const formulaRow = [...lines.values()].find(line => line.map(glyph => glyph.unicode).join("") === `${input}${expected}`);
      assert.ok(formulaRow, pdf.extractText());
      assert.ok(!pdf.extractText().includes("#REF!"));
    }
    assert.deepEqual(files.get("/input.ods"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), original);
  }
});
