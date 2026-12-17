import { PdfDocument } from "@poe-code/pdf-ast";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI 52401ba0/test-data/spreadsheet/47813.xlsx, with only Chart visible
// and selected. The bar chart references the hidden Numbers worksheet.
const original = readFileSync(new URL("./fixtures/chart-only.xlsx", import.meta.url));
for (const chartOnly of [true, false]) for (const [route, format, existing] of [
  ["command", "pdf", false],
  ["command", "html", true],
  ["command", "xlsx", true],
  ["sdk", "pdf", chartOnly],
] as const) {
  test(`retains chart sheets for PDF and editable export (${chartOnly}, ${route}, ${format}, existing=${existing})`, async () => {
    const entries = readZipArchiveEntries(original);
    // Keep the recorded chart's first four observations; the renderer reads live cells.
    entries.set("xl/charts/chart1.xml", new TextEncoder().encode(
      new TextDecoder().decode(entries.get("xl/charts/chart1.xml")).split("$721").join("$5")));
    if (!chartOnly) entries.set("xl/workbook.xml", new TextEncoder().encode(
      new TextDecoder().decode(entries.get("xl/workbook.xml")).split('state="hidden"').join('state="visible"')));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const path = `/out/input.${format}`, previous = new TextEncoder().encode("existing output");
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    await mkdirFusePath(fs, "/out");
    if (existing) { files.set(path, previous); await writeFuseFile(fs, path, previous); }
    const args = ["--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    let stderr = "", stdout = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    if (format !== "html") {
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "sdk" ? files.get(path)! : await readFuseFile(fs, path);
      if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.ok(pdf.getPages().some(page => page.evaluateDisplayList().images.length > 0));
      } else {
        const exported = readZipArchiveEntries(output);
        assert.ok([...exported.keys()].some(name => name.startsWith("xl/chartsheets/") && name.endsWith(".xml")));
        assert.ok([...exported].some(([name, bytes]) => name.startsWith("xl/charts/") && new TextDecoder().decode(bytes).includes("barChart")));
      }
      assert.deepEqual(route === "sdk" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
      return;
    }
    assert.equal(result.exitCode, 1);
    assert.match("stderr" in result ? result.stderr : stderr, /chart sheets|worksheet drawing/i);
    assert.equal("stdout" in result ? result.stdout : stdout, "");
    if (existing) assert.deepEqual(await readFuseFile(fs, path), previous);
    else await assert.rejects(readFuseFile(fs, path));
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  });
}
