import { expect, it } from "vitest";
import { PdfDocument, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";
import cases from "./fixtures/info-value-whitespace.json" with { type: "json" };

for (const operation of ["update_info", "update_info_utf8"]) {
  for (const api of ["retained", "buffered"]) {
    it(`${api} preserves ${operation} InfoValue whitespace and explicit empty strings`, async () => {
      const doc = PdfDocument.create(); doc.addPage(); doc.setTitle("Original"); doc.setAuthor("Untouched");
      const info = doc.cos.resolveDict(doc.cos.infoRef)!;
      dictSet(info, "CustomTicket", cosString("Original"));
      dictSet(info, "AuditInteger", cosNumber(7)); dictSet(info, "Trapped", cosName("False"));
      const input = doc.save();
      for (const test of cases) {
        const expected = operation === "update_info" ? test.ascii ?? test.expected : test.expected;
        const keys = ["Title", "CustomTicket", "NotPreviouslySet"];
        const data = new TextEncoder().encode(keys.map(key =>
          `InfoBegin\nInfoKey: ${key}\nInfoValue:${test.suffix}${test.ending}`
        ).join("\n"));
        const files = new Map([["in.pdf", input], ["info", data]]);
        const args = ["in.pdf", operation, "info", "output", "out.pdf"];
        if (api === "retained") {
          const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
          for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
          const carrier = createCommandArguments(args); let stderr = "";
          const result = await createPdftkCommand().execute({
            command: "pdftk", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" },
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          expect(result.exitCode, stderr).toBe(0);
          files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
          expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
          expect(await readFuseFile(fs, "/info")).toEqual(data);
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        } else {
          const result = await runPdftkCli(args, files);
          expect(result.exitCode, result.stderr).toBe(0);
        }
        const updated = PdfDocument.load(files.get("out.pdf")!);
        const updatedInfo = updated.cos.resolveDict(updated.cos.infoRef)!;
        for (const key of keys) {
          const value = dictGet(updatedInfo, key);
          expect(value?.kind, `${test.name}: ${key}`).toBe("string");
          if (value?.kind !== "string") throw new Error("expected stored PDF text");
          expect(decodePdfString(value), `${test.name}: ${key}`).toBe(expected);
        }
        expect(updated.getMetadata().author).toBe("Untouched");
        expect(dictGet(updatedInfo, "AuditInteger")).toMatchObject({ kind: "number", value: 7 });
        expect(dictGet(updatedInfo, "Trapped")).toMatchObject({ kind: "name", decoded: "False" });
        expect(updated.pageCount).toBe(1);
        expect(files.get("in.pdf")).toEqual(input); expect(files.get("info")).toEqual(data);
      }
    });
  }
}
