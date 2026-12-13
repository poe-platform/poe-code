import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, PdfRetainedDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) {
  for (const complex of [false, true]) {
    for (const [output, stem, escapedBase] of [
      [[], "/input", "input"],
      [["/report.html"], "/report", "report"],
      [["/exports/Spec & <Sheet>.html"], "/exports/Spec & <Sheet>", "Spec &amp; &lt;Sheet&gt;"]
    ] as const) for (const [title, encoding, expected] of [
      ["Spec Sheet", "UTF-8", "Spec Sheet"],
      ["Résumé & <Guide>", "UTF-8", "Résumé &amp; &lt;Guide&gt;"],
      ["Document", "UTF-8", "Document"],
      [undefined, "UTF-8", "/input.pdf"],
      ["Résumé & <Guide>", "ASCII7", "Resume &amp; &lt;Guide&gt;"]
    ] as const) {
      test(`HTML frameset title (${route}, complex=${complex}, ${title}, ${encoding}, ${stem})`, async t => {
        const doc = PdfDocument.create();
        doc.addPage().drawText("Preserved body", { x: 20, y: 100 });
        if (title !== undefined) doc.setMetadata({ title });
        const input = doc.save(), files = new Map([["/input.pdf", input]]);
        const contentPath = complex ? `${stem}-1.html` : `${stem}s.html`;
        const contentBase = complex ? `${escapedBase}-1.html` : `${escapedBase}s.html`;
        const args = ["-q", "-i", ...(complex ? ["-c"] : []), "-enc", encoding, "/input.pdf", ...output];
        if (route === "retained") {
          t.mock.method(PdfRetainedDocument.prototype, "info", async () => { throw new Error("whole metadata map forbidden"); });
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.pdf", input);
          await mkdirFusePath(fs, "/exports");
          const carrier = createCommandArguments(args);
          const result = await createPdftohtmlCommand().execute({
            command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
            stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
          });
          assert.equal(result.exitCode, 0);
          for (const path of [`${stem}.html`, `${stem}_ind.html`, contentPath]) files.set(path, await readFuseFile(fs, path));
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
        } else {
          const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
          assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
        }
        const frames = new TextDecoder().decode(files.get(`${stem}.html`));
        const index = new TextDecoder().decode(files.get(`${stem}_ind.html`));
        const content = new TextDecoder().decode(files.get(contentPath));
        assert.ok(frames.includes(`<title>${title === undefined ? escapedBase : expected}</title>`), frames);
        assert.ok(frames.includes(`<frame name="contents" src="${contentBase}"/>`));
        assert.ok(frames.includes(`<frame name="links" src="${escapedBase}_ind.html"/>`), frames);
        assert.ok(index.includes(`<a href="${contentBase}${complex ? "" : "#1"}" target="contents">Page 1</a>`), index);
        assert.ok(index.includes("<title></title>"), index);
        assert.deepEqual(files.get("/input.pdf"), input);
        assert.ok(content.includes(`<title>${expected}</title>`), content);
        assert.ok(content.includes("Preserved body"), content);
      });
    }
  }
}
