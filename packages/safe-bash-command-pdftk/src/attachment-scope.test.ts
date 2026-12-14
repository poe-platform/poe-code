import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

const payload = Uint8Array.of(0, 255, 1, 128, 10, 13, 0, 42);

function input() {
  const doc = PdfDocument.create(); doc.addPage(); const page = doc.addPage();
  const stream = doc.cos.allocateObject(cosStream(payload));
  const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString("page.bin"), EF: cosDict({ F: stream }) }));
  dictSet(page.pageDict, "Annots", cosArray([doc.cos.allocateObject(cosDict({
    Type: cosName("Annot"), Subtype: cosName("FileAttachment"), P: page.ref,
    Rect: cosArray([20, 20, 40, 40].map(value => cosNumber(value))), FS: spec,
  }))]));
  dictSet(page.pageDict, "AF", cosArray([spec]));
  return doc.save();
}

it.each([
  { selection: [], owners: [false, true] },
  { selection: ["1"], owners: [false] },
  { selection: ["2-1"], owners: [true, false] },
  { selection: ["2", "2"], owners: [true, true] },
])("preserves page attachment scope for $selection", async ({ selection, owners }) => {
  const bytes = input(), args = ["in.pdf", "cat", ...selection, "output", "out.pdf"];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", bytes);
  const carrier = createCommandArguments(args);
  const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  const outputs = [await readFuseFile(fs, "/out.pdf")];
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  for (const run of [runPdftkCli, runPdftkCliSync]) {
    const files = new Map([["in.pdf", bytes]]);
    expect((await run(args, files)).exitCode).toBe(0);
    outputs.push(files.get("out.pdf")!);
  }
  for (const output of outputs) {
    const doc = PdfDocument.load(output), catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    const names = doc.cos.resolveDict(dictGet(catalog, "Names"));
    expect(names && dictGet(names, "EmbeddedFiles")).toBeUndefined();
    expect(dictGet(catalog, "AF")).toBeUndefined();
    expect(doc.pageCount).toBe(owners.length);
    for (const [index, owns] of owners.entries()) {
      const page = doc.getPage(index), annots = doc.cos.resolveArray(dictGet(page.pageDict, "Annots"));
      expect(annots?.items.length ?? 0).toBe(owns ? 1 : 0);
      const associated = doc.cos.resolveArray(dictGet(page.pageDict, "AF"));
      expect(associated?.items.length ?? 0).toBe(owns ? 1 : 0);
      if (!owns) continue;
      const annotation = doc.cos.resolveDict(annots!.items[0])!;
      expect(dictGet(annotation, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber, generationNumber: page.ref.generationNumber });
      for (const ref of [dictGet(annotation, "FS"), associated!.items[0]]) {
        const spec = doc.cos.resolveDict(ref)!;
        const ef = doc.cos.resolveDict(dictGet(spec, "EF"))!;
        const stream = doc.cos.resolve(dictGet(ef, "F"));
        expect(stream?.kind).toBe("stream");
        if (stream?.kind === "stream") expect(doc.cos.decodeStream(stream)).toEqual(payload);
      }
    }
    const extracted = new Map([["out.pdf", output]]);
    expect((await runPdftkCli(["out.pdf", "unpack_files"], extracted)).exitCode).toBe(0);
    expect(extracted.get("page.bin")).toEqual(owners.includes(true) ? payload : undefined);
  }
});

it("merges only document attachments with last-input-wins names and raw Unicode ordering", async () => {
  const files = new Map([["in.pdf", input()], ["page.bin", Uint8Array.of(7)], ["é.bin", new Uint8Array()], ["€.bin", payload]]);
  expect((await runPdftkCli(["in.pdf", "attach_files", "page.bin", "é.bin", "€.bin", "output", "a.pdf"], files)).exitCode).toBe(0);
  files.set("page.bin", Uint8Array.of(9));
  expect((await runPdftkCli(["in.pdf", "attach_files", "page.bin", "output", "b.pdf"], files)).exitCode).toBe(0);
  const args = ["A=a.pdf", "B=b.pdf", "cat", "A1", "B1", "output", "out.pdf"];
  const outputs: Uint8Array[] = [];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
  const carrier = createCommandArguments(args);
  const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  outputs.push(await readFuseFile(fs, "/out.pdf"));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  for (const run of [runPdftkCli, runPdftkCliSync]) {
    expect((await run(args, files)).exitCode).toBe(0);
    outputs.push(files.get("out.pdf")!);
  }
  for (const output of outputs) {
    const doc = PdfDocument.load(output);
    const names = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names"))!;
    const tree = doc.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = doc.cos.resolveArray(dictGet(tree, "Names"))!.items;
    expect(pairs.filter((_, i) => i % 2 === 0).map(node => node.kind === "string" && decodePdfString(node))).toEqual(["page.bin", "€.bin", "é.bin"]);
    const extracted = new Map([["out.pdf", output]]);
    await runPdftkCli(["out.pdf", "unpack_files"], extracted);
    expect(extracted.get("page.bin")).toEqual(Uint8Array.of(9));
    expect(extracted.get("é.bin")).toEqual(new Uint8Array());
    expect(extracted.get("€.bin")).toEqual(payload);
  }
});
