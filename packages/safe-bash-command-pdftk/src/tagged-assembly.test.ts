import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, PdfRetainedDocument, PdfMemoryBudget, cosArray, cosNumber, cosString, cosRef, dictDelete, cosDict, cosName, dictGet, dictSet } from "@poe-code/pdf-ast";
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
  if (mode === "ids") {
    dictSet(paragraph, "ID", cosString("paragraph"));
    dictSet(root, "IDTree", cosDict({ Names: cosArray([cosString("paragraph"), children.items[0]!]) }));
  }
  if (mode === "missing-trees") {
    // SS-5 has dangling IDTree and ParentTree references. Native PDFtk still extracts page 5.
    dictSet(root, "IDTree", cosRef(9998)); dictSet(root, "ParentTree", cosRef(9999));
  }
  if (mode === "relationships") {
    dictSet(paragraph, "Ref", cosArray([children.items[1]!]));
    dictSet(paragraph, "NS", cosDict({ NS: cosString("https://example.com/structure") }));
    dictSet(paragraph, "AF", cosArray([]));
    dictSet(root, "Namespaces", cosArray([dictGet(paragraph, "NS")!]));
  }
  if (mode === "external-stream") dictSet(paragraph, "K", cosDict({ Type: cosName("MCR"), MCID: cosNumber(0), Stm: dictGet(document.getPage(0).dict, "Contents")! }));
  if (mode === "class-conflict") dictSet(root, "ClassMap", cosDict({ red: cosDict({ O: cosName("Layout"), Color: cosArray([0, 1, 0].map(value => cosNumber(value))) }) }));
  if (mode === "conflict") dictSet(root, "RoleMap", cosDict({ Custom: cosName("Span") }));
  if (mode === "broken") dictSet(root, "ParentTree", cosDict({ Nums: cosArray([cosNumber(0), cosArray([])]) }));
  if (mode === "cycle") dictSet(branch, "K", dictGet(root, "K")!);
  return document.save();
}
function assertAssembly(bytes: Uint8Array, expected: readonly string[]) {
  const document = PdfDocument.load(bytes), catalog = document.cos.resolveDict(document.cos.rootRef)!;
  // Recorded PDFtk 3.3.3 output for `pdftk ss-51.pdf cat 5 output page5.pdf`
  // retains page content/widgets but has neither a StructTreeRoot nor MarkInfo.
  expect(dictGet(catalog, "StructTreeRoot")).toBeUndefined();
  expect(dictGet(catalog, "MarkInfo")).toBeUndefined();
  expect(document.pageCount).toBe(expected.length);
  for (const [index, page] of document.getPages().entries()) {
    const number = expected[index]!.slice(-1);
    const contents = document.cos.resolve(dictGet(page.dict, "Contents"));
    expect(contents?.kind).toBe("stream");
    if (contents?.kind === "stream") expect(new TextDecoder().decode(document.cos.decodeStream(contents))).toContain(number === "1" ? "1 0 0 rg" : "0 0 1 rg");
    const annotations = document.cos.resolveArray(dictGet(page.dict, "Annots"))?.items ?? [];
    expect(annotations).toHaveLength(number === "1" ? 1 : 0);
    for (const annotation of annotations) expect(dictGet(document.cos.resolveDict(annotation)!, "Subtype")).toMatchObject({ kind: "name", decoded: "Link" });
  }
}
for (const retained of [false, true]) for (const [ranges, expected] of [
  [["cat"], ["A1", "A2"]],
  [["cat", "A1-2"], ["A1", "A2"]],
  [["cat", "A2-1"], ["A2", "A1"]],
  [["cat", "A2", "A1", "A1"], ["A2", "A1", "A1"]],
  [["cat", "A2"], ["A2"]],
  [["shuffle", "A1-2", "B1-2"], ["A1", "B1", "A2", "B2"]],
] as const) it(`assembles tagged pages ${ranges.join(" ")} retained=${retained}`, async () => {
  const first = input("A"), second = input("B"), args = [...(ranges.length === 1 ? ["a.pdf"] : ["A=a.pdf", "B=b.pdf"]), ...ranges, "output", "out.pdf"];
  if (!retained) {
    const files = new Map([["a.pdf", first], ["b.pdf", second]]);
    const result = await runPdftkCli(args, files); expect(result.exitCode, result.stderr).toBe(0);
    assertAssembly(files.get("out.pdf")!, expected); return;
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  try {
    await writeFuseFile(fs, "/a.pdf", first); await writeFuseFile(fs, "/b.pdf", second);
    const carrier = createCommandArguments(args); let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, stderr).toBe(0); assertAssembly(await readFuseFile(fs, "/out.pdf"), expected);
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(first); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});

for (const retained of [false, true]) for (const mode of ["ids", "missing-trees", "relationships", "external-stream", "conflict", "class-conflict", "broken", "cycle", "orphan", "duplicate-key", "memory", "cancel"]) it(`assembles ${mode} tags without weakening resource limits, retained=${retained}`, async () => {
  const first = input("A"), second = input("B", mode), keep = new TextEncoder().encode("KEEP");
  const args = ["A=a.pdf", "B=b.pdf", "shuffle", "A1-2", "B1-2", "output", "out.pdf"];
  const controller = new AbortController(), reason = new Error("cancel tagged assembly");
  if (!retained) {
    if (mode === "cancel") controller.abort(reason);
    const files = new Map([["a.pdf", first], ["b.pdf", second], ["out.pdf", keep]]);
    const result = runPdftkCli(args, files, controller.signal, mode === "memory" ? { limits: { maxMemoryBytes: 1024 } } : {});
    if (mode === "cancel" || mode === "memory") await expect(result).rejects.toThrow();
    else { const completed = await result; expect(completed.exitCode, completed.stderr).toBe(0); expect(completed.stderr).toBe(""); assertAssembly(files.get("out.pdf")!, ["A1", "B1", "A2", "B2"]); }
    if (mode === "cancel" || mode === "memory") expect(files.get("out.pdf")).toEqual(keep); expect(files.get("a.pdf")).toEqual(first); expect(files.get("b.pdf")).toEqual(second); return;
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const lookup = PdfRetainedDocument.prototype.lookup;
  const spy = vi.spyOn(PdfRetainedDocument.prototype, "lookup").mockImplementation(async function (this: PdfRetainedDocument, ...args) {
    const result = await lookup.apply(this, args);
    if (mode === "cancel") controller.abort(reason);
    return result;
  });
  const budget = new PdfMemoryBudget(mode === "memory" ? 1024 : 32 * 1024 * 1024);
  try {
    await writeFuseFile(fs, "/a.pdf", first); await writeFuseFile(fs, "/b.pdf", second); await writeFuseFile(fs, "/out.pdf", keep);
    const carrier = createCommandArguments(args); let stderr = "", writes = 0;
    const result = createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: controller.signal, memoryBudget: budget, stdin: (async function* () {})(), stdout: { async write() { writes++; } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    if (mode === "cancel" || mode === "memory") await expect(result).rejects.toThrow();
    else { expect((await result).exitCode, stderr).toBe(0); expect(stderr).toBe(""); assertAssembly(await readFuseFile(fs, "/out.pdf"), ["A1", "B1", "A2", "B2"]); }
    expect(writes).toBe(0); if (mode === "cancel" || mode === "memory") expect(await readFuseFile(fs, "/out.pdf")).toEqual(keep);
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(first); expect(await readFuseFile(fs, "/b.pdf")).toEqual(second);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(budget.liveBytes).toBe(0);
  } finally { spy.mockRestore(); budget.close(); await fs.destroy(); }
});
