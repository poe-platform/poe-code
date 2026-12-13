import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const [title, escaped] of [
  ["Specification", "Specification"],
  ["Spec & <Sheet>", "Spec &amp; &lt;Sheet&gt;"],
]) {
  for (const mode of ["", "-c"]) {
    for (const output of ["", "report.html"]) {
      test(`pdftohtml preserves frameset title ${title}: ${mode || "ordinary"}, ${output || "default output"}`, async () => {
        const doc = await PDFDocument.create();
        doc.addPage([30, 30]);
        doc.setTitle(title);
        const bytes = await doc.save({ useObjectStreams: false });
        const shell = new RustWasmBash({ cwd: "/", forceNative: true, files: { "/in.pdf": bytes } });
        try {
          const result = await shell.exec(`pdftohtml ${mode} in.pdf ${output}`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "");
          assert.equal(shell._companion, null);
          const stem = output ? "report" : "in";
          const navigation = Buffer.from(await readFuseFile(shell.fs, `/${stem}.html`)).toString();
          assert.equal(navigation, `<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"/><title>${escaped}</title></head>\n<frameset cols="100,*">\n<frame name="links" src="${stem}_ind.html"/>\n<frame name="contents" src="${stem}s.html"/>\n</frameset>\n</html>\n`);
          const index = Buffer.from(await readFuseFile(shell.fs, `/${stem}_ind.html`)).toString();
          assert.equal(index, `<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"/><title></title></head>\n<body>\n<a href="${stem}s.html#1" target="contents">Page 1</a><br/>\n</body>\n</html>\n`);
          const content = Buffer.from(await readFuseFile(shell.fs, `/${stem}s.html`)).toString();
          assert.ok(content.includes(`<head><title>${escaped}</title>`), content);
          assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), bytes);
        } finally {
          await shell.dispose();
        }
      });
    }
  }
}
