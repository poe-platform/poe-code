import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosRef, cosString, dictDelete, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import fixtures from "./fixtures/terminal-widgets.json" with { type: "json" };
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

for (const route of ["command", "async", "sync"]) it.each(["empty", "missing", "widgetless", "linked"] as const)(`checks page widget links before filling (%s, ${route})`, async mode => {
  let input: Uint8Array = Uint8Array.from(fixtures[mode === "linked" ? "linked" : "empty"], c => c.charCodeAt(0));
  if (mode === "missing" || mode === "widgetless") {
    const doc = PdfDocument.load(input);
    dictDelete(mode === "missing" ? doc.cos.resolveDict(cosRef(8))! : doc.getPage(0).pageDict, mode === "missing" ? "Kids" : "Annots");
    input = doc.save();
  }
  const data = new TextEncoder().encode(fixtures.data), keep = new TextEncoder().encode("KEEP");
  const args = ["in.pdf", "fill_form", "data.fdf", "output", "out.pdf"];
  const budget = new PdfMemoryBudget(64 * 1024 * 1024);
  const files = new Map([["in.pdf", input], ["data.fdf", data], ["out.pdf", keep]]);
  let output: Uint8Array, exitCode: number, stderr = "";
  if (route === "command") {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch");
      for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
      const carrier = createCommandArguments(args);
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget: budget,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      exitCode = result.exitCode;
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseFile(fs, "/data.fdf")).toEqual(data);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  } else {
    const result = await (route === "sync" ? runPdftkCliSync : runPdftkCli)(args, files, undefined, { memoryBudget: budget });
    ({ exitCode, stderr } = result); output = files.get("out.pdf")!;
    expect(files.get("in.pdf")).toEqual(input); expect(files.get("data.fdf")).toEqual(data);
  }
  expect(budget.liveBytes).toBe(0); budget.close();
  if (mode === "empty" || mode === "missing") {
    expect(exitCode).toBe(1); expect(stderr).toContain("invalid PDF form");
    expect(output).toEqual(keep);
  } else {
    expect(exitCode, stderr).toBe(0);
    const filled = PdfDocument.load(output);
    const field = filled.cos.resolveDict(cosRef(8))!, widget = filled.cos.resolveDict(cosRef(10))!;
    if (mode === "widgetless") {
      expect(dictGet(field, "V")).toMatchObject({ kind: "string", bytes: cosString("NEW").bytes });
      return;
    }
    expect(dictGet(field, "V")).toMatchObject({ kind: "string", bytes: cosString("NEW").bytes });
    expect(dictGet(field, "Kids")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: 10, generationNumber: 0 }] });
    expect(dictGet(widget, "Parent")).toMatchObject({ kind: "ref", objectNumber: 8, generationNumber: 0 });
    expect(dictGet(filled.getPage(0).pageDict, "Annots")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: 10, generationNumber: 0 }] });
    const ap = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(widget, "AP"))!, "N"));
    expect(ap?.kind).toBe("stream");
    if (ap?.kind === "stream") expect(new TextDecoder().decode(ap.rawBytes)).toContain("(NEW)");
    expect(filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe("NEW");
    expect(dictGet(filled.cos.resolveDict(cosRef(11))!, "NeedAppearances")).toMatchObject({ kind: "boolean", value: false });
  }
});
