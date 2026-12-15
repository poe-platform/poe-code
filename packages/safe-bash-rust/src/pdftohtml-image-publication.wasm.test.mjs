import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const [flags, images, pageMarker] of [
  ["-xml", ["out-1_1.png", "out-2_1.png"], '<page number="'],
  ["-s", ["out001.png", "out002.png"], 'class="page" id="page'],
]) {
  test(`pdftohtml ${flags} retains page text and only published image references`, async () => {
    const doc = PdfDocument.create();
    const image = doc.embedPng(encodePng({ width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255) }));
    for (const text of ["First page", "Second page"]) {
      const page = doc.addPage([100, 100]);
      page.drawText(text, { x: 10, y: 70 });
      page.drawImage(image, { x: 10, y: 10, width: 20, height: 20 });
    }
    const input = doc.save();
    const shell = new RustWasmBash({ cwd: "/", forceNative: true, files: { "/in.pdf": input.slice() } });
    try {
      for (const blocked of [null, ...images]) {
        // A directory at an image destination fails just that write. The other
        // image must still be published, whether it precedes or follows it.
        const directory = blocked === null ? "/missing" : `/${blocked}`;
        if (blocked !== null) {
          await mkdirFusePath(shell.fs, directory);
          await mkdirFusePath(shell.fs, `${directory}/${blocked}`);
        }
        const result = await shell.exec(`pdftohtml ${flags} -stdout in.pdf ${directory}/out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.ok(result.stderr.includes("I/O Error:"));
        assert.ok(result.stdout.includes("First page"), result.stdout);
        assert.ok(result.stdout.includes("Second page"), result.stdout);
        assert.equal(result.stdout.split(pageMarker).length - 1, 2);
        for (const name of images) {
          const published = blocked !== null && name !== blocked;
          assert.equal(result.stdout.includes(`src="${name}"`), published, result.stdout);
          assert.equal(result.stderr.includes(`${directory}/${name}`), !published, result.stderr);
          if (published) {
            const bytes = await readFuseFile(shell.fs, `${directory}/${name}`);
            assert.deepEqual(Array.from(bytes.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
          }
        }
        const saved = await shell.exec(`pdftohtml ${flags} -noframes in.pdf ${directory}/out`);
        assert.deepEqual([saved.exitCode, saved.stdout], [0, ""]);
        assert.ok(saved.stderr.includes("I/O Error:"));
        await assert.rejects(readFuseFile(shell.fs, `${directory}/out.${flags === "-xml" ? "xml" : "html"}`), { code: "ENOENT" });
      }
      await mkdirFusePath(shell.fs, "/valid");
      const saved = await shell.exec(`pdftohtml ${flags} -noframes in.pdf /valid/out`);
      assert.deepEqual([saved.exitCode, saved.stderr, saved.stdout], [0, "", ""]);
      const markup = Buffer.from(await readFuseFile(shell.fs, `/valid/out.${flags === "-xml" ? "xml" : "html"}`)).toString();
      for (const name of images) {
        assert.ok(markup.includes(`src="${name}"`), markup);
        await readFuseFile(shell.fs, `/valid/${name}`);
      }
      const inline = await shell.exec(`pdftohtml ${flags} -dataurls -stdout in.pdf /missing/out`);
      assert.deepEqual([inline.exitCode, inline.stderr], [0, ""]);
      assert.equal(inline.stdout.split("data:image/png;base64,").length - 1, 2);
      await assert.rejects(statFusePath(shell.fs, "/missing"), { code: "ENOENT" });
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
