import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { createPdftkCommand, runPdftkCli } from "./index.js";

// Exercise the parser and command error boundary together before package publication.
vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

for (const retained of [false, true]) {
  it.each(["literal", "dictionary", "first-value", "valid"])(`fills FDF atomically: %s (retained=${retained})`, async mode => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 150]);
    page.drawText("Unrelated page content", { x: 10, y: 120, size: 12 });
    const fields = ["answer", "control"].map((name, index) => doc.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString(name), V: cosString("OLD"),
      DA: cosString("/Helv 12 Tf 0 g"), Rect: cosArray([10, 10 + index * 40, 250, 40 + index * 40].map(v => cosNumber(v))),
    })));
    dictSet(page.pageDict, "Annots", cosArray(fields));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
    const input = doc.save(), original = input.slice(), keep = new TextEncoder().encode("KEEP");
    const prefix = "%FDF-1.2\n1 0 obj << /FDF << /Fields [2 0 R 3 0 R] >> >> endobj\n2 0 obj << /T (answer) /V (";
    const data = new TextEncoder().encode(mode === "first-value" ? prefix + "NE" : prefix + "NEW) >> endobj\n3 0 obj << /T (control) /V (" + (mode === "literal" ? "CH" : mode === "dictionary" ? "CHANGED)" : "CHANGED) >> endobj"));
    for (const destination of mode === "valid" ? ["out.pdf"] : ["out.pdf", "-"]) {
      const args = ["in.pdf", "fill_form", "data.fdf", "output", destination];
      const files = new Map([["in.pdf", input], ["data.fdf", data], ["out.pdf", keep]]);
      let exitCode: number, stderr = "", stdout = "", output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
        const carrier = createCommandArguments(args);
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        exitCode = result.exitCode;
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
        expect(await readFuseFile(fs, "/data.fdf")).toEqual(data);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const result = await runPdftkCli(args, files);
        ({ exitCode, stderr, stdout } = result);
        expect(result.stdoutBytes).toBeUndefined();
        output = files.get("out.pdf")!;
        expect(files.get("in.pdf")).toEqual(original);
        expect(files.get("data.fdf")).toEqual(data);
        expect(files.size).toBe(3);
      }
      expect(stdout).toBe("");
      if (mode !== "valid") {
        expect(exitCode, stderr).toBe(1);
        expect(stderr).toContain("Failed to open form data file");
        expect(output).toEqual(keep);
      } else {
        expect(exitCode, stderr).toBe(0);
        const filled = PdfDocument.load(output);
        expect(filled.getFormFields().map(field => [field.name, field.value])).toEqual([["answer", "NEW"], ["control", "CHANGED"]]);
        const text = filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
        for (const value of ["Unrelated page content", "NEW", "CHANGED"]) expect(text).toContain(value);
        const bitmap = filled.getPage(0).renderToBitmap({ scale: 1 }), before = doc.getPage(0).renderToBitmap({ scale: 1 });
        expect(bitmap.data).not.toEqual(before.data);
        expect(bitmap.data.slice(0, bitmap.width * 60 * 4)).toEqual(before.data.slice(0, before.width * 60 * 4));
      }
    }
  });
}
