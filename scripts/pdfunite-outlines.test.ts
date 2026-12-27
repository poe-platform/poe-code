import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet, type PdfCosRef } from "../packages/pdf-ast/src/index.js";
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdfunite/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdfuniteCommand, runPdfuniteCli } = await import("../packages/safe-bash-command-pdfunite/src/index.js");

function input(label: string, styled: boolean) {
  const doc = PdfDocument.create();
  for (let i = 0; i < 4; i++) doc.addPage([100, 100]);
  const root = doc.cos.allocateObject(cosDict({ Type: cosName("Outlines") }));
  const nodes = ["root", "child Δ", "grandchild 日本語", "second child", "second root"].map((title, i) => {
    const value = cosDict({ Title: cosString(`${label} ${title}`), Dest: cosArray([doc.getPage([2, 3, 0, 1, 0][i]!).ref, cosName("XYZ"), { kind: "null" }, cosNumber(20), cosNumber(1.25)]) });
    return { value, ref: doc.cos.allocateObject(value) };
  });
  const link = (parent: PdfCosRef, children: number[], count: number) => {
    const value = doc.cos.resolveDict(parent)!;
    dictSet(value, "First", nodes[children[0]!]!.ref); dictSet(value, "Last", nodes[children.at(-1)!]!.ref); dictSet(value, "Count", cosNumber(count));
    children.forEach((index, i) => {
      const node = nodes[index]!; dictSet(node.value, "Parent", parent);
      if (i) dictSet(node.value, "Prev", nodes[children[i - 1]!]!.ref);
      if (i + 1 < children.length) dictSet(node.value, "Next", nodes[children[i + 1]!]!.ref);
    });
  };
  link(root, [0, 4], 5); link(nodes[0]!.ref, [1, 3], 3); link(nodes[1]!.ref, [2], 1);
  if (styled) {
    // Closed descendants do not contribute to their parent's visible count.
    dictSet(doc.cos.resolveDict(root)!, "Count", cosNumber(2));
    dictSet(nodes[0]!.value, "Count", doc.cos.allocateObject(cosNumber(-2)));
    dictSet(nodes[1]!.value, "Count", cosNumber(-1));
    for (const [index, flags, color] of [[0, 3, [1, 0, 0]], [1, 1, [0, 0, 1]], [2, 0, [0, 0, 0]], [4, 2, [0, 1, 0]]] as const) {
      dictSet(nodes[index]!.value, "F", index === 0 ? cosNumber(flags) : doc.cos.allocateObject(cosNumber(flags)));
      const rgb = cosArray(color.map(value => index === 0 ? cosNumber(value) : doc.cos.allocateObject(cosNumber(value))));
      dictSet(nodes[index]!.value, "C", index === 0 ? rgb : doc.cos.allocateObject(rgb));
    }
  }
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", root);
  return doc.save();
}

