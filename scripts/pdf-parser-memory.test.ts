import { findPackageJSON } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfMemoryBudget, PdfRetainedDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";

for (const command of ["qpdf", "pdftk"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${command}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createQpdfCommand } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const { createPdftkCommand, runPdftkCli, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");

it.each([32, 256])("qpdf count-only recovery preserves %i unused dictionaries and page contents", async count => {
  const damaged = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/recovery-memory-${count}.pdf`, import.meta.url)));
  const intact = damaged.slice(), text = new TextDecoder("latin1").decode(damaged);
  const offset = text.lastIndexOf("startxref\n") + 10;
  intact.set(new TextEncoder().encode(String(Number(text.slice(offset, text.indexOf("\n", offset))) - 1)), offset);
  for (const [input, expectedStatus] of [[intact, 0], [damaged, 3]] as const) {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/keep", new TextEncoder().encode("KEEP"));
    let stdout = "", stderr = "";
    const revisions: number[] = [], pages = PdfRetainedDocument.prototype.pages;
    const spy = vi.spyOn(PdfRetainedDocument.prototype, "pages").mockImplementation(function () {
      revisions.push(this.crossReference.revisionCount);
      return pages.call(this);
    });
    try {
      const result = await createQpdfCommand().execute({ command: "qpdf", args: ["--show-npages", "input.pdf"],
        fs, cwd: "/", env: { TMPDIR: "/scratch" }, memoryBudget, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode).toBe(expectedStatus);
      expect(stdout).toBe("1\n");
      if (expectedStatus === 3) expect(stderr).toContain("WARNING: input.pdf: Damaged cross-reference data; reconstructing cross-reference table\n");
      else expect(stderr).toBe("");
      expect(revisions[0]).toBe(expectedStatus === 3 ? 0 : 1);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
      expect(new TextDecoder().decode(await readFuseFile(fs, "/keep"))).toBe("KEEP");
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget });
      const document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch", memoryBudget }, { recovery: "repair" });
      try {
        let pageCount = 0;
        for await (const page of document.pages()) {
          pageCount++;
          expect((await page.attributes()).mediaBox).toEqual([0, 0, 200, 160]);
          let content = "";
          for await (const bytes of page.streamContents()) content += new TextDecoder().decode(bytes);
          expect(content).toBe("1 0 0 rg 20 30 50 40 re f\n0 0 1 rg 100 80 60 30 re f\n");
        }
        expect(pageCount).toBe(1);
      } finally { await document.close(); await source.close(); }
      expect(memoryBudget.liveBytes).toBe(0);
    } finally { spy.mockRestore(); await fs.destroy(); }
  }
});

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

it.each(["command", "async", "sync"])("fills rich fields with plain XFDF and preserves failed destinations (%s)", async route => {
  const document = PdfDocument.create(), page = document.addPage([200, 60]);
  const field = document.cos.allocateObject(cosDict({
    FT: cosName("Tx"), T: cosString("value"), V: cosString("OLD"),
    RV: cosString('<body xmlns="http://www.w3.org/1999/xhtml"><p>OLD</p></body>'), Ff: cosNumber(1 << 25),
    Subtype: cosName("Widget"), Rect: cosArray([10, 10, 190, 40].map(v => cosNumber(v))),
  }));
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  const input = document.save(), sentinel = new TextEncoder().encode("KEEP");
  const data = new TextEncoder().encode('<xfdf><fields><field name="value"><value>A &amp; B &lt; C</value></field></fields></xfdf>');
  const files = new Map([["in.pdf", input], ["data", data], ["out.pdf", sentinel]]);
  const args = ["in.pdf", "fill_form", "data", "output", "out.pdf"];
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  async function run(maxMemoryBytes: number) {
    const limits = { maxMemoryBytes };
    if (route === "sync") return runPdftkCliSync(args, files, undefined, { limits, memoryBudget });
    if (route === "async") return runPdftkCli(args, files, undefined, { limits, memoryBudget });
    return createPdftkCommand({ limits, memoryBudget }).execute({ command: "pdftk", args,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  }
  try {
    await expect(run(1024)).rejects.toThrow(/memory/i);
    expect(files.get("out.pdf")).toEqual(sentinel);
    expect(await readFuseFile(fs, "/out.pdf")).toEqual(sentinel);
    expect(memoryBudget.liveBytes).toBe(0);
    expect((await run(16 * 1024 * 1024)).exitCode).toBe(0);
    const output = route === "command" ? await readFuseFile(fs, "/out.pdf") : files.get("out.pdf")!;
    const saved = PdfDocument.load(output), actual = saved.cos.resolveDict(field)!;
    expect(dictGet(actual, "V")).toMatchObject({ kind: "string", bytes: cosString("A & B < C").bytes });
    expect(dictGet(actual, "RV")).toBeUndefined();
    expect(dictGet(actual, "Ff")).toMatchObject({ kind: "number", value: 1 << 25 });
    expect(dictGet(actual, "AP")).toBeDefined();
    expect(files.get("in.pdf")).toEqual(input);
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { await fs.destroy(); }
});
