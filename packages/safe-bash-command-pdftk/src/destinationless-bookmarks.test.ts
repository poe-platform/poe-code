import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, PdfMemoryBudget, decodePdfString, dictGet, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftkCommand, runPdftkCli } from "./index.js";

// Recorded PDFtk 3.3.3 report: a heading has page zero, its child has page two.
// The named fixture replaces the child action target with a name-tree destination.
const nativeReport = readFileSync(new URL("./fixtures/destinationless-native-report.txt", import.meta.url), "utf8");
const bookmarks = "BookmarkBegin\nBookmarkTitle: BASE ROOT\nBookmarkLevel: 1\nBookmarkPageNumber: 0\nBookmarkBegin\nBookmarkTitle: BASE CHILD\nBookmarkLevel: 2\nBookmarkPageNumber: 2\n";

for (const retained of [false, true]) {
  for (const suffix of ["", "_utf8"]) {
    it.each(["destinationless.pdf", "destinationless-named.pdf"])(`${retained ? "retained" : "buffered"} reports and imports headings${suffix}: %s`, async fixture => {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url)));
      const files = new Map([["in.pdf", input]]);
      const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      async function run(args: string[]) {
        if (!retained) {
          const result = await runPdftkCli(args, files);
          expect(result.exitCode, result.stderr).toBe(0);
          return result.stdout;
        }
        const carrier = createCommandArguments(args); let stdout = "", stderr = "";
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" },
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect(memoryBudget.liveBytes).toBe(0);
        return stdout;
      }
      try {
        const report = await run(["in.pdf", `dump_data${suffix}`]);
        expect(report).toContain(bookmarks);
        for (const data of [nativeReport, report, bookmarks]) {
          const bytes = new TextEncoder().encode(data);
          files.set("info", bytes); await writeFuseFile(fs, "/info", bytes);
          await run(["in.pdf", `update_info${suffix}`, "info", "output", "out.pdf"]);
          const output = retained ? await readFuseFile(fs, "/out.pdf") : files.get("out.pdf")!;
          const doc = PdfDocument.load(output), original = PdfDocument.load(input);
          const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
          const outlinesRef = dictGet(catalog, "Outlines"), outlines = doc.cos.resolveDict(outlinesRef)!;
          const parentRef = dictGet(outlines, "First"), parent = doc.cos.resolveDict(parentRef)!;
          const childRef = dictGet(parent, "First"), child = doc.cos.resolveDict(childRef)!;
          expect(dictGet(parent, "Dest")).toBeUndefined(); expect(dictGet(parent, "A")).toBeUndefined();
          expect(serializeCosNodeBytes(dictGet(parent, "Parent")!)).toEqual(serializeCosNodeBytes(outlinesRef!));
          expect(serializeCosNodeBytes(dictGet(outlines, "Last")!)).toEqual(serializeCosNodeBytes(parentRef!));
          expect(serializeCosNodeBytes(dictGet(parent, "Last")!)).toEqual(serializeCosNodeBytes(childRef!));
          expect(serializeCosNodeBytes(dictGet(child, "Parent")!)).toEqual(serializeCosNodeBytes(parentRef!));
          expect(dictGet(child, "Dest")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: doc.getPage(1).ref.objectNumber, generationNumber: 0 }, { kind: "name", decoded: "XYZ" }, { kind: "null" }, { kind: "null" }, { kind: "null" }] });
          for (const [item, title] of [[parent, "BASE ROOT"], [child, "BASE CHILD"]] as const) {
            const node = dictGet(item, "Title"); expect(node?.kind).toBe("string");
            if (node?.kind === "string") expect(decodePdfString(node)).toBe(title);
          }
          expect(await run(["out.pdf", `dump_data${suffix}`])).toContain(bookmarks);
          for (let i = 0; i < original.pageCount; i++) expect(doc.getPage(i).getRawContentStream()).toEqual(original.getPage(i).getRawContentStream());
        }
        expect(retained ? await readFuseFile(fs, "/in.pdf") : files.get("in.pdf")).toEqual(input);
      } finally { memoryBudget.close(); await fs.destroy(); }
    });
  }
}
