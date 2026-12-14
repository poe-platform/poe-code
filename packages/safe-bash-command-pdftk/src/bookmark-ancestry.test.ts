import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfRetainedDocument, cosArray, cosDict, cosName, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

const cases = JSON.parse(readFileSync(new URL("./fixtures/bookmark-selections.json", import.meta.url), "utf8")) as Array<{ selection: string; pages: string[]; bookmarks: Array<[string, number, number]> }>;

function input(name: string): Uint8Array {
  const doc = PdfDocument.create();
  for (let page = 1; page <= 3; page++) doc.addPage().drawText(`${name}${page}`, { x: 20, y: 30 });
  const root = doc.cos.allocateObject(cosDict({}));
  const nodes = ["root", "child", "grandchild", "sibling"].map((title, index) => doc.cos.allocateObject(cosDict({
    Title: cosString(`${name} ${title}`), Dest: cosArray([doc.getPage([0, 1, 2, 1][index]!).ref, cosName("Fit")]),
  })));
  for (const [index, parent] of [-1, 0, 1, 0].entries()) dictSet(doc.cos.resolveDict(nodes[index])!, "Parent", parent < 0 ? root : nodes[parent]!);
  for (const [parent, first, last] of [[root, nodes[0], nodes[0]], [nodes[0], nodes[1], nodes[3]], [nodes[1], nodes[2], nodes[2]]]) {
    dictSet(doc.cos.resolveDict(parent)!, "First", first!); dictSet(doc.cos.resolveDict(parent)!, "Last", last!);
  }
  dictSet(doc.cos.resolveDict(nodes[1])!, "Next", nodes[3]!);
  dictSet(doc.cos.resolveDict(nodes[3])!, "Prev", nodes[1]!);
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", root);
  return doc.save();
}

function inspect(bytes: Uint8Array) {
  const doc = PdfDocument.load(bytes), catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  const root = dictGet(catalog, "Outlines"), references = new Set<number>(), bookmarks: Array<[string, number, number]> = [];
  function visit(first: PdfCosNode | undefined, parent: PdfCosNode | undefined, parentIndex: number) {
    let reference = first;
    while (reference) {
      if (reference.kind !== "ref" || parent?.kind !== "ref") throw new Error("Expected outline reference");
      expect(references.has(reference.objectNumber)).toBe(false);
      references.add(reference.objectNumber);
      const node = doc.cos.resolveDict(reference)!, title = dictGet(node, "Title")!;
      expect(dictGet(node, "Parent")).toMatchObject({ kind: "ref", objectNumber: parent.objectNumber, generationNumber: parent.generationNumber });
      const destination = doc.cos.resolveArray(dictGet(node, "Dest"))!;
      const target = destination.items[0];
      const page = doc.getPages().findIndex(page => target?.kind === "ref" && page.ref.objectNumber === target.objectNumber && page.ref.generationNumber === target.generationNumber);
      expect(page).toBeGreaterThanOrEqual(0);
      const index = bookmarks.length;
      if (title.kind !== "string") throw new Error("Expected bookmark title");
      bookmarks.push([decodePdfString(title), parentIndex, page + 1]);
      visit(dictGet(node, "First"), reference, index);
      reference = dictGet(node, "Next");
    }
  }
  visit(dictGet(doc.cos.resolveDict(root)!, "First"), root, -1);
  return { pages: doc.getPages().map(page => page.extractText().trim()), bookmarks };
}

it.each(["command", "sync"])("preserves source ancestry and remaps destinations through %s", async mode => {
  const a = input("A"), b = input("B");
  for (const { selection, pages, bookmarks } of cases) {
    const args = ["A=a.pdf", "B=b.pdf", ...selection.split(" "), "output", "out.pdf"];
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand({ limits: { maxMemoryBytes: 64 * 1024 * 1024 } }).execute({
        command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect(result.exitCode, stderr).toBe(0);
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/a.pdf")).toEqual(a); expect(await readFuseFile(fs, "/b.pdf")).toEqual(b);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const files = new Map([["a.pdf", a], ["b.pdf", b]]);
      expect(runPdftkCliSync(args, files).exitCode).toBe(0);
      output = files.get("out.pdf")!;
      expect(files.get("a.pdf")).toEqual(a); expect(files.get("b.pdf")).toEqual(b);
    }
    expect(inspect(output), selection).toEqual({ pages, bookmarks });
  }
});

it("exposes the same bookmark preservation through the asynchronous SDK", async () => {
  const files = new Map([["a.pdf", input("A")], ["b.pdf", input("B")]]);
  expect((await runPdftkCli(["A=a.pdf", "B=b.pdf", "shuffle", "A", "B", "output", "out.pdf"], files)).exitCode).toBe(0);
  expect(inspect(files.get("out.pdf")!)).toEqual({ pages: cases[0]!.pages, bookmarks: cases[0]!.bookmarks });
});

it.each(["cancel", "memory"])("preserves inputs, destination and scratch cleanup after %s failure", async mode => {
  const a = input("A"), b = input("B"), sentinel = Uint8Array.of(7, 8, 9);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b); await writeFuseFile(fs, "/out.pdf", sentinel);
  const controller = new AbortController(), reason = new Error("cancel bookmark traversal");
  const original = PdfRetainedDocument.prototype.streamOutlineDetails;
  let visited = false;
  const spy = vi.spyOn(PdfRetainedDocument.prototype, "streamOutlineDetails").mockImplementation(async function* (this: PdfRetainedDocument) {
    for await (const bookmark of original.call(this)) {
      visited = true;
      if (mode === "cancel") controller.abort(reason);
      yield bookmark;
    }
  });
  const carrier = createCommandArguments(["A=a.pdf", "B=b.pdf", "shuffle", "A", "B", "output", "out.pdf"]);
  try {
    const execution = createPdftkCommand({ limits: { maxMemoryBytes: mode === "memory" ? 1 : 64 * 1024 * 1024 } }).execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: controller.signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (mode === "cancel") { await expect(execution).rejects.toBe(reason); expect(visited).toBe(true); }
    else await expect(execution).rejects.toMatchObject({ code: "E_LIMIT" });
  } finally { spy.mockRestore(); }
  expect(await readFuseFile(fs, "/a.pdf")).toEqual(a); expect(await readFuseFile(fs, "/b.pdf")).toEqual(b);
  expect(await readFuseFile(fs, "/out.pdf")).toEqual(sentinel);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
