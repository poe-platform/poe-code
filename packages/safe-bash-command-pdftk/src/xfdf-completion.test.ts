import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// Exercise the parser and command error boundary together before package publication.
vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

for (const retained of [false, true]) {
  it.each(["value", "containers", "root", "tag", "mismatched", "valid"])(`fills XFDF atomically: %s (retained=${retained})`, async mode => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 150]);
    page.drawText("Unrelated page content", { x: 10, y: 120, size: 12 });
    const fields = ["answer", "control"].map((name, index) => doc.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString(name), V: cosString("OLD"),
      DA: cosString("/Helv 12 Tf 0 g"), Rect: cosArray([10, 10 + index * 40, 250, 40 + index * 40].map(v => cosNumber(v))),
    })));
    dictSet(page.pageDict, "Annots", cosArray(fields));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
    const input = doc.save(), original = input.slice(), keep = new TextEncoder().encode("KEEP");
    const prefix = '<?xml version="1.0"?><xfdf xmlns="http://ns.adobe.com/xfdf/"><fields><field name="answer"><value>NEW';
    const tail = mode === "mismatched" ? '</field></field></fields></xfdf>'
      : '</value></field>' + (mode === "containers" ? "" : '<field name="control"><value>' + (mode === "value" ? "CH" : 'CHANGED</value></field></fields>' + (mode === "root" ? "" : mode === "tag" ? '</xfdf' : '</xfdf>')));
    const data = new TextEncoder().encode(prefix + tail);
    for (const destination of (mode === "valid" || mode === "mismatched") ? ["out.pdf"] : ["out.pdf", "-"]) {
      const args = ["in.pdf", "fill_form", "data.xfdf", "output", destination];
      const files = new Map([["in.pdf", input], ["data.xfdf", data], ["out.pdf", keep]]);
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
        expect(await readFuseFile(fs, "/data.xfdf")).toEqual(data);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const result = await runPdftkCli(args, files);
        ({ exitCode, stderr, stdout } = result);
        expect(result.stdoutBytes).toBeUndefined();
        output = files.get("out.pdf")!;
        expect(files.get("in.pdf")).toEqual(original);
        expect(files.get("data.xfdf")).toEqual(data);
        expect(files.size).toBe(3);
      }
      expect(stdout).toBe("");
      if (mode !== "valid" && mode !== "mismatched") {
        expect(exitCode, stderr).toBe(1);
        expect(stderr).toContain("Failed to open form data file");
        expect(output).toEqual(keep);
      } else {
        expect(exitCode, stderr).toBe(0);
        const filled = PdfDocument.load(output);
        expect(filled.getFormFields().map(field => [field.name, field.value])).toEqual([["answer", mode === "mismatched" ? "OLD" : "NEW"], ["control", mode === "mismatched" ? "OLD" : "CHANGED"]]);
        const text = filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
        for (const value of mode === "mismatched" ? ["Unrelated page content"] : ["Unrelated page content", "NEW", "CHANGED"]) expect(text).toContain(value);
        if (mode === "valid") expect(filled.getPage(0).renderToBitmap({ scale: 1 }).data).not.toEqual(doc.getPage(0).renderToBitmap({ scale: 1 }).data);
      }
    }
  });
}

it("returns a synchronous command error for incomplete XFDF", () => {
  const doc = PdfDocument.create(); doc.addPage();
  const input = doc.save(), data = new TextEncoder().encode('<xfdf><fields><field name="answer"><value>NEW</value></field>'), keep = new TextEncoder().encode("KEEP");
  const files = new Map([["in.pdf", input], ["data.xfdf", data], ["out.pdf", keep]]);
  const result = runPdftkCliSync(["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("incomplete XFDF");
  expect(result.stdout).toBe("");
  expect(files.get("out.pdf")).toEqual(keep);
});
