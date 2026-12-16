import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const backend of ["sync", "async", "command"]) {
  it.each([
    ...[undefined, "Helvetica", "/Courier"].flatMap(font => [0, 1, 2].map(alignment => ({ font, alignment, mode: "fixed" }))),
    ...["automatic", "multiline", "comb", "flatten"].map(mode => ({ font: "Courier", alignment: 2, mode })),
  ])(`measures replacement font before $mode layout, Q=$alignment, font=$font (${backend})`, async ({ font, alignment, mode }) => {
    const doc = PdfDocument.create(), page = doc.addPage([240, 150]);
    const width = mode === "automatic" || mode === "multiline" ? 40 : 182;
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), Subtype: cosName("Widget"), T: cosString("name"),
      Rect: cosArray([20, 30, 20 + width, 64].map(v => cosNumber(v))), Q: cosNumber(alignment),
      DA: cosString(`/Helv ${mode === "automatic" ? 0 : 12} Tf 0 g`),
      ...(mode === "multiline" ? { Ff: cosNumber(1 << 12) } : mode === "comb" ? { Ff: cosNumber(1 << 24), MaxLen: cosNumber(5) } : {}) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
    const value = mode === "automatic" || mode === "multiline" ? "iiiiiiiiii" : "iiiii";
    const input = doc.save(), original = input.slice(), data = new TextEncoder().encode(`name=${value}`);
    const args = ["in.pdf", "fill_form", "data", "output", "out.pdf", "uncompress", ...(font ? ["replacement_font", font] : []), ...(mode === "flatten" ? ["flatten"] : [])];
    let output: Uint8Array;
    if (backend === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data", data);
      const guarded = new Proxy(fs, { get(owner, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file I/O forbidden"); };
        const member = Reflect.get(owner, key); return typeof member === "function" ? member.bind(owner) : member;
      } });
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand({ limits: { maxInputBytes: input.length + data.length } }).execute({
        command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect(result.exitCode, stderr).toBe(0); output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original); expect(await readFuseFile(fs, "/data")).toEqual(data);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const files = new Map([["in.pdf", input], ["data", data]]);
      const result = await (backend === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
      expect(result.exitCode, result.stderr).toBe(0); output = files.get("out.pdf")!;
      expect(files.get("data")).toEqual(data);
    }
    expect(input).toEqual(original);
    const filled = PdfDocument.load(output), cos = filled.cos;
    if (mode !== "flatten") expect(filled.getFormFields()[0]!.value).toBe(value);
    const appearances = [...cos.objects.values()].flatMap(object => {
      if (object.value.kind !== "stream") return [];
      const subtype = dictGet(object.value.dict, "Subtype");
      return subtype?.kind === "name" && subtype.decoded === "Form" ? [object.value] : [];
    });
    expect(appearances.length).toBeGreaterThan(0);
    for (const appearance of appearances) {
      const fonts = cos.resolveDict(dictGet(cos.resolveDict(dictGet(appearance.dict, "Resources"))!, "Font"))!;
      const actual = cos.resolveDict(dictGet(fonts, "F1"))!;
      expect(dictGet(actual, "BaseFont")).toMatchObject({ kind: "name", decoded: font?.includes("Courier") ? "Courier" : "Helvetica" });
      const content = new TextDecoder().decode(cos.decodeStream(appearance));
      if (mode === "automatic") {
        const tokens = content.split(" ");
        expect(Number(tokens[tokens.indexOf("Tf") - 1])).toBeCloseTo(6, 10);
        expect(content).toContain("2 15.113 Td (iiiiiiiiii) Tj");
      }
      else if (mode === "multiline") expect(content.split("(iiiii) Tj")).toHaveLength(3);
      else if (mode === "comb") for (let i = 0; i < 5; i++) expect(content).toContain(`1 0 0 1 ${Number((i * 36.4 + 14.6).toFixed(2))} 13.226 Tm (i) Tj`);
      else {
        const textWidth = font?.includes("Courier") ? 36 : 13.32;
        const x = alignment === 0 ? 2 : alignment === 1 ? (182 - textWidth) / 2 : 180 - textWidth;
        // PDFtk centers the selected font ascent in this 34-point field.
        const baseline = font?.includes("Courier") ? 13.226 : 12.692;
        expect(content).toContain(`${x} ${baseline} Td (iiiii) Tj`);
        expect(x + textWidth).toBeLessThanOrEqual(180);
      }
    }
  });
}
