import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
for (const mode of ["sync", "async", "file", "command"] as const) {
  it(`preserves XLSX HTML alignment, cell types and merged styles (${mode})`, async () => {
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("Alignment"),
      "xl/styles.xml": `<styleSheet><fonts><font/><font><b/><sz val="14"/></font></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFABCDEF"/></patternFill></fill></fills><cellStyleXfs><xf><alignment horizontal="center"/></xf></cellStyleXfs><cellXfs>${["general", "right", "left", "center"].map(horizontal => `<xf><alignment horizontal="${horizontal}"/></xf>`).join("")}<xf xfId="0" fontId="1" fillId="1"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${[0, 1, 2, 3].map(s => `<row r="${s + 1}"><c r="A${s + 1}" s="${s}"><v>1</v></c><c r="B${s + 1}" s="${s}" t="inlineStr"><is><t>001</t></is></c><c r="C${s + 1}" s="${s}" t="e"><v>#NUM!</v></c><c r="D${s + 1}" s="${s}"><f>CRITBINOM(2,-1,0.5)</f></c><c r="E${s + 1}" s="${s}" t="inlineStr"><is><t>#NUM!</t></is></c><c r="F${s + 1}" s="${s}"><f>"#NUM!"</f></c></row>`).join("")}<row r="5"><c r="A5" s="4"><v>1</v></c></row><row r="6"><c r="A6" t="str"><f>"001"</f><v>001</v></c><c r="B6"><f>1+1</f><v>2</v></c></row></sheetData><mergeCells><mergeCell ref="A5:B5"/></mergeCells></worksheet>`
    }).map(([path, text]) => [path, encode(text)])));
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "html", "/input.xlsx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "command" ? await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } }) : await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    const html = new TextDecoder().decode(["file", "command"].includes(mode) ? await readFuseFile(fs, "/input.html") : files.get("/input.html"));
    assert.ok(html.includes('<td style="text-align:right">1</td><td>001</td>'), html);
    for (const alignment of ["right", "left", "center"])
      assert.ok(html.includes(`<td style="text-align:${alignment}">1</td><td style="text-align:${alignment}">001</td>`), html);
    assert.ok(html.includes('<td colspan="2" style="font-weight:bold;background-color:#ABCDEF;font-size:14pt;text-align:center">1</td>'), html);
    assert.ok(html.includes('<td>001</td><td style="text-align:right">2</td>'), html);
    for (const alignment of ["", "right", "left", "center"]) {
      const errorStyle = ` style="text-align:${alignment || "right"}"`;
      const textStyle = alignment ? ` style="text-align:${alignment}"` : "";
      assert.ok(html.includes(`<td${errorStyle}>#NUM!</td><td${errorStyle}>#NUM!</td><td${textStyle}>#NUM!</td><td${textStyle}>#NUM!</td>`), html);
    }
    assert.deepEqual(["file", "command"].includes(mode) ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
  });
}

// Apache POI test-data/spreadsheet/rk.xls, commit 52401ba0d834014c098a60873f24022ee401df3f (Apache-2.0).
it("right-aligns the original BIFF numeric General cell", async () => {
  const input = readFileSync(new URL("./fixtures/numeric-general.xls", import.meta.url));
  const files = new Map([["/input.xls", new Uint8Array(input)]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(files.get("/input.html"));
  assert.ok(html.includes('text-align:right">1</td>'), html);
  assert.deepEqual(files.get("/input.xls"), new Uint8Array(input));
});
