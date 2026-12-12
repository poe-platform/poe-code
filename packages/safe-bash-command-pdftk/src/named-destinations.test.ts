import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

const cases = [
  { operation: "cat", ranges: ["A", "B"], order: ["A1", "A2", "B1", "B2"] },
  { operation: "shuffle", ranges: ["A", "B"], order: ["A1", "B1", "A2", "B2"] },
  { operation: "cat", ranges: ["B2-1", "A2-1"], order: ["B2", "B1", "A2", "A1"] },
  { operation: "cat", ranges: ["A1", "B2", "A2", "B1", "A2"], order: ["A1", "B2", "A2", "B1", "A2"] },
  { operation: "cat", ranges: ["A1", "B1"], order: ["A1", "B1"] },
];
for (const mode of ["retained", "sync", "async"]) for (const legacy of [false, true]) it.each(cases)(`${mode} legacy=${legacy} resolves source-scoped names: $operation $ranges`, async ({ operation, ranges, order }) => {
  const files = new Map<string, Uint8Array>();
  for (const label of ["A", "B"]) {
    const doc = PdfDocument.create(), first = doc.addPage(), second = doc.addPage();
    first.drawText(`${label}1`, { x: 20, y: 30 }); second.drawText(`${label}2`, { x: 20, y: 30 });
    const dest = cosArray([second.ref, cosName("XYZ"), cosNumber(12), cosNumber(34), cosNumber(2)]);
    const named = legacy ? cosName("target") : cosString("target");
    const link = (value: ReturnType<typeof cosDict>) => doc.cos.allocateObject(cosDict({ Subtype: cosName("Link"), Rect: cosArray([0, 0, 20, 20].map(n => cosNumber(n))), ...Object.fromEntries(value.entries.map(e => [e.key.decoded, e.value])) }));
    dictSet(first.pageDict, "Annots", cosArray([
      link(cosDict({ Dest: named })),
      link(cosDict({ A: doc.cos.allocateObject(cosDict({ S: cosName("GoTo"), D: named })) })),
      link(cosDict({ Dest: dest })),
      link(cosDict({ A: cosDict({ S: cosName("URI"), URI: cosString("https://example.com/target") }) })),
      link(cosDict({ A: cosDict({ S: cosName("GoToR"), F: cosString("other.pdf"), D: named }) })),
      link(cosDict({ Dest: legacy ? cosName(label) : cosString(label) })),
    ]));
    const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    if (legacy) dictSet(catalog, "Dests", cosDict({ target: doc.cos.allocateObject(cosDict({ D: dest })), [label]: dest }));
    else dictSet(catalog, "Names", cosDict({ Dests: cosDict({ Kids: cosArray([doc.cos.allocateObject(cosDict({ Names: cosArray([cosString(label), dest, cosString("target"), doc.cos.allocateObject(cosDict({ D: dest }))]) }))]) }) }));
    files.set(`${label}.pdf`, doc.save());
  }
  const args = ["A=A.pdf", "B=B.pdf", operation, ...ranges, "output", "out.pdf"];
  let bytes: Uint8Array;
  if (mode === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [path, data] of files) await writeFuseFile(fs, `/${path}`, data);
    let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
    expect(result.exitCode, stderr).toBe(0); bytes = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } else {
    const result = await (mode === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
    expect(result.exitCode, result.stderr).toBe(0); bytes = files.get("out.pdf")!;
  }
  const doc = PdfDocument.load(bytes);
  expect(doc.getPages().map(page => page.extractText().trim())).toEqual(order);
  for (const [index, label] of order.entries()) {
    if (!label.endsWith("1")) continue;
    const annotations = doc.cos.resolveArray(dictGet(doc.getPage(index).pageDict, "Annots"))!;
    for (const position of [0, 1, 2, 5]) {
      const annot = doc.cos.resolveDict(annotations.items[position])!;
      const action = doc.cos.resolveDict(dictGet(annot, "A"));
      const dest = doc.cos.resolveArray(action ? dictGet(action, "D") : dictGet(annot, "Dest"));
      expect(dest, `link ${position} on ${label}`).toBeDefined();
      const target = order.indexOf(`${label[0]}2`);
      expect(dest!.items[0]).toMatchObject(target < 0 ? { kind: "null" } : { kind: "ref", objectNumber: doc.getPage(target).ref.objectNumber, generationNumber: 0 });
      expect(dest!.items.slice(1)).toMatchObject([{ kind: "name", decoded: "XYZ" }, { kind: "number", value: 12 }, { kind: "number", value: 34 }, { kind: "number", value: 2 }]);
    }
    const remote = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(annotations.items[4])!, "A"))!;
    expect(dictGet(remote, "D")).toMatchObject(legacy ? { kind: "name", decoded: "target" } : { kind: "string", bytes: new TextEncoder().encode("target") });
    const uri = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(annotations.items[3])!, "A"))!;
    expect(dictGet(uri, "URI")).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("https://example.com/target") });
  }
});
