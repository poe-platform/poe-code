import { serializeCosNodeBytes } from "../packages/pdf-ast/src/cos/writer.js";
import { expect, it, vi } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, renderPdfPageToBitmap } from "../packages/pdf-ast/src/index.js";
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

for (const mode of ["retained", "async"]) for (const inputs of [1, 2]) it(`${mode} preserves bookmark views across ${inputs} input(s)`, async () => {
  const source = PdfDocument.create();
  for (let i = 0; i < 4; i++) source.addPage([40, 40]).drawText(String(i), { x: 4, y: 12 });
  const catalog = source.cos.resolveDict(source.cos.rootRef)!;
  const views = [
    [cosName("XYZ"), cosNumber(10), cosNumber(20), { kind: "null" } as const],
    [cosName("XYZ"), { kind: "null" } as const, cosNumber(-12.5), cosNumber(1.25)],
    [cosName("Fit")], [cosName("FitH"), cosNumber(42)],
    [cosName("FitV"), { kind: "null" } as const],
    [cosName("FitR"), ...[1, 2, 30, 40].map(n => cosNumber(n))],
    [cosName("FitB")], [cosName("FitBH"), cosNumber(17)], [cosName("FitBV"), cosNumber(23)],
  ];
  const expected: (typeof views[number] | undefined)[] = [];
  const names = [], legacy: Record<string, ReturnType<typeof cosArray>> = {};
  const outlines = cosDict({}); let previous: ReturnType<typeof cosDict> | undefined;
  const add = (fields: Record<string, import("../packages/pdf-ast/src/ast.js").PdfCosNode>, view: typeof views[number] | undefined) => {
    const item = cosDict({ Title: cosString(`bookmark ${expected.length}`), ...fields }), ref = source.cos.allocateObject(item);
    dictSet(previous ?? outlines, previous ? "Next" : "First", ref); previous = item; expected.push(view);
  };
  for (const [i, view] of views.entries()) {
    // Indirect mode/operands must be detached before the input closes.
    const dest = cosArray([source.getPage(3).ref, ...view.map(value => source.cos.allocateObject(value))]);
    const name = `Δ-section-${i}`; legacy[name] = dest;
    names.push(cosString(name), source.cos.allocateObject(cosDict({ D: dest })));
    add({ Dest: dest }, view);
    add({ Dest: cosName(name) }, view);
    add({ A: cosDict({ S: cosName("GoTo"), D: cosString(`tree-${name}`) }) }, view);
    names.push(cosString(`tree-${name}`), cosDict({ D: dest }));
  }
  add({ A: cosDict({ S: cosName("URI"), URI: cosString("https://example.com") }) }, undefined);
  add({ A: cosDict({ S: cosName("GoToR"), F: cosString("remote.pdf"), D: cosArray([cosNumber(0), cosName("Fit")]) }) }, undefined);
  add({ Dest: cosString("missing") }, undefined);
  dictSet(catalog, "Outlines", source.cos.allocateObject(outlines));
  dictSet(catalog, "Dests", cosDict(legacy));
  dictSet(catalog, "Names", cosDict({ Dests: cosDict({ Kids: cosArray([source.cos.allocateObject(cosDict({ Kids: cosArray([source.cos.allocateObject(cosDict({ Names: cosArray(names) }))]) }))]) }) }));
  const input = source.save(), files = new Map([["/a.pdf", input], ["/b.pdf", input]]);
  const args = [...["/a.pdf", "/b.pdf"].slice(0, inputs), "/out.pdf"];
  let bytes: Uint8Array;
  if (mode === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [path, data] of files) await writeFuseFile(fs, path, data);
    const result = await createPdfuniteCommand().execute({ command: "pdfunite", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0); bytes = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } else {
    expect((await runPdfuniteCli(args, files)).exitCode).toBe(0); bytes = files.get("/out.pdf")!;
  }
  const output = PdfDocument.load(bytes), root = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Outlines"))!;
  let next = dictGet(root, "First");
  for (let copy = 0; copy < inputs; copy++) {
    for (const view of expected) {
      const item = output.cos.resolveDict(next)!;
      const dest = output.cos.resolveArray(dictGet(item, "Dest"));
      if (view) expect(dest && serializeCosNodeBytes(dest)).toEqual(serializeCosNodeBytes(cosArray([output.getPage(copy * 4 + 3).ref, ...view])));
      else expect(dest).toBeUndefined();
      next = dictGet(item, "Next");
    }
    for (let page = 0; page < 4; page++) expect(renderPdfPageToBitmap(output.cos, copy * 4 + page, { dpi: 36 })).toEqual(renderPdfPageToBitmap(source.cos, page, { dpi: 36 }));
  }
  expect(next).toBeUndefined();
});

