import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, PdfNameIndex, cosArray, cosDict, cosName, cosNumber, cosString, decodeWinAnsiByte, dictGet, dictSet, serializeCosNodeBytes, tokenizeCos } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { createPdftkCommand } from "./index.js";

it.each([64, 1024])("exports and refills a scalar choice without indexing its %i option labels", async count => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 80]);
  const options = cosArray(Array.from({ length: count }, (_, i) => cosArray([
    cosString(`K${String(i).padStart(4, "0")}`), cosString(`Label ${String(i).padStart(4, "0")}`),
  ])));
  const field = doc.cos.allocateObject(cosDict({
    FT: cosName("Ch"), T: cosString("choice"), Ff: cosNumber(131072), Opt: options,
    Subtype: cosName("Widget"), Rect: cosArray([10, 20, 190, 50].map(value => cosNumber(value))),
  }));
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/Helv 12 Tf 0 g"),
    DR: cosDict({ Font: cosDict({ Helv: doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") })) }) }) }));
  const template = doc.save();
  doc.setFormField("choice", "K0000");
  const source = doc.save(), fs = createMemoryFuseFileSystem(), budget = new PdfMemoryBudget(64 * 1024 * 1024);
  const intern = vi.spyOn(PdfNameIndex.prototype, "intern");
  async function run(args: string[]) {
    const carrier = createCommandArguments(args); let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget: budget,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    expect(result.exitCode, stderr).toBe(0);
    expect(budget.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
  try {
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/source.pdf", source);
    await writeFuseFile(fs, "/template.pdf", template);
    await run(["source.pdf", "generate_fdf", "output", "export.fdf"]);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/export.fdf"))).toBe(
      "%FDF-1.2\n1 0 obj\n<< /FDF << /Fields [\n  << /T (choice) /V (K0000) >>\n] >> >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
    );
    expect(intern.mock.calls.filter(([name]) => typeof name === "string" && name.startsWith("Label "))).toHaveLength(0);
    expect(intern.mock.calls.some(([name]) => name === "choice")).toBe(true);
    intern.mockRestore();

    await run(["template.pdf", "fill_form", "export.fdf", "output", "result.pdf"]);
    const output = PdfDocument.load(await readFuseFile(fs, "/result.pdf"));
    const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
    const filled = output.cos.resolveDict(output.cos.resolveArray(dictGet(form, "Fields"))!.items[0])!;
    expect(dictGet(filled, "V")).toMatchObject({ kind: "string", bytes: cosString("K0000").bytes });
    expect(dictGet(filled, "I")).toMatchObject({ kind: "array", items: [{ kind: "number", value: 0 }] });
    expect(serializeCosNodeBytes(dictGet(filled, "Opt")!)).toEqual(serializeCosNodeBytes(options));
    const appearance = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(filled, "AP"))!, "N"));
    expect(appearance?.kind).toBe("stream");
    if (appearance?.kind !== "stream") throw new Error("Expected a choice appearance");
    expect(tokenizeCos(output.cos.decodeStream(appearance)).filter(token => token.kind === "string" || token.kind === "hex-string")
      .map(token => Array.from(token.bytes, decodeWinAnsiByte).join(""))).toEqual(["Label 0000"]);
    expect(await readFuseFile(fs, "/source.pdf")).toEqual(source);
    expect(await readFuseFile(fs, "/template.pdf")).toEqual(template);
  } finally { intern.mockRestore(); budget.close(); await fs.destroy(); }
});
