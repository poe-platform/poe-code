import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

function input(kind: string) {
  const doc = PdfDocument.create(), roots: PdfCosNode[] = [];
  const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }));
  const parent = ["nested", "numeric", "shared"].includes(kind)
    ? doc.cos.allocateObject(cosDict({ T: cosString(kind === "numeric" ? "1" : kind === "shared" ? "field1" : "person"), Kids: cosArray([]), ...(kind === "shared" ? { FT: cosName("Tx"), V: cosString("initial"), DV: cosString("default") } : {}) })) : undefined;
  if (parent) roots.push(parent);
  for (let index = 0; index < (kind === "distinct" ? 4 : kind === "shared" ? 2 : 1); index++) {
    const page = doc.addPage({ width: 240, height: 120 }), widgets: PdfCosNode[] = [];
    for (let count = 0; count < (kind === "shared" ? 2 : 1); count++) {
      const widget = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), ...(kind === "shared" ? {} : { FT: cosName("Tx"), T: cosString(`field${index + 1}`), V: cosString("initial"), DV: cosString("default") }), P: page.ref, Rect: cosArray([20, 20 + count * 40, 220, 50 + count * 40].map(n => cosNumber(n))), ...(parent ? { Parent: parent } : {}) }));
      widgets.push(widget);
      if (parent) doc.cos.resolveArray(dictGet(doc.cos.resolveDict(parent)!, "Kids"))!.items.push(widget);
      else roots.push(widget);
    }
    dictSet(page.pageDict, "Annots", cosArray(widgets));
  }
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(roots), DA: cosString("/Helv 12 Tf 0 g"), DR: cosDict({ Font: cosDict({ Helv: font }) }) }));
  return doc.save();
}

function widgets(doc: PdfDocument) {
  return doc.getPages().map(page => doc.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items.map(ref => {
    const widget = doc.cos.resolveDict(ref)!;
    expect(dictGet(widget, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber });
    const names: string[] = []; let value: PdfCosNode | undefined, defaultValue: PdfCosNode | undefined, node = widget, child = ref;
    for (;;) {
      const name = doc.cos.resolve(dictGet(node, "T"));
      if (name?.kind === "string") names.unshift(decodePdfString(name));
      value ??= doc.cos.resolve(dictGet(node, "V"));
      defaultValue ??= doc.cos.resolve(dictGet(node, "DV"));
      const parent = dictGet(node, "Parent");
      if (!parent) break;
      node = doc.cos.resolveDict(parent)!;
      expect(doc.cos.resolveArray(dictGet(node, "Kids"))!.items).toContainEqual(expect.objectContaining({ kind: "ref", objectNumber: child.kind === "ref" ? child.objectNumber : -1 }));
      child = parent;
    }
    const form = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm"))!;
    expect(doc.cos.resolveArray(dictGet(form, "Fields"))!.items).toContainEqual(expect.objectContaining({ kind: "ref", objectNumber: child.kind === "ref" ? child.objectNumber : -1 }));
    expect(defaultValue?.kind === "string" && decodePdfString(defaultValue)).toBe("default");
    return { name: names.join("."), value: value?.kind === "string" ? decodePdfString(value) : undefined };
  }));
}

const cases = [
  { kind: "plain", range: ["1", "1"], names: [["field1"], ["1.field1"]] },
  { kind: "nested", range: ["1", "1", "1"], names: [["person.field1"], ["1.person.field1"], ["2.person.field1"]] },
  { kind: "numeric", range: ["1", "1"], names: [["1.field1"], ["2.1.field1"]] },
  { kind: "shared", range: ["1", "1", "2", "2"], names: [["field1", "field1"], ["1.field1", "1.field1"], ["field1", "field1"], ["1.field1", "1.field1"]] },
  { kind: "distinct", range: ["4", "2", "2", "1"], names: [["field4"], ["field2"], ["1.field2"], ["field1"]] },
];
it.each(cases.flatMap(test => ["buffered", "retained"].map(mode => ({ ...test, mode }))))("keeps $kind fields independently fillable ($mode)", async ({ kind, range, names, mode }) => {
  const values = new Map([...new Set(names.flat())].map((name, index) => [name, ["FIRST", "SECOND", "THIRD", "FOURTH"][index]!]));
  const answers = `<xfdf><fields>${[...values].map(([name, value]) => `<field name="${name}"><value>${value}</value></field>`).join("")}</fields></xfdf>`;
  const files = new Map([["single.pdf", input(kind)], ["answers.xfdf", new TextEncoder().encode(answers)]]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  async function run(args: string[]) {
    if (mode === "buffered") { const result = await runPdftkCli(args, files); expect(result.exitCode, result.stderr).toBe(0); return; }
    const carrier = createCommandArguments(args); let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, stderr).toBe(0);
    files.set(args.at(-1)!, await readFuseFile(fs, `/${args.at(-1)!}`));
  }
  await run(["single.pdf", "cat", ...range, "output", "duplicated.pdf"]);
  expect(widgets(PdfDocument.load(files.get("duplicated.pdf")!))).toEqual(names.map(page => page.map(name => ({ name, value: "initial" }))));
  const duplicated = PdfDocument.load(files.get("duplicated.pdf")!);
  const form = duplicated.cos.resolveDict(dictGet(duplicated.cos.resolveDict(duplicated.cos.rootRef)!, "AcroForm"))!;
  expect(decodePdfString(dictGet(form, "DA") as ReturnType<typeof cosString>)).toBe("/Helv 12 Tf 0 g");
  const fonts = duplicated.cos.resolveDict(dictGet(duplicated.cos.resolveDict(dictGet(form, "DR"))!, "Font"))!;
  expect(dictGet(duplicated.cos.resolveDict(dictGet(fonts, "Helv"))!, "BaseFont")).toMatchObject({ decoded: "Helvetica" });
  await run(["duplicated.pdf", "fill_form", "answers.xfdf", "output", "filled.pdf"]);
  expect(widgets(PdfDocument.load(files.get("filled.pdf")!))).toEqual(names.map(page => page.map(name => ({ name, value: values.get(name) }))));
});
