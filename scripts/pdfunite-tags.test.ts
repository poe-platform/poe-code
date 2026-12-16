import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, PdfMutableObjectStore, cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, cosString, dictGet, dictSet, type PdfCosNode } from "../packages/pdf-ast/src/index.js";

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdfunite/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdfuniteCommand, runPdfuniteCli } = await import("../packages/safe-bash-command-pdfunite/src/index.js");
const objects: string[] = JSON.parse(readFileSync(new URL("../tests/fixtures/media/tagged-duplicates.json", import.meta.url), "utf8"));
function fixture() {
  const doc = PdfDocument.load(new TextEncoder().encode(`%PDF-1.7\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`));
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  dictSet(catalog, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ P: cosString("report"), S: cosName("D") })]) }));
  const attachment = doc.cos.allocateObject(cosStream(new TextEncoder().encode("payload")));
  dictSet(catalog, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("data.txt"), cosDict({ F: cosString("data.txt"), EF: cosDict({ F: attachment }) })]) }) }));
  return doc;
}
for (const mode of ["retained", "buffered"]) for (const failure of ["", "IDTree", "missing-page", "detached-annotation", "orphan-parent", "cyclic-tree", "stream", "output", "input", "objects", "pages", "memory", "cancel"]) {
  if (mode === "buffered" && failure === "memory") continue;
  it(`pdfunite tags ${mode} ${failure || "success"} preserves input/output integrity`, async () => {
    const source = fixture(), root = source.cos.resolveDict(dictGet(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot"))!;
    if (failure === "IDTree") dictSet(root, "IDTree", cosDict({ Names: cosArray([]) }));
    if (failure === "missing-page") dictSet(source.cos.resolveDict(cosRef(10))!, "Pg", cosRef(999));
    if (failure === "detached-annotation") {
      const annot = source.cos.allocateObject(source.cos.resolveDict(cosRef(7))!);
      dictSet(source.cos.resolveDict(dictGet(source.cos.resolveDict(cosRef(12))!, "K"))!, "Obj", annot);
    }
    if (failure === "orphan-parent") dictSet(root, "K", cosArray([]));
    if (failure === "cyclic-tree") dictSet(root, "K", source.cos.allocateObject(cosArray([cosRef(8)])));
    if (failure === "stream") dictSet(source.cos.resolveDict(dictGet(source.cos.resolveDict(cosRef(11))!, "K"))!, "Stm", cosRef(6));
    const input = source.save(), previous = new TextEncoder().encode("KEEP"), files = new Map([["in.pdf", input], ["out.pdf", previous]]);
    const limits = failure === "output" ? { maxOutputBytes: 1 } : failure === "input" ? { maxInputBytes: 1 } : failure === "objects" ? { maxObjects: 1 } : failure === "pages" ? { maxPages: 1 } : {};
    const controller = new AbortController(), fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", previous);
    const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
    let stderr = "", releasePressure: (() => void) | undefined; const stdout: Uint8Array[] = [];
    const get = PdfMutableObjectStore.prototype.get;
    const spy = vi.spyOn(PdfMutableObjectStore.prototype, "get").mockImplementation(async function (this: PdfMutableObjectStore, ...args) {
      const result = await get.apply(this, args), type = result?.value.kind === "dict" && dictGet(result.value, "Type");
      if (failure === "memory" && !releasePressure && type && type.kind === "name" && type.decoded === "Page") releasePressure = memoryBudget.reserve(memoryBudget.maxMemoryBytes - memoryBudget.liveBytes);
      if (failure === "cancel" && type && type.kind === "name" && type.decoded === "Page") controller.abort(new Error("cancel page merge"));
      return result;
    });
    if (failure === "cancel" && mode === "buffered") controller.abort(new Error("cancel page merge"));
    const args = ["in.pdf", "in.pdf", "out.pdf"];
    const rejected = ["input", "output", "objects", "pages", "memory", "cancel"].includes(failure);
    try {
      const run = () => mode === "buffered" ? runPdfuniteCli(args, files, controller.signal, { limits }) : createPdfuniteCommand({ limits }).execute({
        command: "pdfunite", args, fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: controller.signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (rejected) await expect(run()).rejects.toThrow(failure === "cancel" ? /cancel page merge/ : /limit|memory/i);
      else {
        const result = await run(); if ("stderr" in result) stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
      }
      releasePressure?.();
      const bytes = mode === "buffered" ? files.get("out.pdf")! : await readFuseFile(fs, "/out.pdf");
      if (rejected) expect(bytes).toEqual(previous);
      else {
        const output = PdfDocument.load(bytes), catalog = output.cos.resolveDict(output.cos.rootRef)!;
        expect(output.pageCount).toBe(4);
        expect(dictGet(catalog, "StructTreeRoot")).toBeUndefined();
        const nums: PdfCosNode[] = [];
        function labels(node: PdfCosNode) { const dict = output.cos.resolveDict(node)!; nums.push(...(output.cos.resolveArray(dictGet(dict, "Nums"))?.items ?? [])); for (const kid of output.cos.resolveArray(dictGet(dict, "Kids"))?.items ?? []) labels(kid); }
        labels(dictGet(catalog, "PageLabels")!); expect(nums.filter((_, i) => i % 2 === 0)).toMatchObject([{ value: 0 }, { value: 2 }]);
        const names = output.cos.resolveDict(dictGet(catalog, "Names"))!, embedded = output.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
        const pairs = output.cos.resolveArray(dictGet(embedded, "Names"))!.items; expect(pairs).toHaveLength(2);
        const spec = output.cos.resolveDict(pairs[1])!, ef = output.cos.resolveDict(dictGet(spec, "EF"))!, stream = output.cos.resolve(dictGet(ef, "F"))!;
        expect(stream.kind).toBe("stream"); if (stream.kind === "stream") expect(new TextDecoder().decode(output.cos.decodeStream(stream))).toBe("payload");
      }
      expect(files.get("in.pdf")).toEqual(input); expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(stdout).toEqual([]); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(memoryBudget.liveBytes).toBe(0);
    } finally { spy.mockRestore(); releasePressure?.(); memoryBudget.close(); await fs.destroy(); }
  });
}

for (const mode of ["retained", "buffered"]) it(`preserves report content and its named link while omitting tags (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/media/tagged-merge.pdf", import.meta.url)));
  const files = new Map([["in.pdf", input]]), fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const args = ["in.pdf", "in.pdf", "out.pdf"];
  const result = mode === "buffered" ? await runPdfuniteCli(args, files) : await createPdfuniteCommand().execute({ command: "pdfunite", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  const output = PdfDocument.load(mode === "buffered" ? files.get("out.pdf")! : await readFuseFile(fs, "/out.pdf"));
  expect(output.getPages().map(page => page.extractText().trim())).toEqual(["FIRST", "SECOND", "FIRST", "SECOND"]);
  const catalog = output.cos.resolveDict(output.cos.rootRef)!;
  expect(dictGet(catalog, "StructTreeRoot")).toBeUndefined();
  for (const pageIndex of [0, 2]) {
    const page = output.getPage(pageIndex), annotRef = output.cos.resolveArray(dictGet(page.dict, "Annots"))!.items[0]!;
    const annot = output.cos.resolveDict(annotRef)!, action = output.cos.resolveDict(dictGet(annot, "A"))!, dest = output.cos.resolveArray(dictGet(action, "D"))!;
    expect(dest.items[0]).toMatchObject({ kind: "ref", objectNumber: output.getPage(pageIndex + 1).ref.objectNumber });
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});
