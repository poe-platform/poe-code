import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet, type PdfCosRef } from "../packages/pdf-ast/src/index.js";

// Qualify the source library without advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/media/article-duplicates.pdf", import.meta.url)));

for (const mode of ["sync", "async", "retained"]) for (const selection of [
  [".", "1,3,1"], [".", "1-3,1-3"], [".", "3-1,3-1"], [".", "1-3", ".", "1-3"],
]) it(`owns repeated article beads through qpdf (${mode}, ${selection})`, async () => {
  const args = ["in.pdf", "--pages", ...selection, "--", "out.pdf"];
  let bytes: Uint8Array;
  if (mode === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const result = await createQpdfCommand().execute({ command: "qpdf", args, fs, cwd: "/", env: { TMPDIR: "/scratch" },
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { throw new Error("unexpected stdout"); } }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
    });
    expect(result.exitCode).toBe(0); bytes = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
  } else {
    const files = new Map([["in.pdf", input]]), result = await (mode === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    expect(result.exitCode, result.stderr).toBe(0); bytes = files.get("out.pdf")!;
  }
  const doc = PdfDocument.load(bytes), owned = new Set<number>(), reached = new Set<number>();
  for (const page of doc.getPages()) for (const ref of doc.cos.resolveArray(dictGet(page.dict, "B"))!.items as PdfCosRef[]) {
    expect(owned.has(ref.objectNumber)).toBe(false); owned.add(ref.objectNumber);
    expect(dictGet(doc.cos.resolveDict(ref)!, "P")).toMatchObject({ objectNumber: page.ref.objectNumber });
  }
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  for (const threadRef of doc.cos.resolveArray(dictGet(catalog, "Threads"))!.items as PdfCosRef[]) {
    const first = dictGet(doc.cos.resolveDict(threadRef)!, "F") as PdfCosRef;
    let current = first;
    do {
      expect(reached.has(current.objectNumber)).toBe(false); reached.add(current.objectNumber);
      const bead = doc.cos.resolveDict(current)!, next = dictGet(bead, "N") as PdfCosRef, previous = dictGet(bead, "V")!;
      expect(dictGet(doc.cos.resolveDict(next)!, "V")).toMatchObject({ objectNumber: current.objectNumber });
      expect(dictGet(doc.cos.resolveDict(previous)!, "N")).toMatchObject({ objectNumber: current.objectNumber });
      if (current === first || dictGet(bead, "T")) expect(dictGet(bead, "T")).toMatchObject({ objectNumber: threadRef.objectNumber });
      current = next;
    } while (current.objectNumber !== first.objectNumber);
  }
  expect([...owned].every(id => reached.has(id))).toBe(true);
});

for (const mode of ["sync", "async", "retained"]) for (const failure of ["memory", "output"]) {
  if (failure === "output" && mode !== "retained") continue;
  it(`rejects article copies within caller ${failure} allowance without changing files (${mode})`, async () => {
    const previous = new TextEncoder().encode("keep destination"), args = ["in.pdf", "--pages", ".", "1,3,1", "--", "out.pdf"];
    if (mode !== "retained") {
      const files = new Map([["in.pdf", input], ["out.pdf", previous]]);
      const options = { limits: { maxMemoryBytes: 1024 } };
      if (mode === "sync") expect(() => runQpdfCliSync(args, files, options)).toThrow(/memory/);
      else await expect(runQpdfCli(args, files, undefined, undefined, options)).rejects.toThrow(/memory/);
      expect(files).toEqual(new Map([["in.pdf", input], ["out.pdf", previous]]));
      return;
    }
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", previous);
    const budget = new PdfMemoryBudget(16 * 1024 * 1024);
    const execution = createQpdfCommand({ limits: failure === "memory" ? { maxMemoryBytes: 1024 } : { maxOutputBytes: 100 } }).execute({
      command: "qpdf", args, fs, memoryBudget: budget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { throw new Error("unexpected stdout"); } },
      stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
    });
    await expect(execution).rejects.toThrow(failure === "memory" ? /memory/ : /output/);
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(input); expect(await readFuseFile(fs, "/out.pdf")).toEqual(previous);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(budget.liveBytes).toBe(0);
    budget.close(); await fs.destroy();
  });
}
