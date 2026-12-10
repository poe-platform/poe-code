import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

for (const utf8 of [false, true]) {
  for (const outputFile of [false, true]) {
    it(`matches pdftk-java annotation records (${utf8 ? "UTF-8" : "entities"}, ${outputFile ? "file" : "stdout"})`, async () => {
      const doc = PdfDocument.create(), first = doc.addPage(), second = doc.addPage();
      const uri = cosDict({ S: cosName("URI"), URI: cosString("https://example.org/é") });
      dictSet(first.dict, "Annots", cosArray([
        cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([72, 560, 200, 580].map(value => cosNumber(value))), Contents: cosString("next"), F: cosNumber(4), Dest: cosArray([second.ref, cosName("Fit")]) }),
        cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([1.25, -2.5, 30, 40.75].map(value => cosNumber(value))), A: cosDict({ S: cosName("GoTo"), D: cosArray([second.ref, cosName("Fit")]), Next: uri }) }),
      ]));
      dictSet(second.dict, "Annots", cosArray([
        cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([0, 10, 20, 30].map(value => cosNumber(value))), A: uri }),
      ]));
      const input = doc.save(), operation = utf8 ? "dump_data_annots_utf8" : "dump_data_annots";
      const args = ["in.pdf", operation, ...(outputFile ? ["output", "annots.txt"] : [])];
      const expected = [
        "NumberOfPages: 2",
        "---", "AnnotSubtype: Link", "AnnotRect: 72.0 560.0 200.0 580.0", "AnnotPageNumber: 1",
        "---", "AnnotSubtype: Link", "AnnotRect: 1.25 -2.5 30.0 40.75", "AnnotPageNumber: 1",
        "AnnotActionSubtype: URI", `AnnotActionURI: https://example.org/${utf8 ? "é" : "&#233;"}`,
        "---", "AnnotSubtype: Link", "AnnotRect: 0.0 10.0 20.0 30.0", "AnnotPageNumber: 2",
        "AnnotActionSubtype: URI", `AnnotActionURI: https://example.org/${utf8 ? "é" : "&#233;"}`, "",
      ].join("\n");
      const files = new Map([["in.pdf", input]]), buffered = await runPdftkCli(args, files);
      expect(buffered.exitCode).toBe(0); expect(buffered.stderr).toBe("");
      expect(outputFile ? new TextDecoder().decode(files.get("annots.txt")) : buffered.stdout).toBe(expected);

      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), out: Uint8Array[] = [], err: Uint8Array[] = [];
      const streamed = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { out.push(bytes.slice()); } }, stderr: { async write(bytes) { err.push(bytes.slice()); } } });
      expect(streamed.exitCode).toBe(0); expect(err).toEqual([]);
      expect(outputFile ? new TextDecoder().decode(await readFuseFile(fs, "/annots.txt")) : out.map(bytes => new TextDecoder().decode(bytes)).join("")).toBe(expected);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  }
}
