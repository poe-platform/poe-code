import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

vi.mock("@poe-code/pdf-ast", () => import(new URL("../../pdf-ast/src/index.js", import.meta.url).href));

function references(nodes: readonly PdfCosNode[]) {
  return nodes.map(node => {
    if (node.kind !== "ref") throw new Error("Expected an indirect Filespec");
    return [node.objectNumber, node.generationNumber];
  });
}

async function run(mode: string, operands: string[], files: Map<string, Uint8Array>) {
  const args = ["in.pdf", "attach_files", ...operands, "output", "out.pdf"];
  if (mode === "api") return runPdftkCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
  const carrier = createCommandArguments(args); let stderr = "";
  const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  if (result.exitCode === 0) files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  return { ...result, stderr };
}

for (const mode of ["api", "command"]) {
  it.each([undefined, "Source", "Data", "Alternative", "Supplement", "Unspecified", "source", "Custom"])(`associates document attachments through ${mode}: %s`, async relationship => {
    for (const optionFiles of [false, true]) {
      const input = PdfDocument.create(); input.addPage();
      const payload = Uint8Array.of(0, 255, 42);
      const files = new Map([["in.pdf", input.save()], ["table.csv", payload], ["notes.txt", new TextEncoder().encode("notes")]]);
      if (optionFiles) for (const name of ["relation", relationship ?? "Unspecified"]) files.set(name, Uint8Array.of(99));
      const result = await run(mode, ["table.csv", "notes.txt", ...(relationship ? ["relation", relationship] : [])], files);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe(relationship === "Custom" ? "Warning: non-standard attachment relationship: Custom.\n" : "");
      const doc = PdfDocument.load(files.get("out.pdf")!), root = doc.cos.resolveDict(doc.cos.rootRef)!;
      const names = doc.cos.resolveDict(dictGet(root, "Names"))!, tree = doc.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
      const pairs = doc.cos.resolveArray(dictGet(tree, "Names"))!.items;
      expect(pairs).toHaveLength(4);
      expect(pairs.filter((_, i) => i % 2 === 0).map(node => node.kind === "string" ? decodePdfString(node) : undefined)).toEqual(["notes.txt", "table.csv"]);
      const af = doc.cos.resolveArray(dictGet(root, "AF"));
      expect(references(af?.items ?? [])).toEqual(references(pairs.filter((_, i) => i % 2 === 1)));
      for (let i = 0; i < pairs.length; i += 2) {
        const spec = doc.cos.resolveDict(pairs[i + 1])!;
        expect(dictGet(spec, "AFRelationship")).toMatchObject({ kind: "name", decoded: relationship === "source" ? "Source" : relationship ?? "Unspecified" });
        const filename = dictGet(spec, "F")!;
        const stream = doc.cos.resolve(dictGet(doc.cos.resolveDict(dictGet(spec, "EF"))!, "F"))!;
        if (filename.kind !== "string" || stream.kind !== "stream") throw new Error("Invalid attachment");
        expect(doc.cos.decodeStream(stream)).toEqual(files.get(decodePdfString(filename)));
      }
      expect(doc.getPage(0).getRawContentStream()).toEqual(input.getPage(0).getRawContentStream());
      expect(dictGet(doc.getPage(0).pageDict, "Annots")).toBeUndefined();
    }
  });

  it.each([false, true])(`preserves existing associations and colliding names through ${mode} (indirect=%s)`, async indirect => {
    const input = PdfDocument.create(); input.addPage(); const root = input.cos.resolveDict(input.cos.rootRef)!;
    const stream = input.cos.allocateObject(cosStream(Uint8Array.of(17), { dict: cosDict({ Type: cosName("EmbeddedFile") }) }));
    const spec = input.cos.allocateObject(cosDict({ F: cosString("table.csv"), EF: cosDict({ F: stream }), AFRelationship: cosName("Data") }));
    const other = input.cos.allocateObject(cosDict({ F: cosString("external.csv"), AFRelationship: cosName("Supplement") }));
    const af = cosArray([other, spec]); dictSet(root, "AF", indirect ? input.cos.allocateObject(af) : af);
    const tree = cosDict({ Kids: cosArray([input.cos.allocateObject(cosDict({ Names: cosArray([cosString("table.csv"), spec]) }))]) });
    dictSet(root, "Names", indirect ? input.cos.allocateObject(cosDict({ EmbeddedFiles: input.cos.allocateObject(tree) })) : cosDict({ EmbeddedFiles: tree }));
    const files = new Map([["in.pdf", input.save()], ["table.csv", Uint8Array.of(42)]]);
    expect((await run(mode, ["table.csv", "table.csv", "relation", "Source"], files)).exitCode).toBe(0);
    const output = PdfDocument.load(files.get("out.pdf")!), catalog = output.cos.resolveDict(output.cos.rootRef)!;
    const names = output.cos.resolveDict(dictGet(catalog, "Names"))!, embedded = output.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = output.cos.resolveArray(dictGet(embedded, "Names"))!.items;
    expect(pairs.filter((_, i) => i % 2 === 0).map(node => node.kind === "string" ? decodePdfString(node) : undefined)).toEqual(["table.csv", "table.csv-1", "table.csv-2"]);
    const associated = output.cos.resolveArray(dictGet(catalog, "AF"))!.items;
    expect(associated).toHaveLength(4);
    expect(references(associated.slice(1))).toEqual(references(pairs.filter((_, i) => i % 2 === 1)));
    expect(dictGet(output.cos.resolveDict(associated[0])!, "AFRelationship")).toMatchObject({ decoded: "Supplement" });
    expect(dictGet(output.cos.resolveDict(associated[1])!, "AFRelationship")).toMatchObject({ decoded: "Data" });
  });

  it(`keeps to_page attachments out of the catalog through ${mode}`, async () => {
    const input = PdfDocument.create(); input.addPage();
    const files = new Map([["in.pdf", input.save()], ["note.txt", Uint8Array.of(42)]]);
    expect((await run(mode, ["note.txt", "to_page", "1"], files)).exitCode).toBe(0);
    const doc = PdfDocument.load(files.get("out.pdf")!), root = doc.cos.resolveDict(doc.cos.rootRef)!;
    expect(dictGet(root, "AF")).toBeUndefined(); expect(dictGet(root, "Names")).toBeUndefined();
    const annots = doc.cos.resolveArray(dictGet(doc.getPage(0).pageDict, "Annots"))!;
    expect(annots.items).toHaveLength(1);
    const spec = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(annots.items[0])!, "FS"))!;
    expect(dictGet(spec, "AFRelationship")).toBeUndefined();
  });

  // PDFtk-java 3.3.3 rejects a missing value and any operands after the selector.
  it.each([["relation"], ["relation", "Source", "to_page", "1"], ["to_page", "1", "relation", "Source"], ["relation", "Source", "relation", "Data"], ["relation", "Source", "note.txt"]].map(options => ({ options })))(`rejects invalid attachment options through ${mode}: $options`, async ({ options }) => {
    const input = PdfDocument.create(); input.addPage();
    const files = new Map([["in.pdf", input.save()], ["note.txt", Uint8Array.of(42)]]);
    const result = await run(mode, ["note.txt", ...options], files);
    expect(result.exitCode).toBe(1); expect(result.stderr).toContain("Error:");
    expect(files.has("out.pdf")).toBe(false);
  });
}
