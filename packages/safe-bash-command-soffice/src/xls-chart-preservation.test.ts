import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

const original = readFileSync(new URL("./fixtures/44010-SingleChart.xls", import.meta.url));
for (const route of ["buffered", "command"]) for (const hidden of [false, true]) for (const format of ["pdf", "xlsx"]) {
  test(`preserves BIFF chart sheet (${route}, hidden=${hidden}, ${format})`, async () => {
    const input = new Uint8Array(original); if (hidden) input[5705] = 1;
    const files = new Map([["/input.xls", input]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xls", input);
    const args = ["--convert-to", format, "/input.xls"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get(`/input.${format}`)! : await fs.readFile(`/input.${format}`);
    if (format === "pdf") assert.equal(PdfDocument.load(output).pageCount, hidden ? 1 : 2);
    else {
      const entries = readZipArchiveEntries(output), decode = (name: string) => new TextDecoder().decode(entries.get(name));
      assert.ok(decode("xl/workbook.xml").includes('name="Graph2"'));
      assert.equal(decode("xl/workbook.xml").includes('state="hidden"'), hidden);
      assert.ok(decode("xl/charts/chart2.xml").includes("lineChart"));
      assert.ok(decode("xl/charts/chart2.xml").includes("TEST"));
      assert.ok(decode("xl/charts/chart2.xml").includes('<c:dispBlanksAs val="gap"'));
      assert.ok(decode("xl/chartsheets/_rels/sheet2.xml.rels").includes("../drawings/drawing2.xml"));
      const again = new Map([["/input.xlsx", output]]);
      const pdf = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], again);
      assert.equal(pdf.exitCode, 0, pdf.stderr);
      assert.equal(PdfDocument.load(again.get("/input.pdf")!).pageCount, hidden ? 1 : 2);
      if (route === "command") {
        await fs.writeFile("/roundtrip.xlsx", output);
        stderr = "";
        const repeated = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--convert-to", "pdf", "/roundtrip.xlsx"]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(repeated.exitCode, 0, stderr);
        assert.equal(PdfDocument.load(await fs.readFile("/roundtrip.pdf")).pageCount, hidden ? 1 : 2);
      }
    }
  });
}
