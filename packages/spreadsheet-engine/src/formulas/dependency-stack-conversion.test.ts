import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readXlsx, createXlsxWriter } from "@poe-code/xlsx-ast";
import { createEngine } from "../engine.js";
import { createVfsOutput } from "../io/publication.js";
import { expect, it } from "vitest";
import { recalculateWorkbook } from "./recalculation.js";

it("saves every reverse-chain cache through XLSX conversion and preserves an existing output on refusal or cancellation", async () => {
  const size = 2000;
  const sheet = utils.aoa_to_sheet(Array.from({ length: size }, (_, row) => [
    { t: "n", v: 999999, f: row === size - 1 ? "1" : `A${row + 2}+1` }
  ]));
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Chain Ω");
  utils.book_append_sheet(source, utils.aoa_to_sheet([[
    { t: "n", v: 999999, f: "'Chain Ω'!A1" },
    { t: "n", v: 999999, f: "SUM('Chain Ω'!A1:A10)" }
  ]]), "Summary");
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  const guard = new TextEncoder().encode("existing output remains intact");
  try {
    await writeFuseFile(fs, "/input.xlsx", input);
    for (const mode of ["success", "depth", "work", "cancel"] as const) {
      const controller = new AbortController();
      await writeFuseFile(fs, "/output.xlsx", guard);
      let evaluated = 0;
      const engine = createEngine({
        codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], probeContent: () => true,
          read: readXlsx, write: createXlsxWriter("2008") }],
        filesystem: {
          async read(uri) { return [await readFuseFile(fs, uri)]; },
          async write(uri, bytes) { await writeFuseFile(fs, uri, bytes); },
          openOutput: createVfsOutput(fs)
        },
        limits: mode === "depth" ? { formulaDependencyDepth: 100 } : mode === "work" ? { workbookWork: 100 } : {},
        formulas: { recalculate(book, context, options) {
          return recalculateWorkbook(book, context, options, undefined, undefined, () => {
            if (++evaluated === 1 && mode === "cancel") setTimeout(() => controller.abort(new Error("stop conversion")), 0);
          });
        } }
      });
      try {
        const result = engine.convert({ input: { kind: "resource", uri: "/input.xlsx" },
          destination: { kind: "resource", uri: "/output.xlsx" }, recalc: true }, { signal: controller.signal });
        if (mode === "cancel") {
          await expect(result).rejects.toThrow("stop conversion");
          expect(evaluated).toBeGreaterThan(0);
          expect(evaluated).toBeLessThan(size);
        } else if (mode === "success") expect((await result).exitCode).toBe(0);
        else await expect(result).rejects.toThrow(mode === "depth" ? "dependency depth limit" : "work limit");
      } finally { await engine.dispose(); }
      const bytes = await readFuseFile(fs, "/output.xlsx");
      if (mode !== "success") expect(bytes).toEqual(guard);
      else {
        const saved = read(bytes);
        for (let row = 0; row < size; row++) expect(saved.Sheets["Chain Ω"]![`A${row + 1}`]!.v).toBe(size - row);
        expect([saved.Sheets.Summary!.A1!.v, saved.Sheets.Summary!.B1!.v]).toEqual([size, size * 10 - 45]);
      }
      expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    }
  } finally {
    await fs.destroy();
  }
});
