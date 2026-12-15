import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { PdfDocument, PdfMemoryBudget, dictGet, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftkCommand, runPdftkCliSync } from "./index.js";
import cases from "./fixtures/incomplete-labels.json" with { type: "json" };

const source = new Uint8Array(readFileSync(new URL("./fixtures/label-metadata.pdf", import.meta.url)));
for (const retained of [false, true]) for (const operation of ["update_info", "update_info_utf8"]) {
  it.each(cases)(`${operation} retained=${retained}: $name`, async ({ name, records, labels }) => {
    const data = new TextEncoder().encode((name === "empty" ? "" : "InfoBegin\nInfoKey: Title\nInfoValue: NEW\n") + records);
    const args = ["in.pdf", operation, "info", "output", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", source); await writeFuseFile(fs, "/info", data);
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand().execute({
        command: "pdftk", args: carrier.args, argumentValues: carrier, fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" },
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect(result.exitCode, stderr).toBe(0); output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(source);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(memoryBudget.liveBytes).toBe(0); memoryBudget.close(); await fs.destroy();
    } else {
      const files = new Map([["in.pdf", source], ["info", data]]);
      const result = runPdftkCliSync(args, files);
      expect(result.exitCode, result.stderr).toBe(0); output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(source);
    }
    // An independent parser resolves the actual number tree and effective labels.
    const parsed = await PDFDocument.load(output);
    const nums = parsed.catalog.lookup(PDFName.of("PageLabels"), PDFDict).lookup(PDFName.of("Nums"), PDFArray);
    const effective = parsed.getPages().map((_, page) => {
      let at = 0;
      while (at + 2 < nums.size() && nums.lookup(at + 2, PDFNumber).asNumber() <= page) at += 2;
      const range = nums.lookup(at + 1, PDFDict), prefix = range.lookupMaybe(PDFName.of("P"), PDFString)?.decodeText() ?? "";
      const value = (range.lookupMaybe(PDFName.of("St"), PDFNumber)?.asNumber() ?? 1) + page - nums.lookup(at, PDFNumber).asNumber();
      const style = range.lookupMaybe(PDFName.of("S"), PDFName)?.decodeText();
      if (style === "r") { expect(value).toBe(9); return prefix + "ix"; }
      expect(style === undefined || style === "D").toBe(true);
      return prefix + (style === "D" ? String(value) : "");
    });
    expect(effective).toEqual(labels);
    const before = PdfDocument.load(source), after = PdfDocument.load(output);
    expect(after.getMetadata().title).toBe(name === "empty" ? "BASE" : "NEW");
    const originalInfo = before.cos.resolveDict(before.cos.infoRef!)!, updatedInfo = after.cos.resolveDict(after.cos.infoRef!)!;
    for (const key of ["Author", "AuditInteger", "Trapped", "CreationDate", "CustomTicket"]) {
      expect(serializeCosNodeBytes(dictGet(updatedInfo, key)!)).toEqual(serializeCosNodeBytes(dictGet(originalInfo, key)!));
    }
    for (let i = 0; i < 3; i++) expect(after.getPage(i).getRawContentStream()).toEqual(before.getPage(i).getRawContentStream());
    for (const id of [11, 12, 13, 14, 15]) {
      const ref = { kind: "ref" as const, objectNumber: id, generationNumber: 0 };
      expect(serializeCosNodeBytes(after.cos.resolveDict(ref)!)).toEqual(serializeCosNodeBytes(before.cos.resolveDict(ref)!));
    }
  });
}
