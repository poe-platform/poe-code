import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createPdftkCommand } from "./index.js";

function radioForm(options: boolean) {
  const document = PdfDocument.create(), pages = [document.addPage([60, 60]), document.addPage([60, 60])];
  const appearances = ["1 1 1", "1 0 0", "0 0 1"].map(color => document.cos.allocateObject(cosStream(
    new TextEncoder().encode(`${color} rg 0 0 20 20 re f`),
    { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }) },
  )));
  const widgets = pages.map((page, index) => cosDict({
    Type: cosName("Annot"), Subtype: cosName("Widget"), P: page.ref, AS: cosName("Off"),
    Rect: cosArray([20, 20, 40, 40].map(value => cosNumber(value))),
    AP: cosDict({ N: cosDict({ Off: appearances[0]!, [String(index)]: appearances[index + 1]! }) }),
  }));
  const children = widgets.map(widget => document.cos.allocateObject(widget));
  const field = cosDict({ FT: cosName("Btn"), T: cosString("choice"), Ff: cosNumber(32768), V: cosName("Off"), Kids: cosArray(children) });
  if (options) dictSet(field, "Opt", document.cos.allocateObject(cosArray(["Red", "Blue"].map(label => document.cos.allocateObject(cosString(label))))));
  const reference = document.cos.allocateObject(field);
  for (const [index, widget] of widgets.entries()) {
    dictSet(widget, "Parent", reference);
    dictSet(pages[index]!.pageDict, "Annots", cosArray([children[index]!]));
  }
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([reference]) }));
  return document.save();
}

it.each([
  { operation: "cat", ranges: ["2"], pages: [1], value: "Blue", selected: 1, options: true },
  { operation: "cat", ranges: ["1"], pages: [0], value: "Red", selected: 0, options: true },
  { operation: "cat", ranges: ["1-2"], pages: [0, 1], value: "Blue", selected: 1, options: true },
  { operation: "cat", ranges: ["2", "1"], pages: [1, 0], value: "Blue", selected: 1, options: true },
  { operation: "shuffle", ranges: ["2", "1"], pages: [1, 0], value: "Red", selected: 0, options: true },
  { operation: "cat", ranges: ["2"], pages: [1], value: "1", selected: 1, options: true },
  { operation: "cat", ranges: ["2"], pages: [1], value: "1", selected: 1, options: false },
  { operation: "cat", ranges: ["2"], pages: [1], value: "Red", selected: -1, options: true },
  { operation: "cat", ranges: ["2"], pages: [1], value: "Missing", selected: -1, options: true },
])("preserves radio widget exports through $operation $ranges then fill $value (Opt=$options)", async ({ operation, ranges, pages, value, selected, options }) => {
  const input = radioForm(options), data = new TextEncoder().encode(`%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (choice) /V (${value}) >>] >> >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF`);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  await writeFuseFile(fs, "/data.fdf", data);
  let opened = 0, closed = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
    if (key === "open") return async (...args: Parameters<typeof fs.open>) => { const handle = await owner.open(...args); opened++; return handle; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => { const entry = await owner.createAnonymous!(...args); opened++; return entry; };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => { closed++; await owner.release(...args); };
    const found = Reflect.get(owner, key); return typeof found === "function" ? found.bind(owner) : found;
  } });
  async function run(args: string[]) {
    const carrier = createCommandArguments(args); let stderr = "";
    const result = await createPdftkCommand({ limits: { maxInputBytes: 1024 * 1024, maxMemoryBytes: 64 * 1024 * 1024 } }).execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    expect(opened).toBe(closed);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    return { ...result, stderr };
  }
  try {
    const assembled = await run(["input.pdf", operation, ...ranges, "output", "selected.pdf"]);
    expect(assembled.exitCode, assembled.stderr).toBe(0);
    const before = await readFuseFile(fs, "/selected.pdf");
    const filled = await run(["selected.pdf", "fill_form", "data.fdf", "output", "filled.pdf"]);
    expect(filled.exitCode, filled.stderr).toBe(0);
    const output = PdfDocument.load(await readFuseFile(fs, "/filled.pdf"));
    const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
    const fields = output.cos.resolveArray(dictGet(form, "Fields"))!;
    expect(fields.items).toHaveLength(1);
    const field = output.cos.resolveDict(fields.items[0])!;
    expect(dictGet(field, "V")).toMatchObject({ kind: "name", decoded: selected < 0 ? value : String(selected) });
    const kids = output.cos.resolveArray(dictGet(field, "Kids"))!;
    expect(kids.items).toHaveLength(pages.length);
    const labels = output.cos.resolveArray(dictGet(field, "Opt"));
    if (!options) expect(labels).toBeUndefined();
    else {
      expect(labels!.items).toHaveLength(kids.items.length);
      for (const [index, kid] of kids.items.entries()) {
        const widget = output.cos.resolveDict(kid)!, normal = output.cos.resolveDict(dictGet(output.cos.resolveDict(dictGet(widget, "AP"))!, "N"))!;
        const state = normal.entries.find(entry => entry.key.decoded !== "Off")!.key.decoded;
        const label = output.cos.resolve(labels!.items[index]);
        expect(label?.kind === "string" && decodePdfString(label)).toBe(["Red", "Blue"][Number(state)]);
      }
    }
    // Paint the saved appearances, without asking the renderer to regenerate them.
    dictSet(form, "NeedAppearances", cosBool(false));
    expect(output.pageCount).toBe(pages.length);
    for (const [index, original] of pages.entries()) {
      const page = output.getPage(index), annotations = output.cos.resolveArray(dictGet(page.pageDict, "Annots"))!;
      expect(annotations.items).toHaveLength(1);
      const widget = output.cos.resolveDict(annotations.items[0])!;
      expect(output.cos.resolveDict(dictGet(widget, "Parent"))).toBe(field);
      expect(output.cos.resolveDict(dictGet(widget, "P"))).toBe(page.pageDict);
      const state = original === selected ? String(original) : "Off";
      expect(dictGet(widget, "AS")).toMatchObject({ kind: "name", decoded: state });
      const normal = output.cos.resolveDict(dictGet(output.cos.resolveDict(dictGet(widget, "AP"))!, "N"))!;
      expect(normal.entries.map(entry => entry.key.decoded).sort()).toEqual([String(original), "Off"]);
      expect(output.cos.resolve(dictGet(normal, state))).toBeDefined();
      const bitmap = page.renderToBitmap({ scale: 1 }), offset = (30 * bitmap.width + 30) * 4;
      expect([...bitmap.data.slice(offset, offset + 3)]).toEqual(original !== selected ? [255, 255, 255] : original === 0 ? [255, 0, 0] : [0, 0, 255]);
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    expect(await readFuseFile(fs, "/data.fdf")).toEqual(data);
    expect(await readFuseFile(fs, "/selected.pdf")).toEqual(before);
  } finally { await fs.destroy(); }
});
