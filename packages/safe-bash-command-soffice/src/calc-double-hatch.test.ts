import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/percent_stacked_column_chart.ods.
const original = readFileSync(new URL("./fixtures/percent_stacked_column_chart.ods", import.meta.url));
const encode = new TextEncoder(), decode = new TextDecoder();
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
const sentinel = encode.encode("existing destination");

it("prints crossed ODS series and legend through both APIs, retaining the single-hatch control", async t => {
  assert.equal(createHash("sha256").update(original).digest("hex"), "84cd4f898787996eb4bd707c5ae177a3682bd46b52cd7589b90a7288a13bda14");
  const drawings: string[] = [], setContent = PdfPage.prototype.setRawContentStream;
  t.mock.method(PdfPage.prototype, "setRawContentStream", function (this: PdfPage, bytes: Uint8Array) {
    const added = decode.decode(bytes.subarray(this.getRawContentStream().length));
    if (added.includes(" RG 0.5 w ")) drawings.push(added);
    return setContent.call(this, bytes);
  });
  let tableText: string | undefined;
  for (const style of ["double", "single", "unsupported"]) {
    const entries = readZipArchiveEntries(original);
    entries.set("Object 1/styles.xml", encode.encode(decode.decode(entries.get("Object 1/styles.xml")).replace('draw:style="double"', `draw:style="${style}"`)));
    const input = style === "double" ? original : createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command", "sync"]) {
      drawings.length = 0;
      const files = new Map([["/input.ods", input], ["/out/input.pdf", sentinel]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      await mkdirFusePath(fs, "/out", { recursive: true });
      await writeFuseFile(fs, "/out/input.pdf", sentinel);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      const output = route === "command" ? await readFuseFile(fs, "/out/input.pdf") : files.get("/out/input.pdf")!;
      if (style === "unsupported" || route === "sync") {
        assert.equal(result.exitCode, 1);
        assert.deepEqual(output, sentinel);
        continue;
      }
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      const text = pdf.extractText();
      assert.ok(text.length > 100, "table content remains printed");
      if (tableText) assert.equal(text, tableText);
      tableText = text;
      for (let page = 0; page < 2; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().images.length, 1);
      assert.ok(drawings.length > 1, "series and legend both draw hatch lines");
      assert.ok(drawings.some(drawing => drawing.includes(" 6 6 re W n")), "legend swatch is hatched");
      for (const drawing of drawings) {
        assert.ok(drawing.includes(`${128 / 255} 0 0 RG`), "retains hatch color");
        const tokens = drawing.split(" ");
        let horizontal = 0, vertical = 0;
        for (let i = 0; i < tokens.length; i++) if (tokens[i] === "m" && tokens[i + 3] === "l") {
          const dx = Math.abs(Number(tokens[i + 1]) - Number(tokens[i - 2]));
          const dy = Math.abs(Number(tokens[i + 2]) - Number(tokens[i - 1]));
          if (dx < 1e-8) vertical++;
          if (dy < 1e-8) horizontal++;
        }
        assert.ok(vertical > 0, "declared 90-degree lines remain");
        assert.equal(horizontal > 0, style === "double", "only double hatch adds perpendicular lines");
        if (style === "double") assert.equal(horizontal, vertical, "both families retain the same spacing");
      }
    }
  }
});
