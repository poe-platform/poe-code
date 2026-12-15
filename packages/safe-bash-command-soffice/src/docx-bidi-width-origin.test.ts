import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-bidi-width-origin/metrics.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
const source = await readFile(new URL("./fixtures/docx-bidi-width-origin/body.docx", import.meta.url));
for (const route of ["file", "sync", "command", "async"] as const)
for (const sample of measurements) {
  if ((route === "command" || route === "async") && !(sample.name.startsWith("shaped-run-long-") && sample.name.endsWith("12"))) continue;
  test(`rounded RTL body paint origin: ${sample.name} (${route})`, async () => {
    const entries = readZipArchiveEntries(source);
    entries.set("word/document.xml", new TextEncoder().encode(sample.xml));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      assert.equal(glyphs.length, [...sample.text].length);
      const firstX = Math.min(...glyphs.map(glyph => glyph.matrix[4]));
      assert.ok(Math.abs(firstX - sample.firstX) < 0.00003, `x=${firstX}, expected ${sample.firstX}`);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}
