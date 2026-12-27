import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "../packages/pdf-ast/src/index.js";
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdfunite/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdfuniteCommand, runPdfuniteCli } = await import("../packages/safe-bash-command-pdfunite/src/index.js");

type Attachment = { key: string; filename: string; text: string };
const first = { key: "report-A", filename: "report.txt", text: "First" };
const second = { key: "report-B", filename: "report.txt", text: "Second" };
const sameKey = { key: "report-A", filename: "other.txt", text: "Other" };
const distinct = { key: "report-C", filename: "other.txt", text: "Other" };

function input(rows: Attachment[]) {
  const doc = PdfDocument.create(); doc.addPage([100, 100]);
  const pairs: PdfCosNode[] = [];
  for (const { key, filename, text } of rows) {
    const stream = doc.cos.allocateObject(cosStream(new TextEncoder().encode(text)));
    const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString(filename), UF: cosString(filename), EF: cosDict({ F: stream }) }));
    pairs.push(cosString(key), spec);
  }
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray(pairs) }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AF", cosArray(pairs.filter((_, index) => index % 2 === 1)));
  return doc.save();
}

const cases = [
  { name: "different keys sharing a filename", sources: [[first], [second]], expected: [first, second] },
  { name: "different keys in one source", sources: [[first, second]], expected: [first, second] },
  { name: "first value of a shared key", sources: [[first], [sameKey]], expected: [first] },
  { name: "one attachment", sources: [[first]], expected: [first] },
  { name: "distinct filenames", sources: [[first], [distinct]], expected: [first, distinct] },
  { name: "sorted keys across sources", sources: [[second], [first]], expected: [first, second] },
];

for (const retained of [false, true]) for (const { name, sources, expected } of cases) {
  it(`preserves ${name} (retained=${retained})`, async () => {
    const files = new Map(sources.map((rows, i) => [`input${i}.pdf`, input(rows)]));
    const args = [...files.keys(), "out.pdf"];
    let bytes: Uint8Array;
    if (retained) {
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
    const names = doc.cos.resolveDict(dictGet(catalog, "Names"))!;
    const tree = doc.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = doc.cos.resolveArray(dictGet(tree, "Names"))!.items;
    const rows: Attachment[] = [];
    function string(node: PdfCosNode | undefined) {
      expect(node?.kind).toBe("string");
      return node?.kind === "string" ? decodePdfString(node) : "";
    }
    for (let i = 0; i < pairs.length; i += 2) {
      const spec = doc.cos.resolveDict(pairs[i + 1])!;
      const ef = doc.cos.resolveDict(dictGet(spec, "EF"))!;
      const stream = doc.cos.resolve(dictGet(ef, "F"))!;
      expect(stream.kind).toBe("stream");
      const filename = string(dictGet(spec, "UF"));
      expect(string(dictGet(spec, "F"))).toBe(filename);
      rows.push({ key: string(pairs[i]), filename, text: stream.kind === "stream" ? new TextDecoder().decode(doc.cos.decodeStream(stream)) : "" });
    }
    expect(rows).toEqual(expected);
    expect(doc.pageCount).toBe(sources.length);
  });
}
