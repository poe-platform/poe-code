import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const [title, escaped] of [
  [undefined, undefined],
  ["Specification", "Specification"],
  ["Spec & <Sheet>", "Spec &amp; &lt;Sheet&gt;"],
]) {
  for (const mode of ["", "-c"]) {
    for (const [output, stem, escapedStem] of [
      ["", "in", "in"],
      ["report.html", "report", "report"],
      ["Report & <Sheet>.html", "Report & <Sheet>", "Report &amp; &lt;Sheet&gt;"],
    ]) {
      test(`pdftohtml preserves frameset title ${title ?? "without metadata"}: ${mode || "ordinary"}, ${output || "default output"}`, async () => {
        const doc = await PDFDocument.create();
        doc.addPage([30, 30]);
        if (title !== undefined) doc.setTitle(title);
        const bytes = await doc.save({ useObjectStreams: false });
        const shell = new RustWasmBash({ cwd: "/", forceNative: true, files: { "/in.pdf": bytes } });
        try {
          const result = await shell.exec(`pdftohtml ${mode} in.pdf ${output ? `'${output}'` : ""}`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "");
          assert.equal(shell._companion, null);
          const navigationTitle = escaped ?? escapedStem;
          const contentName = mode === "-c" ? `${stem}-1.html` : `${stem}s.html`;
          const contentTarget = mode === "-c" ? `${escapedStem}-1.html` : `${escapedStem}s.html`;
          const navigation = Buffer.from(await readFuseFile(shell.fs, `/${stem}.html`)).toString();
          assert.equal(navigation, `<!DOCTYPE html>\n<html>\n<head><meta charset="UTF-8"/><title>${navigationTitle}</title></head>\n<frameset cols="100,*">\n<frame name="links" src="${escapedStem}_ind.html"/>\n<frame name="contents" src="${contentTarget}"/>\n</frameset>\n</html>\n`);
          const index = Buffer.from(await readFuseFile(shell.fs, `/${stem}_ind.html`)).toString();
          assert.equal(index, `<!DOCTYPE html>\n<html>\n<head><meta charset="UTF-8"/><title></title></head>\n<body>\n<a href="${contentTarget}${mode === "-c" ? "" : "#1"}" target="contents">Page 1</a><br/>\n</body>\n</html>\n`);
          const content = Buffer.from(await readFuseFile(shell.fs, `/${contentName}`)).toString();
          assert.ok(content.includes(`<head><title>${escaped ?? "in.pdf"}</title>`), content);
          assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), bytes);
        } finally {
          await shell.dispose();
        }
      });
    }
  }
}

for (const pages of [1, 2]) {
  for (const [output, stem, escaped] of [
    ["", "input", "input"],
    ["report.html", "report", "report"],
    ["Report & <Sheet>.html", "Report & <Sheet>", "Report &amp; &lt;Sheet&gt;"],
  ]) {
    for (const first of [1, pages].filter((value, index, all) => all.indexOf(value) === index)) {
      test(`pdftohtml complex pages: ${pages} pages, ${output || "default output"}, first ${first}`, async () => {
        const bytes = readFileSync(new URL(`../tests/fixtures/pdftohtml-${pages}page.pdf`, import.meta.url));
        const shell = new RustWasmBash({ cwd: "/work", forceNative: true, files: { "/work/input.pdf": bytes } });
        try {
          const result = await shell.exec(`pdftohtml -c -i -f ${first} -l ${pages} input.pdf ${output ? `'${output}'` : ""}`);
          assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", ""]);
          assert.equal(shell._companion, null);
          const read = async name => Buffer.from(await readFuseFile(shell.fs, `/work/${name}`)).toString();
          const navigation = await read(`${stem}.html`);
          assert.ok(navigation.includes(`name="contents" src="${escaped}-${first}.html"`), navigation);
          const index = await read(`${stem}_ind.html`);
          for (let page = first; page <= pages; page++) {
            assert.ok(index.includes(`href="${escaped}-${page}.html" target="contents">Page ${page}</a>`), index);
            const content = await read(`${stem}-${page}.html`);
            assert.ok(content.includes(`id="page${page}-div"`), content);
            assert.ok(content.includes("position:relative;width:240px;height:120px;"), content);
            assert.ok(content.includes("position:absolute;top:32px;left:15px;"), content);
            assert.equal(content.includes("AlphaInvoice"), page === 1);
            assert.equal(content.includes("BetaTotals"), page === 2);
          }
          await assert.rejects(read(`${stem}s.html`), /ENOENT/);
          if (first === 2) await assert.rejects(read(`${stem}-1.html`), /ENOENT/);
          assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/work/input.pdf")), bytes);
        } finally {
          await shell.dispose();
        }
      });
    }
  }
}
