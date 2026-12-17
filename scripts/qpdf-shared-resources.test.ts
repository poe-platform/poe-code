import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet } from "../packages/pdf-ast/src/index.js";

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");

for (const fixture of ["shared", "category", "separate", "nested"]) {
  for (const route of ["retained", "buffered"] as const) for (const mode of ["yes", "auto", "no", "selection"]) {
    it(`${route}: ${mode} preserves painted Forms with ${fixture} resources`, async () => {
      const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/shared-resources/${fixture}.pdf`, import.meta.url)));
      const before = input.slice(), budget = new PdfMemoryBudget(64 * 1024 * 1024);
      const args = ["in.pdf", `--remove-unreferenced-resources=${mode === "selection" ? "yes" : mode}`,
        ...(mode === "selection" ? ["--pages", ".", "1,2,1", "--"] : []), "out.pdf"];
      let output: Uint8Array;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
          const errors: Uint8Array[] = [];
          const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            memoryBudget: budget, signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          output = await readFuseFile(fs, "/out.pdf");
          assert.deepEqual(await readFuseFile(fs, "/in.pdf"), before);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } finally { await fs.destroy(); }
      } else {
        const files = new Map([["in.pdf", input]]);
        const result = await runQpdfCli(args, files, undefined, undefined, { memoryBudget: budget });
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get("out.pdf")!;
        assert.deepEqual(files.get("in.pdf"), before);
      }
      assert.equal(budget.liveBytes, 0);
      const document = PdfDocument.load(output), order = mode === "selection" ? ["A", "B", "A"] : ["A", "B"];
      assert.equal(document.pageCount, order.length);
      for (const [index, name] of order.entries()) {
        const page = document.getPage(index);
        assert.equal(new TextDecoder().decode(page.getRawContentStream()), `/${name} Do\n`);
        const category = document.cos.resolveDict(dictGet(page.getResourcesDict(), "XObject"));
        assert.ok(category, "page XObjects must remain reachable");
        let form = document.cos.resolve(dictGet(category, name));
        assert.equal(form?.kind, "stream", `/${name} must resolve`);
        if (form?.kind !== "stream") throw new Error("Missing Form");
        if (fixture === "nested") {
          assert.equal(new TextDecoder().decode(document.cos.decodeStream(form)), "/Inner Do\n");
          const resources = document.cos.resolveDict(dictGet(form.dict, "Resources"))!;
          const inner = document.cos.resolveDict(dictGet(resources, "XObject"))!;
          form = document.cos.resolve(dictGet(inner, "Inner"));
          assert.equal(form?.kind, "stream");
          if (form?.kind !== "stream") throw new Error("Missing inner Form");
        }
        assert.equal(new TextDecoder().decode(document.cos.decodeStream(form)), name === "A"
          ? "1 0 0 rg 15 20 65 70 re f\n" : "0 0 1 rg 95 35 55 35 re f\n");
        const bitmap = page.renderToBitmap({ dpi: 72 });
        assert.equal(bitmap.width, 180); assert.equal(bitmap.height, 120);
        let colored = 0;
        for (let offset = 0; offset < bitmap.data.length; offset += 4) {
          const pixel = bitmap.data.subarray(offset, offset + 4);
          if (pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255) continue;
          assert.deepEqual([...pixel], name === "A" ? [255, 0, 0, 255] : [0, 0, 255, 255]);
          colored++;
        }
        assert.equal(colored, name === "A" ? 4550 : 1925, "the original painted rectangle survives");
      }
    });
  }
}

for (const route of ["retained", "async", "sync"] as const) it(`${route}: refused pruning preserves input and destination`, async () => {
  const input = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/fixtures/shared-resources/shared.pdf", import.meta.url)));
  const before = input.slice(), keep = new TextEncoder().encode("KEEP"), memoryBudget = new PdfMemoryBudget(0);
  const args = ["in.pdf", "--remove-unreferenced-resources=yes", "out.pdf"];
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", keep);
      await assert.rejects(async () => createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        memoryBudget, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} } }), /working-memory/);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), before);
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), keep);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  } else {
    const files = new Map([["in.pdf", input], ["out.pdf", keep]]);
    await assert.rejects(async () => route === "sync" ? runQpdfCliSync(args, files, { memoryBudget }) : runQpdfCli(args, files, undefined, undefined, { memoryBudget }), /working-memory/);
    assert.deepEqual(files, new Map([["in.pdf", before], ["out.pdf", keep]]));
  }
  assert.equal(memoryBudget.liveBytes, 0);
});

for (const fixture of ["clean", "parent-missing", "parent-dangling", "parent-wrong-branch"]) {
  for (const mode of [undefined, "yes", "no"] as const) it(`selection recovers ${fixture} ancestry with pruning ${mode ?? "default"}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/parent-recovery/${fixture}.pdf`, import.meta.url)));
    const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024), fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
      const errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf",
        args: ["in.pdf", ...(mode ? [`--remove-unreferenced-resources=${mode}`] : []), "--pages", ".", "2,1", "--", "out.pdf"],
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      const document = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(document.getPages().map(page => page.extractText()), ["PAGE 2", "PAGE 1"]);
      for (const page of document.getPages()) {
        assert.deepEqual(page.getMediaBox(), [0, 0, 240, 180]);
        assert.deepEqual(page.getCropBox(), [0, 0, 240, 180]);
        assert.equal(page.getRotation(), 0);
        const fonts = document.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"))!;
        const font = document.cos.resolveDict(dictGet(fonts, "F1"))!;
        const name = dictGet(font, "BaseFont");
        assert.equal(name?.kind === "name" ? name.decoded : undefined, "Helvetica");
      }
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      assert.equal(memoryBudget.liveBytes, 0);
    } finally { await fs.destroy(); }
  });
}
