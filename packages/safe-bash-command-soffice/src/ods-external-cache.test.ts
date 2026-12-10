import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/fdo43700test.ods, MPL-2.0,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573. The two controls replace G5
// with uncached SHEETS(); ordinary-hidden also renames the cache and removes its source.
for (const fixture of ["fdo43700test", "external-cache-count", "ordinary-hidden-count"])
for (const format of fixture === "fdo43700test" ? ["xlsx"] : ["csv", "pdf", "xlsx"])
it(`converts ${fixture} to ${format} through command and async SDK`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.ods`, import.meta.url)));
  const count = fixture === "ordinary-hidden-count" ? 2 : 1;
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command"]) {
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", format, "/input.ods"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    assert.deepEqual(route === "async" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
      format === "xlsx" ? readZipArchiveEntries(reference) : reference);
    reference = output;
    if (format === "csv") assert.equal(new TextDecoder().decode(output).split("\n")[4]!.split(",")[6], String(count));
    if (format === "pdf") {
      const lines = PdfDocument.load(output).getPage(0).extractText().split("\n").filter(line => line.trim());
      assert.equal(lines.at(-1), "Page 1");
      assert.equal(lines.at(-2), String(count));
    }
    if (format === "xlsx") {
      const entries = readZipArchiveEntries(output), decode = (path: string) => new TextDecoder().decode(entries.get(path)!);
      assert.equal(decode("xl/workbook.xml").split("<sheet ").length - 1, count);
      assert.ok(decode("xl/externalLinks/_rels/externalLink1.xml.rels").includes("fdo43700data.ods"));
      if (count === 2) assert.ok(decode("xl/workbook.xml").includes('name="Hidden"'));
      if (fixture !== "fdo43700test") {
        const cell = decode("xl/worksheets/sheet1.xml").split('r="G5"')[1]!.split("</c>")[0]!;
        assert.ok(cell.includes(`<v>${count}</v>`), cell);
      }
    }
  }
});
