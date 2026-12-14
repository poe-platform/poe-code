import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, dictGet, type PdfCosNode } from "../packages/pdf-ast/src/index.js";

// Exercise both command paths against producer source before the published pin advances.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const input = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/fixtures/rotation-patterns.pdf", import.meta.url)));

for (const retained of [false, true]) for (const selected of [false, true]) {
  it(`keeps page patterns and Form patterns in their own coordinate systems (retained=${retained}, selected=${selected})`, async () => {
    const args = ["in.pdf", "--flatten-rotation", ...(selected ? ["--pages", ".", "4,4,4,4,4", "--", "--rotate=90:1,5", "--rotate=180:2", "--rotate=270:3"] : []), "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      try {
        const errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input]]), result = await runQpdfCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
    }
    const result = PdfDocument.load(output), originalDocument = PdfDocument.load(input), cos = result.cos;
    const dictionary = (node: PdfCosNode | undefined) => { const value = cos.resolve(node); return value?.kind === "stream" ? value.dict : cos.resolveDict(node)!; };
    const matrix = (node: PdfCosNode | undefined) => {
      const value = cos.resolveArray(dictGet(dictionary(node), "Matrix"));
      return value ? value.items.map(item => { const n = cos.resolve(item); return n?.kind === "number" ? n.value : NaN; }) : [1, 0, 0, 1, 0, 0];
    };
    // The original/manual-render reference is pixel-identical in PDFium and MuPDF.
    // Keep both the original matrices and the shared identity across page/Form uses.
    const expected = { P: [1, 0, 0, 1, 0, 0], U: [2, 0, 0, 1, 3, 7], S: [1, 0, 0, 2, 5, 9] };
    for (const [i, page] of result.getPages().entries()) {
      let resources = page.getResourcesDict();
      assert.equal(page.getRotation(), 0);
      if (i !== 3) {
        const wrapper = cos.resolve(dictGet(dictionary(dictGet(resources, "XObject")), "QRot"));
        assert.equal(wrapper?.kind, "stream", "patterns need a transformed default user space");
        if (wrapper?.kind !== "stream") throw new Error("missing rotation Form");
        assert.equal(dictGet(wrapper.dict, "Subtype")?.kind, "name");
        resources = dictionary(dictGet(wrapper.dict, "Resources"));
        const transform = ["0 -1 1 0 0 220", "-1 0 0 -1 220 160", "0 1 -1 0 160 0"][i % 4];
        assert.equal(new TextDecoder().decode(page.getRawContentStream()), `q\n${transform} cm\n/QRot Do\n\nQ\n`);
      }
      const patterns = dictionary(dictGet(resources, "Pattern"));
      for (const name of ["P", "U", "S"] as const) assert.deepEqual(matrix(dictGet(patterns, name)), expected[name], `${name} page ${i}`);
      assert.equal(cos.resolve(dictGet(patterns, "Alias")), cos.resolve(dictGet(patterns, "P")));
      const forms = dictionary(dictGet(resources, "XObject"));
      for (const name of ["Own", "Inherited"]) {
        const form = dictionary(dictGet(forms, name));
        const originalResources = dictionary(dictGet(form, "Resources") ?? resources);
        const originalPatterns = dictionary(dictGet(originalResources, "Pattern"));
        assert.deepEqual(matrix(dictGet(originalPatterns, "P")), expected.P, `${name} must not rotate its pattern twice`);
        assert.deepEqual(matrix(dictGet(originalPatterns, "U")), expected.U);
        assert.equal(cos.resolve(dictGet(originalPatterns, "P")), cos.resolve(dictGet(patterns, "P")), "retain the shared pattern identity");
      }
      const original = originalDocument.getPage(i).renderToBitmap({ scale: 1 });
      const flattened = page.renderToBitmap({ scale: 1 });
      assert.deepEqual([flattened.width, flattened.height], [original.width, original.height]);
      assert.deepEqual(flattened.data, original.data, `page ${i} appearance`);
    }
    // A second flatten must not apply the matrix again.
    const files = new Map([["in.pdf", output]]);
    assert.equal((await runQpdfCli(["in.pdf", "--flatten-rotation", "out.pdf"], files)).exitCode, 0);
    const twice = PdfDocument.load(files.get("out.pdf")!);
    assert.deepEqual(twice.getPages().map(page => page.getRawContentStream()), result.getPages().map(page => page.getRawContentStream()));
  });
}

for (const limits of [{ maxOutputBytes: 512 }, { maxMemoryBytes: 65536 }]) {
  it(`leaves an existing output intact when pattern flattening exceeds ${Object.keys(limits)[0]}`, async () => {
    const fs = createMemoryFuseFileSystem(), sentinel = new TextEncoder().encode("keep existing output");
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", sentinel);
    try {
      const result = Promise.resolve(createQpdfCommand({ limits }).execute({ command: "qpdf", args: ["in.pdf", "--flatten-rotation", "out.pdf"],
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} } }));
      await assert.rejects(result, error => error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), sentinel);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  });
}
