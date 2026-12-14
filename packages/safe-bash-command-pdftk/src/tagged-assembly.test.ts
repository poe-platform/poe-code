import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, PdfRetainedDocument, PdfMemoryBudget, cosArray, cosNumber, cosString, dictDelete, serializeCosNodeBytes, cosDict, cosName, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createPdftkCommand, runPdftkCli } from "./index.js";

const bodies: string[] = JSON.parse(readFileSync(new URL("../../../tests/fixtures/media/tagged-duplicates.json", import.meta.url), "utf8"));
function input(label: string, mode = "valid") {
  const document = PdfDocument.load(new TextEncoder().encode(`%PDF-1.7\n${bodies.map((body, index) => `${index + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`));
  const root = document.cos.resolveDict(dictGet(document.cos.resolveDict(document.cos.rootRef)!, "StructTreeRoot"))!;
  dictSet(root, "RoleMap", cosDict({ Custom: cosName("P") }));
  const branch = document.cos.resolveDict(document.cos.resolveArray(dictGet(root, "K"))!.items[0])!;
  dictSet(branch, "S", cosName(label));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Lang", cosString("en"));
  dictSet(root, "ClassMap", cosDict({ red: cosDict({ O: cosName("Layout"), Color: cosArray([1, 0, 0].map(value => cosNumber(value))) }) }));
  const branchRef = document.cos.resolveArray(dictGet(root, "K"))!.items[0]!;
  const children = document.cos.resolveArray(dictGet(branch, "K"))!;
  const section = document.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("Sect"), P: branchRef, Pg: document.getPage(0).ref, K: children }));
  for (const child of children.items) dictSet(document.cos.resolveDict(child)!, "P", section);
  const paragraph = document.cos.resolveDict(children.items[0])!;
  dictSet(paragraph, "S", cosName("Custom")); dictSet(paragraph, "C", cosName("red"));
  const link = document.cos.resolveDict(children.items[2])!;
  dictDelete(link, "Pg"); dictDelete(document.cos.resolveDict(dictGet(link, "K"))!, "Pg");
  dictSet(branch, "K", cosArray([section]));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "MarkInfo", cosDict({ Marked: { kind: "boolean", value: true }, UserProperties: { kind: "boolean", value: label === "B" } }));
  if (mode === "orphan") dictDelete(document.cos.resolveDict(document.cos.rootRef)!, "StructTreeRoot");
  if (mode === "duplicate-key") dictSet(root, "ParentTree", cosDict({ Nums: cosArray([cosNumber(0), cosArray([children.items[0]!]), cosNumber(1), cosArray([children.items[1]!]), cosNumber(2), children.items[2]!, cosNumber(0), cosArray([children.items[0]!])]) }));
  if (mode === "ids") dictSet(root, "IDTree", cosDict({}));
  if (mode === "conflict") dictSet(root, "RoleMap", cosDict({ Custom: cosName("Span") }));
  if (mode === "broken") dictSet(root, "ParentTree", cosDict({ Nums: cosArray([cosNumber(0), cosArray([])]) }));
  if (mode === "cycle") dictSet(branch, "K", dictGet(root, "K")!);
  return document.save();
}
function assertStructure(bytes: Uint8Array, expected: readonly string[]) {
  const document = PdfDocument.load(bytes), catalog = document.cos.resolveDict(document.cos.rootRef)!;
  const rootRef = dictGet(catalog, "StructTreeRoot"), root = document.cos.resolveDict(rootRef);
  expect(root, "tag tree must survive assembly").toBeDefined();
  expect(dictGet(document.cos.resolveDict(dictGet(root!, "RoleMap"))!, "Custom")).toMatchObject({ kind: "name", decoded: "P" });
  expect(dictGet(document.cos.resolveDict(dictGet(catalog, "MarkInfo"))!, "UserProperties")).toMatchObject({ kind: "boolean", value: expected.some(page => page.startsWith("B")) });
  expect(dictGet(document.cos.resolveDict(dictGet(root!, "ClassMap"))!, "red")).toBeDefined();
  const identity = (node: PdfCosNode | undefined) => node ? serializeCosNodeBytes(node).toString() : "undefined";
  const parents = new Map<number, PdfCosNode>();
  function numberTree(node: PdfCosNode) {
    const value = document.cos.resolveDict(node)!;
    const nums = document.cos.resolveArray(dictGet(value, "Nums"))?.items ?? [];
    for (let i = 0; i < nums.length; i += 2) {
      const key = nums[i]!; if (key.kind !== "number") throw new Error("parent key");
      expect(parents.has(key.value)).toBe(false); parents.set(key.value, nums[i + 1]!);
    }
    for (const child of document.cos.resolveArray(dictGet(value, "Kids"))?.items ?? []) numberTree(child);
  }
  numberTree(dictGet(root!, "ParentTree")!);
  const reached: string[] = [];
  function walk(node: PdfCosNode, parent: PdfCosNode) {
    const value = document.cos.resolve(node);
    if (value?.kind === "array") { for (const child of value.items) walk(child, parent); }
    else if (value?.kind === "dict" && dictGet(value, "S")) {
      expect(identity(dictGet(value, "P"))).toBe(identity(parent)); reached.push(identity(node));
      walk(dictGet(value, "K")!, node);
    }
  }
  walk(dictGet(root!, "K")!, rootRef!);
  const keys: number[] = [];
  expect(document.pageCount).toBe(expected.length);
  for (const [index, page] of document.getPages().entries()) {
    const key = dictGet(page.dict, "StructParents"); if (key?.kind !== "number") throw new Error("page key");
    keys.push(key.value);
    const leafRef = document.cos.resolveArray(parents.get(key.value))!.items[0]!;
    expect(reached).toContain(identity(leafRef));
    const leaf = document.cos.resolveDict(leafRef)!;
    expect(identity(dictGet(leaf, "Pg"))).toBe(identity(page.ref));
    const section = document.cos.resolveDict(dictGet(leaf, "P"))!;
    expect(dictGet(section, "S")).toMatchObject({ decoded: "Sect" });
    const ancestor = document.cos.resolveDict(dictGet(section, "P"))!;
    expect(dictGet(ancestor, "Lang")).toMatchObject({ kind: "string" });
    expect(dictGet(ancestor, "S")).toMatchObject({ kind: "name", decoded: expected[index]!.slice(0, 1) });
    const kid = document.cos.resolve(dictGet(leaf, "K"));
    if (kid?.kind === "dict") expect(identity(dictGet(kid, "Pg"))).toBe(identity(page.ref));
    const annots = document.cos.resolveArray(dictGet(page.dict, "Annots"))?.items ?? [];
    expect(annots).toHaveLength(expected[index]!.endsWith("1") ? 1 : 0);
    for (const ref of annots) {
      const annotation = document.cos.resolveDict(ref)!, key = dictGet(annotation, "StructParent");
      if (key?.kind !== "number") throw new Error("annotation key");
      keys.push(key.value);
      const linkRef = parents.get(key.value)!; expect(reached).toContain(identity(linkRef));
      const link = document.cos.resolveDict(linkRef)!, objr = document.cos.resolveDict(dictGet(link, "K"))!;
      expect(identity(dictGet(objr, "Obj"))).toBe(identity(ref)); expect(identity(dictGet(objr, "Pg"))).toBe(identity(page.ref));
      expect(identity(dictGet(annotation, "P"))).toBe(identity(page.ref));
    }
  }
  expect(new Set(keys).size).toBe(keys.length);
  expect([...parents.keys()].sort((a, b) => a - b)).toEqual(keys.sort((a, b) => a - b));
  const occurrences = new Map<string, number>(), groups = new Map<string, number>();
  for (const page of expected) { const count = (occurrences.get(page) ?? 0) + 1; occurrences.set(page, count); groups.set(page[0]!, Math.max(groups.get(page[0]!) ?? 0, count)); }
  expect(reached.length).toBe(expected.length + expected.filter(page => page.endsWith("1")).length + [...groups.values()].reduce((sum, count) => sum + count * 2, 0));
}
for (const retained of [false, true]) for (const [ranges, expected] of [
  [["cat"], ["A1", "A2"]],
  [["cat", "A1-2"], ["A1", "A2"]],
  [["cat", "A2-1"], ["A2", "A1"]],
  [["cat", "A2", "A1", "A1"], ["A2", "A1", "A1"]],
  [["cat", "A2"], ["A2"]],
  [["shuffle", "A1-2", "B1-2"], ["A1", "B1", "A2", "B2"]],
] as const) it(`preserves tag relationships ${ranges.join(" ")} retained=${retained}`, async () => {
  const first = input("A"), second = input("B"), args = [...(ranges.length === 1 ? ["a.pdf"] : ["A=a.pdf", "B=b.pdf"]), ...ranges, "output", "out.pdf"];
  if (!retained) {
    const files = new Map([["a.pdf", first], ["b.pdf", second]]);
    const result = await runPdftkCli(args, files); expect(result.exitCode, result.stderr).toBe(0);
    assertStructure(files.get("out.pdf")!, expected); return;
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  try {
    await writeFuseFile(fs, "/a.pdf", first); await writeFuseFile(fs, "/b.pdf", second);
    const carrier = createCommandArguments(args); let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, stderr).toBe(0); assertStructure(await readFuseFile(fs, "/out.pdf"), expected);
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(first); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});

for (const retained of [false, true]) for (const mode of ["ids", "conflict", "broken", "cycle", "orphan", "duplicate-key", "memory", "cancel"]) it(`keeps input/output intact after ${mode}, retained=${retained}`, async () => {
  const first = input("A"), second = input("B", mode), keep = new TextEncoder().encode("KEEP");
  const args = ["A=a.pdf", "B=b.pdf", "shuffle", "A1-2", "B1-2", "output", "out.pdf"];
  const controller = new AbortController(), reason = new Error("cancel tagged assembly");
  if (!retained) {
    if (mode === "cancel") controller.abort(reason);
    const files = new Map([["a.pdf", first], ["b.pdf", second], ["out.pdf", keep]]);
    const result = runPdftkCli(args, files, controller.signal, mode === "memory" ? { limits: { maxMemoryBytes: 1024 } } : {});
    if (mode === "cancel" || mode === "memory") await expect(result).rejects.toThrow();
    else { const failed = await result; expect(failed.exitCode).toBe(1); expect(failed.stderr).toContain("Cannot preserve PDFtk tagged structure"); expect(failed.stdoutBytes).toBeUndefined(); }
    expect(files.get("out.pdf")).toEqual(keep); expect(files.get("a.pdf")).toEqual(first); expect(files.get("b.pdf")).toEqual(second); return;
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const lookup = PdfRetainedDocument.prototype.lookup;
  const spy = vi.spyOn(PdfRetainedDocument.prototype, "lookup").mockImplementation(async function (this: PdfRetainedDocument, ...args) {
    const result = await lookup.apply(this, args), type = result?.value.kind === "dict" ? dictGet(result.value, "Type") : undefined;
    if (mode === "cancel" && type?.kind === "name" && type.decoded === "StructTreeRoot") controller.abort(reason);
    return result;
  });
  const budget = new PdfMemoryBudget(mode === "memory" ? 1024 : 32 * 1024 * 1024);
  try {
    await writeFuseFile(fs, "/a.pdf", first); await writeFuseFile(fs, "/b.pdf", second); await writeFuseFile(fs, "/out.pdf", keep);
    const carrier = createCommandArguments(args); let stderr = "", writes = 0;
    const result = createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: controller.signal, memoryBudget: budget, stdin: (async function* () {})(), stdout: { async write() { writes++; } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    if (mode === "cancel" || mode === "memory") await expect(result).rejects.toThrow();
    else { expect((await result).exitCode).toBe(1); expect(stderr).toContain("Cannot preserve PDFtk tagged structure"); }
    expect(writes).toBe(0); expect(await readFuseFile(fs, "/out.pdf")).toEqual(keep);
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(first); expect(await readFuseFile(fs, "/b.pdf")).toEqual(second);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(budget.liveBytes).toBe(0);
  } finally { spy.mockRestore(); budget.close(); await fs.destroy(); }
});
