import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Recorded original QPDF 12.4.2 mappings: source page per destination page.
const cases = [
  { flags: ["--from=", "--repeat=3-1"], pages: [3, 2, 1, 3, 2] },
  { flags: ["--from=1:even", "--repeat=3-1"], pages: [3, 2, 1, 3, 2] },
  { flags: ["--from=2", "--repeat=3,1"], pages: [2, 3, 1, 3, 1] },
  { flags: ["--from="], pages: [0, 0, 0, 0, 0] },
  { flags: ["--from=1:even"], pages: [0, 0, 0, 0, 0] },
  { flags: ["--from=", "--repeat=1:even"], pages: [0, 0, 0, 0, 0] },
  { flags: ["--from=2", "--repeat=1:even"], pages: [2, 0, 0, 0, 0] },
  { flags: ["--from=", "--repeat="], pages: [0, 0, 0, 0, 0] },
  { flags: ["--from=", "--repeat=3-1", "--to=1:even"], pages: [0, 0, 0, 0, 0] },
  { flags: ["--from=3-1"], pages: [3, 2, 1, 0, 0] },
];

const base = PdfDocument.create(), stamp = PdfDocument.create();
for (let page = 1; page <= 5; page++) base.addPage([300, 400]).drawText(`BASE${page}`, { x: 20, y: 30, size: 12 });
for (let page = 1; page <= 3; page++) stamp.addPage([300, 400]).drawText(`STAMP${page}`, { x: 30, y: 60, size: 18 });
const input = base.save(), source = stamp.save(), original = Buffer.from("KEEP");

for (const route of ["buffered", "retained", "sync"]) for (const mode of ["overlay", "underlay"]) {
  // The sync wrapper shares the buffered implementation; one success case suffices.
  for (const { flags, pages } of route === "sync" ? cases.slice(0, 1) : cases) {
    it(`${route}: ${mode} maps ${flags.join(" ")} like original QPDF`, async () => {
      const args = ["base.pdf", `--${mode}`, "stamp.pdf", ...flags, "--", "out.pdf"];
      let output: Uint8Array;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/base.pdf", input);
        await writeFuseFile(fs, "/stamp.pdf", source);
        await writeFuseFile(fs, "/out.pdf", original);
        const carrier = createCommandArguments(args);
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } }
        });
        assert.equal(result.exitCode, 0);
        output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map<string, Uint8Array>([["base.pdf", input], ["stamp.pdf", source], ["out.pdf", original]]);
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
        output = files.get("out.pdf")!;
      }
      const document = PdfDocument.load(output);
      assert.equal(document.getPageCount(), 5);
      for (const [index, sourcePage] of pages.entries()) {
        const page = document.getPage(index), text = page.extractText();
        assert.ok(text.includes(`BASE${index + 1}`));
        assert.deepEqual([1, 2, 3].filter(number => text.includes(`STAMP${number}`)), sourcePage ? [sourcePage] : []);
        assert.deepEqual(page.getMediaBox(), [0, 0, 300, 400]);
        assert.equal(page.getRotation(), 0);
      }
    });
  }
}
