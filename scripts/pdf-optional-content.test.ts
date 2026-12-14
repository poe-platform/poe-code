import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, dictDelete, dictGet, dictSet, type PdfCosNode } from "../packages/pdf-ast/src/index.js";
for (const command of ["qpdf", "pdftk", "pdfunite"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${command}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");
const { createPdftkCommand, runPdftkCli, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");
const { createPdfuniteCommand, runPdfuniteCli } = await import("../packages/safe-bash-command-pdfunite/src/index.js");
const bodies: string[] = JSON.parse(readFileSync(new URL("../tests/fixtures/media/optional-content-merge.json", import.meta.url), "utf8"));
function fixture(state: string) {
  const doc = PdfDocument.load(new TextEncoder().encode(`%PDF-1.7\n${bodies.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`));
  const props = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "OCProperties"))!;
  const defaults = doc.cos.resolveDict(dictGet(props, "D"))!;
  if (state === "off" || state === "visible") {
    dictSet(defaults, "BaseState", cosName("OFF")); dictDelete(defaults, "OFF");
    if (state === "visible") dictSet(defaults, "ON", dictGet(props, "OCGs")!);
  } else if (state === "unsupported") dictSet(defaults, "AS", cosArray([cosDict({ Event: cosName("View"), Category: cosArray([cosName("View")]) })]));
  return doc.save();
}
const id = (node: PdfCosNode | undefined) => node?.kind === "ref" ? node.objectNumber : undefined;
const scenarios = [
  ["qpdf", ["a.pdf", "--pages", ".", "1", "b.pdf", "1", "--", "out.pdf"]],
  ["qpdf", ["--empty", "--pages", "a.pdf", "1", "b.pdf", "1", "--", "out.pdf"]],
  ["qpdf", ["a.pdf", "--pages", ".", "1", ".", "1", "--", "out.pdf"]],
  ["pdfunite", ["a.pdf", "b.pdf", "out.pdf"]],
  ["pdftk", ["a.pdf", "b.pdf", "cat", "output", "out.pdf"]],
  ["pdftk", ["a.pdf", "b.pdf", "shuffle", "output", "out.pdf"]],
  ["pdftk", ["a.pdf", "cat", "1", "1", "output", "out.pdf"]],
  ["pdftk", ["A=a.pdf", "B=b.pdf", "cat", "A1", "B1", "A1", "output", "out.pdf"]],
] as const;
for (const mode of ["sync", "buffered", "retained"]) for (const [command, args] of scenarios) for (const state of ["off", "visible", "unsupported"]) {
  if (command === "pdfunite" && mode === "sync") continue;
  if (!args.some(arg => arg === "b.pdf" || arg === "B=b.pdf") && state !== "off") continue;
  it(`optional content ${mode} ${command} ${args.join(" ")} ${state}`, async () => {
    const a = fixture("hidden"), b = fixture(state), keep = new TextEncoder().encode("KEEP"), files = new Map([["a.pdf", a], ["b.pdf", b], ["out.pdf", keep]]);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
    try {
      let stderr = "", exitCode: number;
      if (mode === "retained") {
        const factory = command === "qpdf" ? createQpdfCommand : command === "pdftk" ? createPdftkCommand : createPdfuniteCommand;
        const result = await factory().execute({ command, args, fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        exitCode = result.exitCode;
      } else {
        const result = command === "qpdf" ? mode === "sync" ? runQpdfCliSync(args, files, { memoryBudget }) : await runQpdfCli(args, files, undefined, undefined, { memoryBudget })
          : command === "pdftk" ? mode === "sync" ? runPdftkCliSync(args, files, undefined, { memoryBudget }) : await runPdftkCli(args, files, undefined, { memoryBudget })
            : await runPdfuniteCli(args, files, undefined, { memoryBudget });
        exitCode = result.exitCode; stderr = result.stderr;
      }
      const bytes = mode === "retained" ? await readFuseFile(fs, "/out.pdf") : files.get("out.pdf")!;
      if (state === "unsupported") { expect(exitCode).not.toBe(0); expect(bytes).toEqual(keep); }
      else {
        expect(exitCode, stderr).toBe(0);
        const doc = PdfDocument.load(bytes), props = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "OCProperties"))!;
        const groups = doc.cos.resolveArray(dictGet(props, "OCGs"))!.items.map(id);
        const shared = command === "pdftk" && !args.some(arg => arg === "b.pdf" || arg === "B=b.pdf");
        expect(groups).toHaveLength(shared ? 1 : 2);
        const defaults = doc.cos.resolveDict(dictGet(props, "D"))!;
        const off = doc.cos.resolveArray(dictGet(defaults, "OFF"))!.items.map(id);
        for (const [i, page] of doc.getPages().entries()) {
          const properties = doc.cos.resolveDict(dictGet(page.getResourcesDict(), "Properties"))!;
          const layer = id(dictGet(properties, "Layer"));
          expect(layer).toBe(groups[shared || (command === "pdftk" && i === 2) ? 0 : i]);
          expect(off.includes(layer)).toBe(!(state === "visible" && i === 1));
          const membership = doc.cos.resolveDict(dictGet(properties, "Membership"))!;
          expect(id(doc.cos.resolveArray(dictGet(membership, "VE"))!.items[1])).toBe(layer);
        }
      }
      expect(files.get("a.pdf")).toEqual(a); expect(await readFuseFile(fs, "/a.pdf")).toEqual(a);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(memoryBudget.liveBytes).toBe(0);
    } finally { memoryBudget.close(); await fs.destroy(); }
  });
}

for (const failure of ["memory", "output", "cancel"]) it(`optional-content merge ${failure} leaves files and backing intact`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const input = fixture("hidden"), keep = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/a.pdf", input); await writeFuseFile(fs, "/out.pdf", keep);
  const controller = new AbortController(), memoryBudget = new PdfMemoryBudget(failure === "memory" ? 0 : 64 * 1024 * 1024);
  if (failure === "cancel") controller.abort(new Error("cancel layer merge"));
  try {
    await expect(createPdfuniteCommand({ limits: failure === "output" ? { maxOutputBytes: 1 } : {} }).execute({
      command: "pdfunite", args: ["a.pdf", "a.pdf", "out.pdf"], fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    })).rejects.toThrow();
    expect(await readFuseFile(fs, "/out.pdf")).toEqual(keep);
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(input);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { memoryBudget.close(); await fs.destroy(); }
});
