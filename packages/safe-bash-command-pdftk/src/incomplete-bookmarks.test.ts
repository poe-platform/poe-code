import { expect, it } from "vitest";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictGet, dictSet, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftkCommand, runPdftkCli } from "./index.js";
import cases from "./fixtures/incomplete-bookmarks.json" with { type: "json" };

for (const operation of ["update_info", "update_info_utf8"]) {
  for (const retained of [false, true]) {
    it.each(cases)(`${operation} ${retained ? "retained" : "buffered"}: $name`, async ({ name, records, replacement }) => {
      const doc = PdfDocument.create(); doc.addPage(); doc.addPage(); doc.setAuthor("Preserved author");
      dictSet(doc.cos.resolveDict(doc.cos.infoRef!)!, "AuditInteger", cosNumber(7));
      for (let i = 0; i < 2; i++) dictSet(doc.getPage(i).pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(`0 0 ${20 + i} 30 re f\n`))));
      const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
      const root = doc.cos.allocateObject(cosDict({}));
      const first = doc.cos.allocateObject(cosDict({ Title: cosString("BASE ROOT"), Parent: root, Dest: cosArray([doc.getPage(0).ref, cosName("Fit")]) }));
      const child = doc.cos.allocateObject(cosDict({ Title: cosString("BASE CHILD"), Parent: first, Dest: cosArray([doc.getPage(1).ref, cosName("Fit")]) }));
      dictSet(doc.cos.resolveDict(root)!, "First", first); dictSet(doc.cos.resolveDict(root)!, "Last", first);
      dictSet(doc.cos.resolveDict(first)!, "First", child); dictSet(doc.cos.resolveDict(first)!, "Last", child);
      dictSet(catalog, "Outlines", root);
      dictSet(catalog, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ P: cosString("Original label") })]) }));
      const input = doc.save();
      const data = new TextEncoder().encode("InfoBegin\nInfoKey: Title\nInfoValue: NEW\n" + records);
      const args = ["in.pdf", operation, "info", "output", "out.pdf"];
      let output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024); await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/info", data);
        const carrier = createCommandArguments(args); let stderr = "";
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" },
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode, stderr).toBe(0);
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect(memoryBudget.liveBytes).toBe(0); memoryBudget.close(); await fs.destroy();
      } else {
        const files = new Map([["in.pdf", input], ["info", data]]);
        const result = await runPdftkCli(args, files);
        expect(result.exitCode, result.stderr).toBe(0); output = files.get("out.pdf")!;
        expect(files.get("in.pdf")).toEqual(input);
      }
      const updated = PdfDocument.load(output);
      expect(updated.getMetadata()).toMatchObject({ title: "NEW", author: "Preserved author" });
      expect(dictGet(updated.cos.resolveDict(updated.cos.infoRef!)!, "AuditInteger")).toMatchObject({ kind: "number", value: 7 });
      const afterCatalog = updated.cos.resolveDict(updated.cos.rootRef)!;
      expect(serializeCosNodeBytes(dictGet(afterCatalog, "PageLabels")!)).toEqual(serializeCosNodeBytes(dictGet(catalog, "PageLabels")!));
      for (let i = 0; i < 2; i++) {
        expect(serializeCosNodeBytes(updated.getPage(i).pageDict)).toEqual(serializeCosNodeBytes(doc.getPage(i).pageDict));
        expect(updated.getPage(i).getRawContentStream()).toEqual(doc.getPage(i).getRawContentStream());
      }
      const outlines = updated.cos.resolveDict(dictGet(afterCatalog, "Outlines"))!;
      const parent = updated.cos.resolveDict(dictGet(outlines, "First"))!;
      const nested = updated.cos.resolveDict(dictGet(parent, "First"))!;
      expect(serializeCosNodeBytes(dictGet(parent, "Title")!)).toEqual(serializeCosNodeBytes(cosString(replacement ? "NEW ROOT" : "BASE ROOT")));
      expect(serializeCosNodeBytes(dictGet(nested, "Title")!)).toEqual(serializeCosNodeBytes(cosString(replacement ? "NEW CHILD" : "BASE CHILD")));
      expect(dictGet(parent, "Next")).toBeUndefined(); expect(dictGet(nested, "Next")).toBeUndefined();
      if (name === "heading") { expect(dictGet(parent, "Dest")).toBeUndefined(); expect(dictGet(parent, "A")).toBeUndefined(); }
      else expect(dictGet(parent, "Dest")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: updated.getPage(0).ref.objectNumber }, expect.anything(), ...replacement ? [expect.anything(), expect.anything(), expect.anything()] : []] });
      expect(dictGet(nested, "Dest")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: updated.getPage(1).ref.objectNumber }, expect.anything(), ...replacement ? [expect.anything(), expect.anything(), expect.anything()] : []] });
    });
  }
}
