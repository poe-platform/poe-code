import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet, decodePdfString, dictDelete, dictSet, cosArray, cosDict, cosName, cosNumber, cosString, cosNull } from "../packages/pdf-ast/src/index.js";

// Exercise the source library before advancing consumers' published pins.
for (const name of ["qpdf", "pdftk"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${name}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const { createPdftkCommand, runPdftkCli, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");
const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/media/xfa-empty-fields.pdf", import.meta.url)));
const diagnostic = "PDF page assembly with XFA forms is unsupported";

for (const [command, args] of [
  ["qpdf", ["in.pdf", "--pages", ".", "z-1", "--", "out.pdf"]],
  ["qpdf", ["in.pdf", "--pages", ".", "1", "--", "--replace-input"]],
  ["qpdf", ["in.pdf", "--split-pages", "out.pdf"]],
  ["pdftk", ["in.pdf", "cat", "1", "output", "out.pdf"]],
  ["pdftk", ["in.pdf", "shuffle", "1", "output", "out.pdf"]],
] as const) it(`refuses ${command} ${args.join(" ")} without publishing output`, async () => {
  // Remove unrelated tagging only for the split path, which independently refuses tags.
  const source = PdfDocument.load(input);
  if (args.some(option => option === "--split-pages")) dictDelete(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot");
  const bytes = args.some(option => option === "--split-pages") ? source.save() : input;
  const previous = new TextEncoder().encode("keep destination");
  const files = new Map([["in.pdf", bytes], ["out.pdf", previous]]);
  const result = await (command === "qpdf" ? runQpdfCli : runPdftkCli)([...args], files);
  expect(result.exitCode).not.toBe(0); expect(result.stderr).toContain(diagnostic);
  expect(result.stdoutBytes?.length ?? 0).toBe(0);
  expect(files).toEqual(new Map([["in.pdf", bytes], ["out.pdf", previous]]));

  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", bytes); await writeFuseFile(fs, "/out.pdf", previous);
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  let stderr = ""; const stdout: Uint8Array[] = [];
  const executed = await (command === "qpdf" ? createQpdfCommand() : createPdftkCommand()).execute({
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

for (const run of [runQpdfCliSync, runPdftkCliSync]) it(`reports synchronous XFA refusal (${run.name})`, () => {
  const files = new Map([["in.pdf", input]]);
  const result = run(run === runQpdfCliSync ? ["in.pdf", "--pages", ".", "1", "--", "out.pdf"] : ["in.pdf", "cat", "1", "output", "out.pdf"], files);
  expect(result.exitCode).not.toBe(0); expect(result.stderr).toContain(diagnostic);
  expect(files).toEqual(new Map([["in.pdf", input]]));
});
