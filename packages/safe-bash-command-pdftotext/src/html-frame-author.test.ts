import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, PdfRetainedDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

// Poppler 26.12 emits this Author tag in report.html for the literal fixture,
// both with all pages and with either page selected. Compare metadata and
// navigation independently of page HTML/CSS and per-page metadata placement.
const literal = new Uint8Array(readFileSync(new URL("./fixtures/html-frame-author.pdf", import.meta.url)));
for (const route of ["retained", "async", "sync"]) {
  for (const [first, last] of [[1, 2], [1, 1], [2, 2]] as const) {
    for (const [author, expectedTag] of [
      ["Literal fixture", '<meta name="author" content="Literal fixture"/>'],
      ['Ann & "Co" <team>', '<meta name="author" content="Ann &amp; &quot;Co&quot; &lt;team&gt;"/>'],
      [undefined, undefined],
      ["", undefined]
    ] as const) {
      test(`complex frameset Author (${route}, ${first}-${last}, ${author})`, async t => {
        let input: Uint8Array = literal;
        if (author !== "Literal fixture") {
          const doc = PdfDocument.create();
          doc.addPage().drawText("First page", { x: 20, y: 100 });
          doc.addPage().drawText("Second page", { x: 20, y: 100 });
          if (author !== undefined) doc.setMetadata({ author });
          input = doc.save();
        }
        const unrelated = new Uint8Array([0, 255, 42]);
        const files = new Map<string, Uint8Array>([["/input.pdf", input], ["/unrelated.bin", unrelated]]);
        const pages = Array.from({ length: last - first + 1 }, (_, index) => first + index);
        const outputs = ["/report.html", "/report_ind.html", ...pages.map(page => `/report-${page}.html`)];
        const args = ["-q", "-i", "-c", "-p", ...(first === 1 && last === 2 ? [] : ["-f", String(first), "-l", String(last)]), "/input.pdf", "/report"];
        if (route === "retained") {
          t.mock.method(PdfRetainedDocument.prototype, "info", async () => { throw new Error("whole metadata map forbidden"); });
          const fs = createMemoryFuseFileSystem();
          t.after(() => fs.destroy());
          for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
          await writeFuseFile(fs, "/report.html", new TextEncoder().encode("old frameset"));
          const carrier = createCommandArguments(args);
          let reserved = 0;
          const result = await createPdftohtmlCommand().execute({
            command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            memoryBudget: { reserve(bytes) {
              assert.ok(reserved + bytes <= 8 * 1024 * 1024);
              reserved += bytes;
              return () => { reserved -= bytes; };
            } },
            stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
            stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
          });
          assert.equal(result.exitCode, 0);
          assert.equal(reserved, 0);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
          assert.deepEqual(await readFuseFile(fs, "/unrelated.bin"), unrelated);
          const paths = (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name));
          assert.deepEqual(paths.sort(), ["/input.pdf", "/unrelated.bin", "/scratch", ...outputs].sort());
          for (const path of outputs) files.set(path, await readFuseFile(fs, path));
        } else {
          const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
          assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
          assert.deepEqual([...files.keys()].sort(), ["/input.pdf", "/unrelated.bin", ...outputs].sort());
        }
        const frames = new TextDecoder().decode(files.get("/report.html"));
        const head = frames.slice(0, frames.indexOf("</head>"));
        assert.deepEqual(head.match(/<meta name="author"[^>]*\/>/g) ?? [], expectedTag ? [expectedTag] : []);
        assert.ok(head.includes(`<title>${author === "Literal fixture" ? "HTML audit" : "report"}</title>`), frames);
        assert.ok(frames.includes(`<frame name="contents" src="report-${first}.html"/>`), frames);
        assert.ok(frames.includes('<frame name="links" src="report_ind.html"/>'), frames);
        const index = new TextDecoder().decode(files.get("/report_ind.html"));
        assert.ok(index.includes("<title></title>"), index);
        assert.ok(!index.includes('<meta name="'), index);
        for (const page of [1, 2]) {
          assert.equal(index.includes(`<a href="report-${page}.html" target="contents">Page ${page}</a>`), pages.includes(page));
        }
        for (const page of pages) {
          const content = new TextDecoder().decode(files.get(`/report-${page}.html`));
          assert.deepEqual(content.match(/<meta name="author"[^>]*\/>/g) ?? [], expectedTag ? [expectedTag] : []);
        }
        assert.deepEqual(files.get("/input.pdf"), input);
        assert.deepEqual(files.get("/unrelated.bin"), unrelated);
      });
    }
  }
}