// Poppler 24.08.0 utils/pdfunite.cc doMergeNameDict/doMergeNameTree:
// merge every category, compare unsigned key bytes, and keep first-source duplicates.
for (const mode of ["retained", "async"]) it(`${mode} merges general catalog name trees without losing attachments`, async () => {
  const files = new Map<string, Uint8Array>();
  for (const label of ["B", "A"]) {
    const source = PdfDocument.create(), page = source.addPage([80, 60]);
    const action = source.cos.allocateObject(cosDict({ S: cosName("JavaScript"), JS: cosString(`script ${label}`) }));
    const tree = (pairs: import("../packages/pdf-ast/src/ast.js").PdfCosNode[]) => source.cos.allocateObject(cosDict({
      Kids: cosArray([source.cos.allocateObject(cosDict({ Names: cosArray(pairs) }))]),
    }));
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "Names", cosDict({
      JavaScript: tree([cosString(label), action, cosString("shared"), action]),
      Dests: tree([cosString(label), source.cos.allocateObject(cosDict({ D: cosArray([page.ref, cosName("Fit")]) }))]),
      CustomResources: tree([cosString(label), source.cos.allocateObject(cosDict({ Marker: cosString(label) }))]),
    }));
    const names = source.cos.resolveDict(dictGet(source.cos.resolveDict(source.cos.rootRef)!, "Names"))!;
    const embedded = source.cos.allocateObject(cosStream(new TextEncoder().encode(`attachment ${label}`)));
    dictSet(names, "EmbeddedFiles", tree([cosString(`${label}.txt`), cosDict({ F: cosString(`${label}.txt`), EF: cosDict({ F: embedded }) })]));
    files.set(`${label}.pdf`, source.save());
  }
  const originals = new Map(files), args = ["B.pdf", "A.pdf", "out.pdf"];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  let stdout = "", stderr = "";
  const result = mode === "async" ? await runPdfuniteCli(args, files) : await createPdfuniteCommand().execute({
    command: "pdfunite", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
    stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
  });
  if ("stdout" in result) { stdout = result.stdout; stderr = result.stderr; }
  expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const output = PdfDocument.load(mode === "async" ? files.get("out.pdf")! : await readFuseFile(fs, "/out.pdf"));
  const names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"))!;
  expect(names.entries.map(entry => entry.key.decoded).sort()).toEqual(["CustomResources", "Dests", "EmbeddedFiles", "JavaScript"]);
  const pairs = (category: string) => {
    const tree = output.cos.resolveDict(dictGet(names, category))!;
    return output.cos.resolveArray(dictGet(tree, "Names"))!.items;
  };
  const text = (node: import("../packages/pdf-ast/src/ast.js").PdfCosNode | undefined) => {
    const value = output.cos.resolve(node); expect(value?.kind).toBe("string");
    return new TextDecoder().decode((value as import("../packages/pdf-ast/src/ast.js").PdfCosString).bytes);
  };
  expect(pairs("JavaScript").filter((_, index) => index % 2 === 0).map(text)).toEqual(["A", "B", "shared"]);
  expect(pairs("JavaScript").filter((_, index) => index % 2 === 1).map(node => text(dictGet(output.cos.resolveDict(node)!, "JS")))).toEqual(["script A", "script B", "script B"]);
  const destinations = pairs("Dests");
  for (const [offset, page] of [[0, 1], [2, 0]] as const) {
    const destination = output.cos.resolveDict(destinations[offset + 1])!;
    expect(output.cos.resolveArray(dictGet(destination, "D"))!.items[0]).toMatchObject({ kind: "ref", objectNumber: output.getPage(page).ref.objectNumber, generationNumber: 0 });
  }
  const attachments = pairs("EmbeddedFiles");
  expect([0, 2].map(index => {
    const spec = output.cos.resolveDict(attachments[index + 1])!;
    const embedded = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(spec, "EF"))!, "F"))!;
    expect(embedded.kind).toBe("stream");
    return { name: text(attachments[index]), text: embedded.kind === "stream" ? new TextDecoder().decode(output.cos.decodeStream(embedded)) : "" };
  }).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "A.txt", text: "attachment A" }, { name: "B.txt", text: "attachment B" }]);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  for (const [name, bytes] of originals) { expect(files.get(name)).toEqual(bytes); expect(await readFuseFile(fs, `/${name}`)).toEqual(bytes); }
});
