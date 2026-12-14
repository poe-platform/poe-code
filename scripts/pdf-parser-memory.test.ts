import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, PdfRetainedDocument, cosArray, cosDict, cosStream, cosString, decodePdfString, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";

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


it.each([8, 16])("pdftk cat traverses %i source pages a constant number of times", async count => {
  const fs = createMemoryFuseFileSystem(), document = PdfDocument.create();
  for (let index = 0; index < count; index++) document.addPage({ width: 64 + index, height: 64 });
  await writeFuseFile(fs, "/in.pdf", document.save());
  const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  const walks = new Map<PdfRetainedDocument, number>(); let yielded = 0;
  const pages = PdfRetainedDocument.prototype.pages;
  const spy = vi.spyOn(PdfRetainedDocument.prototype, "pages").mockImplementation(async function* () {
    walks.set(this, (walks.get(this) ?? 0) + 1);
    for await (const page of pages.call(this)) { yielded++; yield page; }
  });
  try {
    const result = await createPdftkCommand().execute({ command: "pdftk", args: ["in.pdf", "cat", "end-1", "1", "output", "out.pdf"], fs, cwd: "/", env: {}, memoryBudget,
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0);
    expect(memoryBudget.liveBytes).toBe(0);
    expect(Math.max(...walks.values())).toBeLessThanOrEqual(2);
    expect(yielded).toBeLessThanOrEqual(6 * (count + 1));
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    expect(output.getPages().map(page => page.getSize().width)).toEqual([...Array.from({ length: count }, (_, index) => 64 + count - index - 1), 64]);
  } finally { spy.mockRestore(); await fs.destroy(); }
});


it("pdftk assembly sorts renamed attachment keys and keeps the last duplicate payload", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  for (const [path, rows] of [["/first.pdf", [["K1", "z.txt", "Z"], ["K2", "a.txt", "A"]]], ["/second.pdf", [["K3", "z.txt", "last Z"]]]] as const) {
    const document = PdfDocument.create(); document.addPage();
    const pairs = rows.flatMap(([key, filename, payload]) => {
      const embedded = document.cos.allocateObject(cosStream(new TextEncoder().encode(payload)));
      const spec = document.cos.allocateObject(cosDict({ F: cosString(filename), UF: cosString(filename), EF: cosDict({ F: embedded }) }));
      return [cosString(key), spec];
    });
    dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray(pairs) }) }));
    await writeFuseFile(fs, path, document.save());
  }
  try {
    const result = await createPdftkCommand().execute({ command: "pdftk", args: ["first.pdf", "second.pdf", "cat", "output", "out.pdf"], fs, cwd: "/", env: {}, memoryBudget,
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0); expect(memoryBudget.liveBytes).toBe(0);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    const names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"))!;
    const tree = output.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = output.cos.resolveArray(dictGet(tree, "Names"))!.items;
    expect(pairs.filter((_, index) => index % 2 === 0).map(key => key.kind === "string" && decodePdfString(key))).toEqual(["a.txt", "z.txt"]);
    for (const [index, filename, payload] of [[1, "a.txt", "A"], [3, "z.txt", "last Z"]] as const) {
      const spec = output.cos.resolveDict(pairs[index])!, name = dictGet(spec, "UF");
      expect(name?.kind === "string" && decodePdfString(name)).toBe(filename);
      const ef = output.cos.resolveDict(dictGet(spec, "EF"))!, stream = output.cos.resolve(dictGet(ef, "F"));
      expect(stream?.kind === "stream" && new TextDecoder().decode(output.cos.decodeStream(stream))).toBe(payload);
    }
  } finally { await fs.destroy(); }
});