for (const mode of ["retained", "async"]) for (const styled of [false, true]) for (const labels of [["A"], ["A", "B"], ["B", "A"], ["A", "A"]]) {
  it(`${mode} preserves bookmark trees, styles=${styled} and page offsets for ${labels.join(" + ")}`, async () => {
    const files = new Map([...["A", "B"].map(label => [`${label}.pdf`, input(label, styled && label === "A")] as const)]);
    const args = [...labels.map(label => `${label}.pdf`), "out.pdf"];
    let bytes: Uint8Array;
    if (mode === "retained") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      for (const [path, data] of files) await writeFuseFile(fs, `/${path}`, data);
      const result = await createPdfuniteCommand().execute({ command: "pdfunite", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
      expect(result.exitCode).toBe(0); bytes = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      for (const [path, data] of files) expect(await readFuseFile(fs, `/${path}`)).toEqual(data);
    } else {
      expect((await runPdfuniteCli(args, files)).exitCode).toBe(0); bytes = files.get("out.pdf")!;
    }
    const doc = PdfDocument.load(bytes), catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    const root = dictGet(catalog, "Outlines") as PdfCosRef;
    const rows: { title: string; level: number; page: number }[] = [];
    const seen = new Set<number>();
    function walk(parent: PdfCosRef, level: number): number {
      const owner = doc.cos.resolveDict(parent)!;
      let current = dictGet(owner, "First"), previous: PdfCosRef | undefined, count = 0;
      while (current) {
        expect(current.kind).toBe("ref"); const ref = current as PdfCosRef;
        expect(seen.has(ref.objectNumber)).toBe(false); seen.add(ref.objectNumber);
        const item = doc.cos.resolveDict(ref)!;
        expect(dictGet(item, "Parent")).toMatchObject({ kind: "ref", objectNumber: parent.objectNumber, generationNumber: parent.generationNumber });
        if (previous) expect(dictGet(item, "Prev")).toMatchObject({ kind: "ref", objectNumber: previous.objectNumber, generationNumber: 0 });
        else expect(dictGet(item, "Prev")).toBeUndefined();
        const title = dictGet(item, "Title")!; expect(title.kind).toBe("string");
        const dest = doc.cos.resolveArray(dictGet(item, "Dest"))!;
        expect(dest.items.slice(1)).toMatchObject([{ kind: "name", decoded: "XYZ" }, { kind: "null" }, { kind: "number", value: 20 }, { kind: "number", value: 1.25 }]);
        const text = title.kind === "string" ? decodePdfString(title) : "";
        const styles: Record<string, { flags: number; color: number[] }> = {
          "A root": { flags: 3, color: [1, 0, 0] },
          "A child Δ": { flags: 1, color: [0, 0, 1] },
          "A grandchild 日本語": { flags: 0, color: [0, 0, 0] },
          "A second root": { flags: 2, color: [0, 1, 0] },
        };
        const style = styled ? styles[text] : undefined;
        if (style) {
          expect(doc.cos.resolve(dictGet(item, "F"))).toMatchObject({ kind: "number", value: style.flags });
          expect(doc.cos.resolveArray(dictGet(item, "C"))!.items.map(node => doc.cos.resolve(node))).toMatchObject(style.color.map(value => ({ kind: "number", value })));
        } else {
          expect(dictGet(item, "F")).toBeUndefined(); expect(dictGet(item, "C")).toBeUndefined();
        }
        rows.push({ title: text, level, page: doc.getPages().findIndex(page => page.ref.objectNumber === (dest.items[0] as PdfCosRef).objectNumber) + 1 });
        const children = walk(ref, level + 1);
        const collapsed = styled && ["A root", "A child Δ"].includes(text);
        if (children) expect(dictGet(item, "Count")).toMatchObject({ kind: "number", value: collapsed ? -children : children });
        else expect(dictGet(item, "Count")).toBeUndefined();
        count += 1 + (collapsed ? 0 : children); previous = ref; current = dictGet(item, "Next");
      }
      if (previous) expect(dictGet(owner, "Last")).toMatchObject({ kind: "ref", objectNumber: previous.objectNumber, generationNumber: 0 });
      else expect(dictGet(owner, "Last")).toBeUndefined();
      return count;
    }
    const visible = labels.reduce((count, label) => count + (styled && label === "A" ? 2 : 5), 0);
    expect(walk(root, 1)).toBe(visible);
    expect(dictGet(doc.cos.resolveDict(root)!, "Count")).toMatchObject({ kind: "number", value: visible });
    expect(rows).toEqual(labels.flatMap((label, offset) => [
      { title: `${label} root`, level: 1, page: offset * 4 + 3 },
      { title: `${label} child Δ`, level: 2, page: offset * 4 + 4 },
      { title: `${label} grandchild 日本語`, level: 3, page: offset * 4 + 1 },
      { title: `${label} second child`, level: 2, page: offset * 4 + 2 },
      { title: `${label} second root`, level: 1, page: offset * 4 + 1 },
    ]));
    expect(doc.pageCount).toBe(labels.length * 4);
  });
}
