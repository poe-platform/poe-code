import assert from "node:assert/strict";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet } from "../packages/pdf-ast/src/index.js";
import fixtures from "../packages/pdf-ast/src/fixtures/duplicate-contents.json" with { type: "json" };

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");

// QPDF 12.4.3: duplicate input exits 3, last Contents wins, rewritten output checks cleanly.
for (const [name, pdf] of Object.entries(fixtures)) {
  it(`normalizes ${name} Contents through buffered and retained rewrites`, async () => {
    const input = Uint8Array.from(pdf, character => character.charCodeAt(0));
    const expected = PdfDocument.load(input);
    const expectedPage = expected.getPage(0);
    const contents = dictGet(expectedPage.dict, "Contents")!;
    assert.equal(contents.kind, "ref");
    assert.equal(contents.objectNumber, name === "new-old" ? 4 : 5);
    const original = expected.cos.resolve(contents);
    assert.equal(original?.kind, "stream");
    const files = new Map([["in.pdf", input]]);
    const buffered = runQpdfCliSync(["in.pdf", "out.pdf", "--stream-data=preserve"], files);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/KEEP", new TextEncoder().encode("KEEP"));
    const memoryBudget = new PdfMemoryBudget(64 << 20);
    const stderr: Uint8Array[] = [];
    const retained = await createQpdfCommand({ limits: { maxInputBytes: 8 << 20, maxOutputBytes: 8 << 20 } }).execute({
      command: "qpdf", args: ["in.pdf", "out.pdf", "--stream-data=preserve"], cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, memoryBudget, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    assert.equal(memoryBudget.liveBytes, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/KEEP")), "KEEP");
    for (const [result, output, warnings] of [
      [buffered, files.get("out.pdf")!, buffered.stderr],
      [retained, await readFuseFile(fs, "/out.pdf"), Buffer.concat(stderr).toString()]
    ] as const) {
      const outputText = new TextDecoder().decode(output);
      assert.equal(outputText.split("/Contents").length - 1, 1, outputText);
      const doc = PdfDocument.load(output, { recovery: "strict" });
      assert.equal(doc.getPageCount(), 1);
      assert.deepEqual(doc.getPage(0).getMediaBox(), [0, 0, 200, 160]);
      const selected = doc.cos.resolve(dictGet(doc.getPage(0).dict, "Contents"));
      assert.equal(selected?.kind, "stream");
      assert.deepEqual(selected.rawBytes, original.rawBytes);
      assert.equal(result.exitCode, name === "clean" ? 0 : 3, warnings);
      assert.equal(warnings.includes("dictionary has duplicated key /Contents; last occurrence overrides earlier ones"), name !== "clean");
      const checked = runQpdfCliSync(["--check", "out.pdf"], new Map([["out.pdf", output]]));
      assert.equal(checked.exitCode, 0, checked.stderr);
      assert.equal(checked.stderr, "");
    }
  });
}
