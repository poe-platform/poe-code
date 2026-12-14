import { expect, it, vi } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, renderPdfPageToBitmap } from "../packages/pdf-ast/src/index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdfunite/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdfuniteCommand, runPdfuniteCli } = await import("../packages/safe-bash-command-pdfunite/src/index.js");

for (const mode of ["retained", "async"]) for (const legacy of [false, true]) for (const repeated of [false, true]) it(`${mode} legacy=${legacy} repeated=${repeated} resolves source-scoped names`, async () => {
  const order = repeated ? ["A1", "A2", "A1", "A2"] : ["A1", "A2", "B1", "B2"];
  const files = new Map<string, Uint8Array>();
  for (const label of ["A", "B"]) {
    const doc = PdfDocument.create(), first = doc.addPage([80, 60]), second = doc.addPage([80, 60]);
    first.drawText(`${label}1`, { x: 20, y: 30 }); second.drawText(`${label}2`, { x: 20, y: 30 });
    const dest = cosArray([second.ref, cosName("XYZ"), cosNumber(12), cosNumber(34), cosNumber(2)]);
    const named = legacy ? cosName("target") : cosString("target");
    const link = (value: ReturnType<typeof cosDict>) => doc.cos.allocateObject(cosDict({ Subtype: cosName("Link"), Rect: cosArray([0, 0, 20, 20].map(n => cosNumber(n))), ...Object.fromEntries(value.entries.map(e => [e.key.decoded, e.value])) }));
    dictSet(first.pageDict, "Annots", cosArray([
      link(cosDict({ Dest: named })),
      link(cosDict({ A: doc.cos.allocateObject(cosDict({ S: cosName("GoTo"), D: named, Next: cosDict({ S: cosName("GoTo"), D: dest }) })) })),
      link(cosDict({ Dest: dest })),
      link(cosDict({ A: cosDict({ S: cosName("URI"), URI: cosString("https://example.com/target") }) })),
      link(cosDict({ A: cosDict({ S: cosName("GoToR"), F: cosString("other.pdf"), D: named }) })),
      link(cosDict({ Dest: legacy ? cosName(label) : cosString(label) })),
    ]));
    const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    dictSet(catalog, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ P: cosString(label), S: cosName("D") })]) }));
    if (legacy) dictSet(catalog, "Dests", cosDict({ target: doc.cos.allocateObject(cosDict({ D: dest })), [label]: dest }));
    else dictSet(catalog, "Names", cosDict({ Dests: cosDict({ Kids: cosArray([doc.cos.allocateObject(cosDict({ Names: cosArray([cosString(label), dest, cosString("target"), doc.cos.allocateObject(cosDict({ D: dest }))]) }))]) }) }));
    files.set(`${label}.pdf`, doc.save());
  }
  const args = ["A.pdf", repeated ? "A.pdf" : "B.pdf", "out.pdf"];
  let bytes: Uint8Array;
  if (mode === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [path, data] of files) await writeFuseFile(fs, `/${path}`, data);
    let stderr = "";
    const result = await createPdfuniteCommand().execute({ command: "pdfunite", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
    expect(result.exitCode, stderr).toBe(0); bytes = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    for (const [path, data] of files) expect(await readFuseFile(fs, `/${path}`)).toEqual(data);
  } else {
    const result = await runPdfuniteCli(args, files);
    expect(result.exitCode, result.stderr).toBe(0); bytes = files.get("out.pdf")!;
  }
  const doc = PdfDocument.load(bytes);
  expect(doc.getPages().map(page => page.extractText().trim())).toEqual(order);
  const labels = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "PageLabels"))!;
  const nums = doc.cos.resolveArray(dictGet(labels, "Nums"))!;
  expect(nums.items.filter((_, i) => i % 2 === 0)).toMatchObject([{ kind: "number", value: 0 }, { kind: "number", value: 2 }]);
  expect([1, 3].map(i => dictGet(doc.cos.resolveDict(nums.items[i])!, "P"))).toMatchObject([{ kind: "string", bytes: new TextEncoder().encode("A") }, { kind: "string", bytes: new TextEncoder().encode(repeated ? "A" : "B") }]);
  for (const [index, label] of order.entries()) {
    const original = PdfDocument.load(files.get(`${label[0]}.pdf`)!);
    expect(renderPdfPageToBitmap(doc.cos, index, { dpi: 36 })).toEqual(renderPdfPageToBitmap(original.cos, Number(label[1]) - 1, { dpi: 36 }));
    if (!label.endsWith("1")) continue;
    const annotations = doc.cos.resolveArray(dictGet(doc.getPage(index).pageDict, "Annots"))!;
    for (const position of [0, 1, 2, 5]) {
      const annot = doc.cos.resolveDict(annotations.items[position])!;
      const action = doc.cos.resolveDict(dictGet(annot, "A"));
      const dest = doc.cos.resolveArray(action ? dictGet(action, "D") : dictGet(annot, "Dest"));
      expect(dest, `link ${position} on ${label}`).toBeDefined();
      const target = index + 1;
      expect(dest!.items[0]).toMatchObject({ kind: "ref", objectNumber: doc.getPage(target).ref.objectNumber, generationNumber: 0 });
      expect(dest!.items.slice(1)).toMatchObject([{ kind: "name", decoded: "XYZ" }, { kind: "number", value: 12 }, { kind: "number", value: 34 }, { kind: "number", value: 2 }]);
    }
    const next = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(dictGet(doc.cos.resolveDict(annotations.items[1])!, "A"))!, "Next"))!;
    expect(doc.cos.resolveArray(dictGet(next, "D"))!.items[0]).toMatchObject({ kind: "ref", objectNumber: doc.getPage(index + 1).ref.objectNumber, generationNumber: 0 });
    const remote = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(annotations.items[4])!, "A"))!;
    expect(dictGet(remote, "D")).toMatchObject(legacy ? { kind: "name", decoded: "target" } : { kind: "string", bytes: new TextEncoder().encode("target") });
    const uri = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(annotations.items[3])!, "A"))!;
    expect(dictGet(uri, "URI")).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("https://example.com/target") });
  }
});
