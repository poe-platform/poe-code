import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM result from the supplied two-page fixture: Total: 2 on both pages.
const field = String.raw`{\field{\*\fldinst NUMPAGES}{\fldrslt 99}}`;
const line = `Total: ${field} literal 99`;
for (const mode of ["sync", "async", "command", "file"] as const) {
  for (const [name, body, expected] of [
    ["supplied plain", new TextDecoder().decode(await readFile(new URL("./fixtures/rtf-content-plain.rtf", import.meta.url))), ["Before link after"]],
    ["supplied field", new TextDecoder().decode(await readFile(new URL("./fixtures/rtf-content-numpages.rtf", import.meta.url))), ["Total: 2", "Total: 2"]],
    ["one page", line, ["Total: 1 literal 99"]],
    ["two pages", `${line}\\page ${line}`, ["Total: 2 literal 99", "Total: 2 literal 99"]],
    ["adjacent fields", field + field, ["11"]],
    ["merge format", String.raw`{\field{\*\fldinst NUMPAGES \\* MERGEFORMAT}{\fldrslt 99}}`, ["1"]],
    ["hidden field", String.raw`99{\*\unknown{\field{\*\fldinst NUMPAGES}{\fldrslt 99}}}`, ["99"]],
    ["empty cache", String.raw`{\field{\*\fldinst NUMPAGES}{\fldrslt }}`, ["1"]],
    ["unrelated fields", String.raw`99 {\field{\*\fldinst PAGE}{\fldrslt 99}} {\field{\*\fldinst UNKNOWN}{\fldrslt 99}}`, ["99 99 99"]],
    ["automatic pages", String.raw`\margb12000 ` + Array(8).fill(line).join("\\par "), undefined]
  ] as const) it(`resolves RTF NUMPAGES: ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(name.startsWith("supplied") ? body : `{\\rtf1 ${body}}`), original = input.slice();
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
    let output: Uint8Array;
    if (mode === "command" || mode === "file") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}}) : await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/output/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const pdf = PdfDocument.load(output);
    if (expected) assert.equal(pdf.pageCount, expected.length);
    else assert.ok(pdf.pageCount > 1);
    for (let page = 0; page < pdf.pageCount; page++) {
      const text = pdf.getPage(page).extractText().trim();
      if (expected) assert.equal(text, expected[page]);
      else for (const line of text.split("\n")) assert.equal(line.trim(), `Total: ${pdf.pageCount} literal 99`);
    }
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`keeps RTF source and existing PDF on NUMPAGES ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(`{\\rtf1 ${line}\\page ${line}}`), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), reason = new Error("cancel RTF NUMPAGES conversion");
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});


for (const mode of ["sync", "file"] as const) {
  for (const [format, extension] of [["txt", "txt"], ['pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"1"}}', "pdf"]]) it(`preserves RTF caches outside PDF and full totals in page ranges (${mode}, ${extension})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/rtf-content-numpages.rtf", import.meta.url)));
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", format!, "/input.rtf"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const bytes = mode === "sync" ? files.get(`/input.${extension}`)! : await readFuseFile(fs, `/input.${extension}`);
    if (extension === "txt") assert.equal(new TextDecoder().decode(bytes).trim().split("Total: 99").length, 3);
    else {
      const pdf = PdfDocument.load(bytes);
      assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.getPage(0).extractText().trim(), "Total: 2");
    }
  });
}
