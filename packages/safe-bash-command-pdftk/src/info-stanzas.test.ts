import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftkCommand, runPdftkCli } from "./index.js";

for (const operation of ["update_info", "update_info_utf8"]) {
  for (const retained of [false, true]) {
    it(`${operation} accepts optional InfoBegin in ${retained ? "streamed" : "buffered"} updates`, async () => {
      const doc = PdfDocument.create(); doc.addPage(); doc.setAuthor("Preserved author");
      const input = doc.save();
      const data = new TextEncoder().encode([
        "InfoKey: Title", "InfoValue: First title",
        "BookmarkBegin", "BookmarkTitle: Chapter", "BookmarkLevel: 1", "BookmarkPageNumber: 1",
        "InfoKey: Title", "InfoValue: Łódź &#128512;",
        "InfoBegin", "InfoKey: Subject", "InfoValue: Explicit stanza",
        "PageLabelBegin", "PageLabelPrefix: Appendix", "PageLabelNewIndex: 1", "PageLabelStart: 1", "PageLabelNumStyle: DecimalArabicNumerals",
        "InfoKey: Keywords", "InfoValue: Optional marker",
        "PageMediaBegin", "PageMediaNumber: 1", "PageMediaRotation: 90",
        "InfoKey: Creator", "InfoValue: Updated creator",
        "InfoKey: Producer", "InfoValue: Consecutive stanza",
      ].join("\r\n"));
      const args = ["in.pdf", operation, "info", "output", "out.pdf"];
      let output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/info", data);
        const carrier = createCommandArguments(args); let stderr = "";
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode, stderr).toBe(0);
        output = await readFuseFile(fs, "/out.pdf");
      } else {
        const files = new Map([["in.pdf", input], ["info", data]]);
        const result = await runPdftkCli(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        output = files.get("out.pdf")!;
      }
      const updated = PdfDocument.load(output);
      expect(updated.getMetadata()).toMatchObject({
        title: operation === "update_info_utf8" ? "Łódź &#128512;" : "Łódź 😀", author: "Preserved author", subject: "Explicit stanza",
        keywords: "Optional marker", creator: "Updated creator", producer: "Consecutive stanza",
      });
      const report = await runPdftkCli(["out.pdf", "dump_data_utf8"], new Map([["out.pdf", output]]));
      expect(report.stdout).toContain("BookmarkTitle: Chapter");
      expect(report.stdout).toContain("PageLabelPrefix: Appendix");
      expect(report.stdout).toContain("PageMediaRotation: 90");
    });
  }
}
