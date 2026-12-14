import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "../packages/pdf-ast/src/index.js";

for (const command of ["qpdf", "pdftk"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${command}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createQpdfCommand } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const { createPdftkCommand } = await import("../packages/safe-bash-command-pdftk/src/index.js");

it.each(["qpdf", "pdftk"])("%s edits many pages within a configurable shared budget", async command => {
  const fs = createMemoryFuseFileSystem(), document = PdfDocument.create();
  for (let i = 0; i < 100; i++) document.addPage({ width: 64, height: 64 });
  const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  const args = command === "qpdf" ? ["in.pdf", "out.pdf"] : ["in.pdf", "output", "out.pdf"];
  const context = { command, args, fs, cwd: "/", env: {}, memoryBudget,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } };
  const create = command === "qpdf" ? createQpdfCommand : createPdftkCommand;
  try {
    await writeFuseFile(fs, "/in.pdf", document.save());
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    await expect(create({ limits: { maxMemoryBytes: 2048 } }).execute(context)).rejects.toThrow("working-memory");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf"))).toBe("KEEP");
    expect(memoryBudget.liveBytes).toBe(0);
    expect((await create({ limits: { maxMemoryBytes: memoryBudget.maxMemoryBytes } }).execute(context)).exitCode).toBe(0);
    expect(memoryBudget.liveBytes).toBe(0);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    expect(output.getPageCount()).toBe(100);
    expect(output.getPage(99).getSize()).toEqual({ width: 64, height: 64 });
  } finally { await fs.destroy(); }
});
