import { expect, it } from "vitest";
import { PdfDocument, cosBool, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const operation of ["update_info", "update_info_utf8"]) {
  for (const api of ["retained", "async", "sync"]) {
    it(`${api} honors ${operation} text encoding and report round trips`, async () => {
      const utf8 = operation.endsWith("_utf8");
      const literal = "&#65; &#x1F600; &amp; &apos; &lt; &gt; &quot; &amp;#66; Łódź 中文 😀";
      const expected = utf8 ? literal : "A 😀 & ' < > \" &#66; Łódź 中文 😀";
      const key = utf8 ? "Custom&#65;" : "CustomA";
      const doc = PdfDocument.create(); doc.addPage(); doc.addPage(); doc.setAuthor("Untouched");
      const info = doc.cos.resolveDict(doc.cos.infoRef)!;
      dictSet(info, "Count", cosNumber(42)); dictSet(info, "Flag", cosBool(true));
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      const files = new Map([["in.pdf", doc.save()]]);
      const run = async (args: string[]) => {
        if (api !== "retained") {
          const result = await (api === "sync" ? runPdftkCliSync(args, files) : runPdftkCli(args, files));
          expect(result.exitCode, result.stderr).toBe(0);
          return result.stdout;
        }
        for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
        const carrier = createCommandArguments(args); let stdout = "", stderr = "";
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" },
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode, stderr).toBe(0);
        const output = args.indexOf("output");
        if (output >= 0) files.set(args[output + 1]!, await readFuseFile(fs, "/" + args[output + 1]!));
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        return stdout;
      };
      files.set("info", new TextEncoder().encode([
        "InfoBegin", "InfoKey: Title", `InfoValue: Invoice ${literal}`,
        "InfoBegin", "InfoKey: Custom&#65;", `InfoValue: ${literal}`,
        "BookmarkBegin", `BookmarkTitle: Guide ${literal}`, "BookmarkLevel: 1", "BookmarkPageNumber: 1",
        "BookmarkBegin", `BookmarkTitle: Child ${literal}`, "BookmarkLevel: 2", "BookmarkPageNumber: 2",
        "PageLabelBegin", "PageLabelNewIndex: 1", "PageLabelStart: 1", `PageLabelPrefix: ${literal}`, "PageLabelNumStyle: DecimalArabicNumerals",
      ].join("\n")));
      await run(["in.pdf", operation, "info", "output", "out.pdf"]);
      const updated = PdfDocument.load(files.get("out.pdf")!);
      expect(updated.getMetadata()).toMatchObject({ title: `Invoice ${expected}`, author: "Untouched" });
      expect(updated.pageCount).toBe(2);
      const updatedInfo = updated.cos.resolveDict(updated.cos.infoRef)!;
      expect(dictGet(updatedInfo, "Count")).toMatchObject({ kind: "number", value: 42 });
      expect(dictGet(updatedInfo, "Flag")).toMatchObject({ kind: "boolean", value: true });
      const report = await run(["out.pdf", "dump_data_utf8"]);
      expect(report).toContain(`InfoKey: ${key}\nInfoValue: ${expected}\n`);
      expect(report).toContain(`BookmarkTitle: Guide ${expected}\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n`);
      expect(report).toContain(`BookmarkTitle: Child ${expected}\nBookmarkLevel: 2\nBookmarkPageNumber: 2\n`);
      expect(report).toContain(`PageLabelPrefix: ${expected}\n`);
      files.set("roundtrip", new TextEncoder().encode(await run(["out.pdf", utf8 ? "dump_data_utf8" : "dump_data"])));
      await run(["out.pdf", operation, "roundtrip", "output", "again.pdf"]);
      expect(await run(["again.pdf", "dump_data_utf8"])).toBe(report);
    });
  }
}
