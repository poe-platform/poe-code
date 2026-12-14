import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, decodePdfString, dictGet, renderPdfPageToBitmap, type PdfCosNode } from "../packages/pdf-ast/src/index.js";
// Exercise the current producer before advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const input = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/edit/fixtures/article-threads.pdf", import.meta.url)));
const source = PdfDocument.load(input);
const selections = [undefined, "1,2,3", "3,2,1", "3,1", "2", "1", "3", "1-z,x1-z"];

function validate(output: Uint8Array, selected: number[]) {
  const doc = PdfDocument.load(output), pages = doc.getPages();
  assert.equal(pages.length, selected.length);
  const ref = (node: PdfCosNode | undefined) => { assert.equal(node?.kind, "ref"); return node && node.kind === "ref" ? node.objectNumber : -1; };
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  const threads = doc.cos.resolveArray(dictGet(catalog, "Threads"))?.items ?? [];
  const expected = [["Main", [1, 3]], ["Middle", [2]]] as const;
  const surviving = expected.map(([title, order]) => ({ title, order: order.filter(page => selected.includes(page)) })).filter(thread => thread.order.length);
  assert.equal(threads.length, surviving.length);
  const owners = new Map<number, number>();
  threads.forEach((threadRef, index) => {
    const thread = doc.cos.resolveDict(threadRef)!, { title, order } = surviving[index]!;
    const name = dictGet(doc.cos.resolveDict(dictGet(thread, "I"))!, "Title")!;
    assert.equal(name.kind === "string" && decodePdfString(name), title);
    const first = dictGet(thread, "F")!;
    let current = first;
    const beads: PdfCosNode[] = [];
    for (const page of order) {
      const bead = doc.cos.resolveDict(current)!;
      const id = ref(current);
      assert.ok(!owners.has(id), "each surviving bead occurs exactly once");
      owners.set(id, selected.indexOf(page));
      assert.equal(ref(dictGet(bead, "P")), pages[selected.indexOf(page)]!.ref.objectNumber);
      if (!beads.length || dictGet(bead, "T")) assert.equal(ref(dictGet(bead, "T")), ref(threadRef));
      assert.deepEqual(doc.cos.resolveArray(dictGet(bead, "R"))?.items.map(item => item.kind === "number" && item.value), [10, 40, 155, 75]);
      beads.push(current); current = dictGet(bead, "N")!;
    }
    assert.equal(ref(current), ref(first), "article closes after its surviving beads");
    beads.forEach((bead, at) => assert.equal(ref(dictGet(doc.cos.resolveDict(bead)!, "V")), ref(beads[(at + beads.length - 1) % beads.length])));
  });
  pages.forEach((page, index) => {
    const beads = doc.cos.resolveArray(dictGet(page.dict, "B"))!.items;
    assert.deepEqual(beads.map(ref), [...owners].filter(([, owner]) => owner === index).map(([id]) => id));
    const original = source.getPage(selected[index]! - 1);
    assert.deepEqual(page.getMediaBox(), original.getMediaBox());
    assert.equal(page.getRotation(), original.getRotation());
    assert.deepEqual(page.getRawContentStream(), original.getRawContentStream());
    assert.deepEqual(renderPdfPageToBitmap(doc.cos, index, { dpi: 18 }).data, renderPdfPageToBitmap(source.cos, selected[index]! - 1, { dpi: 18 }).data);
  });
}

for (const mode of ["sync", "buffered", "retained"]) for (const selection of selections) it(`prunes omitted article beads (${mode}, ${selection ?? "rewrite"})`, async () => {
  const args = ["in.pdf", ...(selection ? ["--pages", ".", selection, "--"] : []), "out.pdf"];
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  const selected = selection === "1-z,x1-z" ? [] : (selection ?? "1,2,3").split(",").map(Number);
  if (mode === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    try {
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
      assert.equal(result.exitCode, 0); validate(await readFuseFile(fs, "/out.pdf"), selected);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  } else {
    const files = new Map([["in.pdf", input]]);
    const result = await (mode === "sync" ? runQpdfCliSync(args, files, { memoryBudget }) : runQpdfCli(args, files, undefined, undefined, { memoryBudget }));
    assert.equal(result.exitCode, 0, result.stderr); validate(files.get("out.pdf")!, selected); assert.deepEqual(files.get("in.pdf"), input);
  }
  assert.equal(memoryBudget.liveBytes, 0);
});

for (const mode of ["sync", "buffered", "retained"]) it(`preserves destinations and configurable article-copy budgets (${mode})`, async () => {
  const args = ["in.pdf", "--pages", ".", "3", "--", "out.pdf"], seed = new TextEncoder().encode("KEEP");
  const limits = [{ maxMemoryBytes: 0 }, { maxMemoryBytes: 2048 }, ...(mode === "retained" ? [{ maxInputBytes: input.length - 1 }, { maxOutputBytes: 1 }] : [])];
  for (const limit of limits) {
    const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    if (mode === "retained") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", seed);
      try {
        await assert.rejects(() => createQpdfCommand({ limits: limit }).execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } }), /limit|memory/i);
        assert.deepEqual(await readFuseFile(fs, "/out.pdf"), seed); assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input], ["out.pdf", seed]]);
      await assert.rejects(async () => mode === "sync" ? runQpdfCliSync(args, files, { limits: limit, memoryBudget }) : runQpdfCli(args, files, undefined, undefined, { limits: limit, memoryBudget }), /memory/i);
      assert.deepEqual(files.get("out.pdf"), seed); assert.deepEqual(files.get("in.pdf"), input);
    }
    assert.equal(memoryBudget.liveBytes, 0);
  }
});
