import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createPdftkCommand, runPdftkCli } from "./index.js";

function form(options: string[] | undefined, states: string[], selected: number, flags = 32768) {
  const doc = PdfDocument.create(), page = doc.addPage([100, 60]);
  dictSet(doc.addPage([100, 60]).pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("0 0 1 rg 0 0 100 60 re f"))));
  const appearances = ["0 1 0", "1 0 0"].map(color => doc.cos.allocateObject(cosStream(
    new TextEncoder().encode(`${color} rg 0 0 20 20 re f`),
    { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }) },
  )));
  const widgets = states.map((state, i) => cosDict({ Subtype: cosName("Widget"), AS: cosName(i === selected ? state : "Off"),
    Rect: cosArray([10 + 30 * i, 20, 30 + 30 * i, 40].map(value => cosNumber(value))), AP: cosDict({ N: cosDict({ Off: appearances[0]!, [state]: appearances[1]! }) }) }));
  const refs = widgets.map(widget => doc.cos.allocateObject(widget));
  const field = cosDict({ FT: cosName("Btn"), T: cosString("radio"), Ff: cosNumber(flags), V: cosName(states[selected] ?? "Off"), Kids: cosArray(refs) });
  if (options) dictSet(field, "Opt", doc.cos.allocateObject(cosArray(options.map(value => doc.cos.allocateObject(cosString(value))))));
  const ref = doc.cos.allocateObject(field);
  for (const widget of widgets) dictSet(widget, "Parent", ref);
  dictSet(page.pageDict, "Annots", cosArray(refs));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]) }));
  return doc.save();
}

for (const retained of [false, true]) {
  it.each([
    { states: ["0", "1"], selected: 1, options: ["Red", "Green"], value: "Green", token: "(Green)", choices: ["Off", "Red", "Green"] },
    { states: ["A", "B"], selected: 1, options: ["Red", "Green"], value: "Green", token: "(Green)", choices: ["Off", "Red", "Green"] },
    { states: ["Same", "Same"], selected: 1, options: ["Red", "Green"], value: "Green", token: "(Green)", choices: ["Off", "Red", "Green"] },
    { states: ["false", "0"], selected: 1, options: ["Red", "Green"], value: "Green", token: "(Green)", choices: ["Off", "Red", "Green"] },
    { states: ["0", "1"], selected: 1, options: ["0", "1"], value: "1", token: "(1)", choices: ["Off", "0", "1"] },
    { states: ["0", "1"], selected: -1, options: ["Red", "Green"], value: "Off", token: "/Off", choices: ["Off", "Red", "Green"] },
    { states: ["0", "1"], selected: 1, value: "1", token: "/1", choices: ["Off", "0", "1"] },
    { states: ["false", "true"], selected: 1, flags: 0, value: "true", token: "/true", choices: ["Off", "false", "true"] },
    { states: ["0", "1"], selected: 1, flags: 0, options: ["Red", "Green"], value: "1", token: "/1", choices: ["Off", "0", "1", "Red", "Green"] },
  ])(`reports and transfers radio exports (retained=${retained}): %j`, async ({ states, selected, options, flags, value, token, choices }) => {
    const source = form(options, states, selected, flags), target = form(["Green", "Red"], ["0", "1"], -1);
    const files = new Map([["source.pdf", source], ["target.pdf", target]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    let opened = 0, closed = 0;
    const guarded = new Proxy(fs, { get(owner, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      if (key === "open") return async (...args: Parameters<typeof fs.open>) => { const handle = await owner.open(...args); opened++; return handle; };
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => { const entry = await owner.createAnonymous!(...args); opened++; return entry; };
      if (key === "release") return async (...args: Parameters<typeof fs.release>) => { closed++; await owner.release(...args); };
      const found = Reflect.get(owner, key); return typeof found === "function" ? found.bind(owner) : found;
    } });
    async function run(args: string[]) {
      if (!retained) return runPdftkCli(args, files);
      const carrier = createCommandArguments(args); let stdout = "", stderr = "";
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(chunk) { expect(chunk.byteLength).toBeLessThanOrEqual(65536); stdout += new TextDecoder().decode(chunk); } }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
      expect(opened).toBe(closed); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      return { ...result, stdout, stderr };
    }
    for (const operation of ["dump_data_fields", "dump_data_fields_utf8"]) {
      const report = await run(["source.pdf", operation]);
      expect(report.exitCode, report.stderr).toBe(0);
      expect(report.stdout).toContain(`FieldValue: ${value}\n`);
      expect(report.stdout.split("\n").filter(line => line.startsWith("FieldStateOption: ")).sort()).toEqual(choices.map(choice => `FieldStateOption: ${choice}`).sort());
    }
    const exported = await run(["source.pdf", "generate_fdf", "output", "export.fdf"]);
    expect(exported.exitCode, exported.stderr).toBe(0);
    const data = retained ? await readFuseFile(fs, "/export.fdf") : files.get("export.fdf")!;
    expect(new TextDecoder().decode(data)).toContain(`/V ${token} `);
    if (value === "Green") {
      const result = await run(["target.pdf", "fill_form", "export.fdf", "output", "result.pdf"]);
      expect(result.exitCode, result.stderr).toBe(0);
      const output = PdfDocument.load(retained ? await readFuseFile(fs, "/result.pdf") : files.get("result.pdf")!);
      const annots = output.cos.resolveArray(dictGet(output.getPage(0).pageDict, "Annots"))!;
      expect(annots.items.map(ref => dictGet(output.cos.resolveDict(ref)!, "AS"))).toMatchObject([{ kind: "name", decoded: "0" }, { kind: "name", decoded: "Off" }]);
      const parent = output.cos.resolveDict(dictGet(output.cos.resolveDict(annots.items[0])!, "Parent"))!;
      expect(dictGet(parent, "V")).toMatchObject({ kind: "name", decoded: "0" });
      expect(output.getPage(1).renderToBitmap({ scale: 1 }).data).toEqual(PdfDocument.load(target).getPage(1).renderToBitmap({ scale: 1 }).data);
    }
    expect(retained ? await readFuseFile(fs, "/source.pdf") : files.get("source.pdf")).toEqual(source);
    expect(retained ? await readFuseFile(fs, "/target.pdf") : files.get("target.pdf")).toEqual(target);
  });
}
