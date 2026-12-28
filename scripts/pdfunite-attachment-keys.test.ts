import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "../packages/pdf-ast/src/index.js";
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdfunite/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdfuniteCommand, runPdfuniteCli } = await import("../packages/safe-bash-command-pdfunite/src/index.js");

type Attachment = { key: string; filename: string | null | undefined; unicodeFilename: string | null | undefined; text: string };
const first = { key: "report-A", filename: "report.txt", unicodeFilename: "report.txt", text: "First" };
const second = { key: "report-B", filename: "report.txt", unicodeFilename: "report.txt", text: "Second" };
const sameKey = { key: "report-A", filename: "other.txt", unicodeFilename: "other.txt", text: "Other" };
const distinct = { key: "report-C", filename: "other.txt", unicodeFilename: "other.txt", text: "Other" };

function input(rows: Attachment[], indirect: boolean) {
  const doc = PdfDocument.create(); doc.addPage([100, 100]);
  const pairs: PdfCosNode[] = [];
  for (const { key, filename, unicodeFilename, text } of rows) {
    const stream = doc.cos.allocateObject(cosStream(new TextEncoder().encode(text)));
    const fields: Record<string, PdfCosNode> = { Type: cosName("Filespec"), Desc: cosString(`Description ${text}`), EF: cosDict({ F: stream }) };
    if (filename !== undefined) fields.F = filename === null ? { kind: "null" } : cosString(filename);
    if (unicodeFilename !== undefined) fields.UF = unicodeFilename === null ? { kind: "null" } : cosString(unicodeFilename);
    if (indirect) for (const key of ["F", "UF", "Desc"]) if (fields[key]) fields[key] = doc.cos.allocateObject(fields[key]);
    const spec = doc.cos.allocateObject(cosDict(fields));
    pairs.push(cosString(key), spec);
  }
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray(pairs) }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AF", cosArray(pairs.filter((_, index) => index % 2 === 1)));
  return doc.save();
}

const cases: { name: string; sources: Attachment[][]; expected: Attachment[] }[] = [
  { name: "different keys sharing a filename", sources: [[first], [second]], expected: [first, second] },
  { name: "different keys in one source", sources: [[first, second]], expected: [first, second] },
  { name: "first value of a shared key", sources: [[first], [sameKey]], expected: [first] },
  { name: "one attachment", sources: [[first]], expected: [first] },
  { name: "distinct filenames", sources: [[first], [distinct]], expected: [first, distinct] },
  { name: "sorted keys across sources", sources: [[second], [first]], expected: [first, second] },
];

for (const [label, filename, unicodeFilename] of [
  ["distinct", "fallback.txt", "display.txt"],
  ["Unicode", "fallback.txt", "展示 Ω.txt"],
  ["equal", "same.txt", "same.txt"],
  ["empty fallback", "", "display.txt"],
  ["F only", "fallback.txt", undefined],
  ["UF only", undefined, "display.txt"],
  ["null UF", "fallback.txt", null],
  ["null F", null, "display.txt"],
] as const) for (const count of [1, 2]) {
  const row: Attachment = { key: "report-A", filename, unicodeFilename, text: "First" };
  cases.push({ name: `${label} filenames from ${count} inputs`, sources: count === 1 ? [[row]] : [[row], [sameKey, second]], expected: count === 1 ? [row] : [row, second] });
}

for (const retained of [false, true]) for (const indirect of [false, true]) for (const { name, sources, expected } of cases) {
  it(`preserves ${name} (retained=${retained}, indirect=${indirect})`, async () => {
    const files = new Map(sources.map((rows, i) => [`input${i}.pdf`, input(rows, indirect)]));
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
      function filenameField(field: string) {
        const node = doc.cos.resolve(dictGet(spec, field));
        return node?.kind === "null" ? null : node === undefined ? undefined : string(node);
      }
      const filename = filenameField("F"), unicodeFilename = filenameField("UF");
      const text = stream.kind === "stream" ? new TextDecoder().decode(doc.cos.decodeStream(stream)) : "";
      expect(string(dictGet(spec, "Desc"))).toBe(`Description ${text}`);
      rows.push({ key: string(pairs[i]), filename, unicodeFilename, text });
    }
    expect(rows).toEqual(expected);
    expect(doc.pageCount).toBe(sources.length);
  });
}
