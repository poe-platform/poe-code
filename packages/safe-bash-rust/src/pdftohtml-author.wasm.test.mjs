import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

// Poppler 24.08 HtmlOutputDev writes Info Author in the content HTML header.
// Recorded Poppler 26.12 output likewise contains:
// <meta name="author" content="Literal fixture"/>
for (const author of [undefined, "", 'André & <Team> "A"']) {
  for (const [mode, outputs] of [
    ["-noframes", ["/report.html"]],
    ["-s -noframes", ["/report.html"]],
    ["-s -nomerge -noframes", ["/report.html"]],
    ["-s", ["/report-html.html", "/reports.html"]],
    ["", ["/reports.html"]],
    ["-c", ["/report-1.html"]],
  ]) {
    test(`native pdftohtml Author ${JSON.stringify(author)}: ${mode || "frames"}`, { timeout: 10_000 }, async () => {
      const doc = await PDFDocument.create();
      doc.setTitle("Report & <Sheet>");
      if (author !== undefined) doc.setAuthor(author);
      doc.addPage([100, 100]).drawText("Content", { x: 10, y: 50, size: 12 });
      const input = await doc.save({ useObjectStreams: false });
      const shell = new RustWasmBash({ cwd: "/", forceNative: true, files: {
        "/input.pdf": input, "/keep": "KEEP",
      } });
      try {
        for (const [encoding, charset, escaped] of [
          ["UTF-8", "UTF-8", "André &amp; &lt;Team&gt; &quot;A&quot;"],
          ["Latin1", "ISO-8859-1", "André &amp; &lt;Team&gt; &quot;A&quot;"],
          ["ASCII7", "ASCII7", "Andre &amp; &lt;Team&gt; &quot;A&quot;"],
        ]) {
          for (const output of outputs) await writeFuseFile(shell.fs, output, new TextEncoder().encode("SENTINEL"));
          const result = await shell.exec(`pdftohtml -q -i ${mode} -enc ${encoding} /input.pdf /report`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
          assert.equal(shell._companion, null);
          for (const output of outputs) {
            const bytes = Buffer.from(await readFuseFile(shell.fs, output));
            const html = bytes.toString(encoding === "Latin1" ? "latin1" : "utf8");
            const meta = author ? `<meta name="author" content="${escaped}"/>\n` : "";
            assert.equal(html.slice(0, html.indexOf("<body>")),
              '<!DOCTYPE html>\n<html>\n<head><title>Report &amp; &lt;Sheet&gt;</title>\n' +
              `<meta http-equiv="Content-Type" content="text/html; charset=${charset}"/>\n` +
              '<meta name="generator" content="pdftohtml 0.36"/>\n' + meta + '</head>\n');
            assert.equal(html.split('name="author"').length - 1, author ? 1 : 0);
            if (mode === "-s" && output === "/reports.html") {
              assert.ok(html.endsWith("<body>\n</body>\n</html>\n"), html);
            } else {
              assert.ok(html.includes("Content"), html);
              assert.ok(html.includes('<a name=1></a><a id="page1"></a>'), html);
              assert.equal(html.includes("position:absolute"), mode.includes("-s") || mode === "-c");
            }
          }
          assert.deepEqual(await readFuseFile(shell.fs, "/input.pdf"), input);
          assert.equal(Buffer.from(await readFuseFile(shell.fs, "/keep")).toString(), "KEEP");
        }
      } finally {
        await shell.dispose();
      }
    });
  }
}
