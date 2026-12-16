import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet, decodePdfString, dictDelete, dictSet, cosArray, cosDict, cosName, cosNumber, cosString, cosNull, cosStream } from "../packages/pdf-ast/src/index.js";

// Exercise the source library before advancing consumers' published pins.
for (const name of ["qpdf", "pdftk", "pdfseparate"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${name}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const { createPdftkCommand, runPdftkCli, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");
const { createPdfseparateCommand, runPdfseparateCli } = await import("../packages/safe-bash-command-pdfseparate/src/index.js");
const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/media/xfa-empty-fields.pdf", import.meta.url)));
const diagnostic = "PDF page assembly with XFA forms is unsupported";

for (const [command, args] of [
  ["qpdf", ["in.pdf", "--pages", ".", "z-1", "--", "out.pdf"]],
  ["qpdf", ["in.pdf", "--pages", ".", "1", "--", "--replace-input"]],
  ["qpdf", ["in.pdf", "--split-pages", "out.pdf"]],
] as const) it(`refuses ${command} ${args.join(" ")} without publishing output`, async () => {
  // Remove unrelated tagging only for the split path, which independently refuses tags.
  const source = PdfDocument.load(input);
  if (args.some(option => option === "--split-pages")) dictDelete(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot");
  const bytes = args.some(option => option === "--split-pages") ? source.save() : input;
  const previous = new TextEncoder().encode("keep destination");
  const files = new Map([["in.pdf", bytes], ["out.pdf", previous]]);
  const result = await runQpdfCli([...args], files);
  expect(result.exitCode).not.toBe(0); expect(result.stderr).toContain(diagnostic);
  expect(result.stdoutBytes?.length ?? 0).toBe(0);
  expect(files).toEqual(new Map([["in.pdf", bytes], ["out.pdf", previous]]));

  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", bytes); await writeFuseFile(fs, "/out.pdf", previous);
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  let stderr = ""; const stdout: Uint8Array[] = [];
  const executed = await createQpdfCommand().execute({
    command, args: [...args], fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" },
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  expect(executed.exitCode).not.toBe(0); expect(stderr).toContain(diagnostic); expect(stdout).toEqual([]);
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(bytes); expect(await readFuseFile(fs, "/out.pdf")).toEqual(previous);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(memoryBudget.liveBytes).toBe(0);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.pdf", "scratch"]);
  await fs.destroy();
});

it("keeps ordinary XFA rewrites and rotations available", async () => {
  for (const options of [[], ["--rotate=+90:1"], ["--rotate=+270:1"]]) {
    const files = new Map([["in.pdf", input]]);
    const result = await runQpdfCli(["in.pdf", ...options, "out.pdf"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    const document = PdfDocument.load(files.get("out.pdf")!);
    const form = document.cos.resolveDict(dictGet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm"))!;
    expect(document.cos.resolveArray(dictGet(form, "Fields"))!.items).toEqual([]);
    expect(document.cos.resolveArray(dictGet(form, "XFA"))!.items.length).toBeGreaterThan(0);
  }
});

for (const run of [runQpdfCli, runPdftkCli]) it(`copies ordinary AcroForms with null XFA (${run.name})`, async () => {
  const source = PdfDocument.create(), page = source.addPage();
  const field = source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"),
    T: cosString("Name"), V: cosString("Ada"), P: page.ref, Rect: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) }));
  dictSet(page.dict, "Annots", cosArray([field]));
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), XFA: source.cos.allocateObject(cosNull()) }));
  const files = new Map([["in.pdf", source.save()]]);
  const result = await run(run === runQpdfCli ? ["in.pdf", "--pages", ".", "1", "--", "out.pdf"] : ["in.pdf", "cat", "1", "output", "out.pdf"], files);
  expect(result.exitCode, result.stderr).toBe(0);
  const output = PdfDocument.load(files.get("out.pdf")!), copied = output.getPage(0);
  const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
  const fields = output.cos.resolveArray(dictGet(form, "Fields"))!;
  expect(fields.items).toHaveLength(1);
  const reference = fields.items[0]!;
  expect(reference.kind).toBe("ref");
  if (reference.kind !== "ref") throw new Error("Expected indirect form field");
  expect(output.cos.resolveArray(dictGet(copied.dict, "Annots"))!.items).toMatchObject([{ kind: "ref", objectNumber: reference.objectNumber, generationNumber: reference.generationNumber }]);
  const widget = output.cos.resolveDict(fields.items[0])!;
  expect(dictGet(widget, "P")).toMatchObject({ kind: "ref", objectNumber: copied.ref.objectNumber, generationNumber: copied.ref.generationNumber });
  for (const [key, value] of [["T", "Name"], ["V", "Ada"]]) {
    const text = output.cos.resolve(dictGet(widget, key!)); expect(text?.kind).toBe("string");
    if (text?.kind === "string") expect(decodePdfString(text)).toBe(value);
  }
});

for (const run of [runQpdfCliSync]) it(`reports synchronous XFA refusal (${run.name})`, () => {
  const files = new Map([["in.pdf", input]]);
  const result = run(["in.pdf", "--pages", ".", "1", "--", "out.pdf"], files);
  expect(result.exitCode).not.toBe(0); expect(result.stderr).toContain(diagnostic);
  expect(files).toEqual(new Map([["in.pdf", input]]));
});

for (const retained of [false, true]) for (const liveXfa of [false, true]) it(`extracts static pages and retains XFA packets (retained=${retained}, XFA=${liveXfa})`, async () => {
  const source = PdfDocument.load(input);
  const form = source.cos.resolveDict(dictGet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm"))!;
  if (!liveXfa) dictSet(form, "XFA", source.cos.allocateObject(cosNull()));
  source.getPage(0).drawText("Static XFA page", { x: 10, y: 20 });
  const bytes = source.save(), files = new Map([["in.pdf", bytes]]);
  const args = ["in.pdf", "page-%d.pdf"];
  if (retained) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", bytes);
    let stderr = "", stdout = "";
    try {
      const result = await createPdfseparateCommand().execute({
        command: "pdfseparate", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(bytes);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "page-1.pdf", "scratch"]);
      files.set("page-1.pdf", await readFuseFile(fs, "/page-1.pdf"));
    } finally { await fs.destroy(); }
  } else {
    expect(await runPdfseparateCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect([...files.keys()]).toEqual(["in.pdf", "page-1.pdf"]);
    expect(files.get("in.pdf")).toEqual(bytes);
  }
  const output = PdfDocument.load(files.get("page-1.pdf")!);
  expect(output.pageCount).toBe(1);
  expect(output.getPage(0).getSize()).toEqual(source.getPage(0).getSize());
  expect(output.extractText()).toBe(source.extractText());
  const copied = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
  expect(copied).toBeDefined();
  expect(output.cos.resolveArray(dictGet(copied, "Fields"))!.items).toEqual([]);
  const xfa = output.cos.resolve(dictGet(copied, "XFA"));
  if (!liveXfa) expect(xfa?.kind).toBe("null");
  else {
    const original = source.cos.resolveArray(dictGet(form, "XFA"))!;
    expect(xfa?.kind).toBe("array");
    if (xfa?.kind !== "array") throw new Error("Expected XFA packets");
    expect(xfa.items).toHaveLength(original.items.length);
    for (let i = 0; i < original.items.length; i += 2) {
      const name = output.cos.resolve(xfa.items[i]), originalName = source.cos.resolve(original.items[i]);
      if (name?.kind !== "string" || originalName?.kind !== "string") throw new Error("Expected XFA packet name");
      expect(decodePdfString(name)).toBe(decodePdfString(originalName));
      const packet = output.cos.resolve(xfa.items[i + 1]), expected = source.cos.resolve(original.items[i + 1]);
      expect(packet?.kind).toBe("stream");
      if (packet?.kind !== "stream" || expected?.kind !== "stream") throw new Error("Expected XFA packet stream");
      expect(output.cos.decodeStream(packet)).toEqual(source.cos.decodeStream(expected));
    }
  }
});

// PDFtk's documented assembly contract omits XFA while retaining AcroForm fields:
// https://www.pdflabs.com/docs/pdftk-man-page/#dest-drop-xfa
for (const retained of [false, true]) for (const xfa of ["packets", "stream", "null"]) {
  for (const operation of ["cat", "shuffle", "drop_xfa", "burst"]) it(`handles ${xfa} XFA during ${operation} (retained=${retained})`, async () => {
    const source = PdfDocument.create(), page = source.addPage();
    page.drawText("First", { x: 10, y: 20 });
    const field = source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"),
      T: cosString("Name"), V: cosString("Ada"), P: page.ref, Rect: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) }));
    dictSet(page.dict, "Annots", cosArray([field]));
    const xml = new TextEncoder().encode('<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"/>');
    const packet = source.cos.allocateObject(cosStream(xml, { compress: false }));
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]),
      XFA: xfa === "null" ? source.cos.allocateObject(cosNull()) : xfa === "stream" ? packet : cosArray([cosString("template"), packet]) }));
    const second = PdfDocument.create(); second.addPage().drawText("Second", { x: 10, y: 20 });
    const firstBytes = source.save(), secondBytes = second.save();
    const output = operation === "burst" ? "page-1.pdf" : "out.pdf";
    const args = operation === "burst" ? ["in.pdf", "burst", "output", "page-%d.pdf"]
      : operation === "drop_xfa" ? ["in.pdf", "cat", "1", "output", output, "drop_xfa"]
      : ["A=in.pdf", "B=second.pdf", operation, "B1", "A1", "output", output];
    const files = new Map([["in.pdf", firstBytes], ["second.pdf", secondBytes]]);
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      let stdout = "", stderr = "";
      try {
        const result = await createPdftkCommand({ limits: { maxInputBytes: firstBytes.length + secondBytes.length } }).execute({
          command: "pdftk", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(firstBytes);
        expect(await readFuseFile(fs, "/second.pdf")).toEqual(secondBytes);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
          .toEqual(["in.pdf", "second.pdf", "scratch", output, ...(operation === "burst" ? ["doc_data.txt"] : [])].sort());
        files.set(output, await readFuseFile(fs, `/${output}`));
      } finally { await fs.destroy(); }
    } else {
      expect(await runPdftkCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(files.get("in.pdf")).toEqual(firstBytes); expect(files.get("second.pdf")).toEqual(secondBytes);
      expect([...files.keys()].sort()).toEqual(["in.pdf", "second.pdf", output, ...(operation === "burst" ? ["doc_data.txt"] : [])].sort());
    }
    const result = PdfDocument.load(files.get(output)!);
    expect(result.getPages().map(page => page.extractText().trim())).toEqual(operation === "cat" || operation === "shuffle" ? ["Second", "First\nAda"] : ["First\nAda"]);
    const form = result.cos.resolveDict(dictGet(result.cos.resolveDict(result.cos.rootRef)!, "AcroForm"))!;
    const fields = result.cos.resolveArray(dictGet(form, "Fields"))!;
    expect(fields.items).toHaveLength(1);
    const copied = result.cos.resolveDict(fields.items[0])!, value = dictGet(copied, "V");
    expect(value?.kind).toBe("string"); if (value?.kind === "string") expect(decodePdfString(value)).toBe("Ada");
    expect(dictGet(copied, "P")).toMatchObject({ kind: "ref", objectNumber: result.getPage(result.pageCount - 1).ref.objectNumber, generationNumber: 0 });
    if (operation !== "burst") expect(dictGet(form, "XFA")).toBeUndefined();
    else {
      const retainedXfa = result.cos.resolve(dictGet(form, "XFA"));
      if (xfa === "null") expect(retainedXfa?.kind).toBe("null");
      else {
        const stream = retainedXfa?.kind === "array" ? result.cos.resolve(retainedXfa.items[1]) : retainedXfa;
        expect(stream?.kind).toBe("stream"); if (stream?.kind === "stream") expect(result.cos.decodeStream(stream)).toEqual(xml);
      }
    }
  });
}

it("omits XFA from synchronous assembly with no traditional fields", () => {
  const source = PdfDocument.create(); source.addPage();
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: cosString("<xdp/>") }));
  const files = new Map([["in.pdf", source.save()]]);
  expect(runPdftkCliSync(["in.pdf", "cat", "1", "output", "out.pdf"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const output = PdfDocument.load(files.get("out.pdf")!);
  expect(output.pageCount).toBe(1);
  expect(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm")).toBeUndefined();
});
