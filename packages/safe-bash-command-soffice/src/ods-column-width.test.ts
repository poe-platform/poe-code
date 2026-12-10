import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

for (const manual of [false, true]) for (const [family, points, digitTwips, widths] of [
  ["Calibri", 11, 111, [1.12, 1.7]],
  ["Times New Roman", 12, 120, [2.54, 3.81]]
] as const) it(`preserves explicit ODS widths with ${family} through both APIs (manual break: ${manual})`, async () => {
  const original = new Uint8Array(readFileSync(new URL(`./fixtures/merged-autofill${manual ? "-manual-break" : ""}.ods`, import.meta.url)));
  const entries = readZipArchiveEntries(original);
  if (family !== "Calibri") {
    entries.set("styles.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("styles.xml")!)
      .split("Calibri").join(family).split('fo:font-size="11pt"').join(`fo:font-size="${points}pt"`)));
    entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .split('style:column-width="1.12cm"').join(`style:column-width="${widths[0]}cm"`)
      .split('style:column-width="1.7cm"').join(`style:column-width="${widths[1]}cm"`)));
  }
  const input = family === "Calibri" ? original : createStoredZipArchive(Object.fromEntries(entries));
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "buffered" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    assert.deepEqual(route === "buffered" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    if (reference) assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(reference));
    reference = output;
    const parts = readZipArchiveEntries(output);
    const styles = parseXml(new TextDecoder().decode(parts.get("xl/styles.xml")!));
    const font = styles.children.find(n => n.localName === "fonts")!.children[0]!;
    assert.equal(font.children.find(n => n.localName === "name")!.attributes[0]!.value, family);
    assert.equal(font.children.find(n => n.localName === "sz")!.attributes[0]!.value, String(points));
    const sheet = parseXml(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml")!));
    const cells = sheet.children.find(n => n.localName === "sheetData")!.children.flatMap(row => row.children);
    for (const address of ["B3", "B4", "B5", "B6"]) {
      assert.equal(cells.find(cell => cell.attributes.some(a => a.localName === "r" && a.value === address))!
        .attributes.find(a => a.localName === "s")?.value, "0");
    }
    assert.equal(cells.filter(cell => cell.children.some(n => ["v", "is"].includes(n.localName))).length, 267);
    assert.equal(cells.filter(cell => cell.children.some(n => n.localName === "f")).length, 3);
    assert.equal(sheet.children.find(n => n.localName === "mergeCells")!.children.length, 182);
    assert.equal(sheet.children.find(n => n.localName === "pageSetup")!.attributes.find(a => a.localName === "paperSize")?.value, "9");
    assert.equal(sheet.children.find(n => n.localName === "rowBreaks")?.children[0]?.attributes.find(a => a.localName === "id")?.value, manual ? "45" : undefined);
    const columns = sheet.children.find(n => n.localName === "cols")!.children;
    for (const [index, cm] of widths.entries()) {
      const width = Number(columns[index]!.attributes.find(a => a.localName === "width")!.value);
      // Calc converts character widths to whole twips on reopening.
      const reopenedCm = Math.round(width * digitTwips) / 1440 * 2.54;
      assert.ok(Math.abs(reopenedCm - cm) < 0.002, `${reopenedCm} != ${cm}`);
    }
  }
});
