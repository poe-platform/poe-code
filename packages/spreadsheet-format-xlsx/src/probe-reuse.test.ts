import { expect, it } from "vitest";
import { utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { xlsxFormat } from "./index.js";

const workbook = utils.book_new();
utils.book_append_sheet(workbook, utils.aoa_to_sheet([["Angle"], [99], [100], [101], [719]]), "Data");
const bytes: Uint8Array = write(workbook, { type: "buffer", bookType: "xlsx" });

it.each([false, true])("autodetection reuses one validated archive scan (working storage=%s)", async stored => {
  const fs = createMemoryFuseFileSystem();
  const engine = createEngine({ formats: [xlsxFormat, csvFormat],
    ...(stored ? { workingFiles: { fs, directory: "/", cacheBytes: 16384 } } : {}) });
  async function convert(filename: string, importType?: string) {
    const ranges: [number, number][] = [], chunks: Uint8Array[] = [];
    await engine.convert({ input: { kind: "range", filename, source: { size: bytes.length,
      async read(position, maximum) {
        ranges.push([position, maximum]);
        expect(maximum).toBeLessThanOrEqual(16384);
        return bytes.subarray(position, position + maximum);
      }
    } }, ...(importType ? { importType } : {}), exportType: "Gnumeric_stf:stf_csv",
    destination: { kind: "stream", sink: { async write(chunk) { chunks.push(chunk); } } }
    }, { signal: new AbortController().signal });
    expect(Buffer.concat(chunks).toString()).toBe("Angle\n99\n100\n101\n719\n");
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    return ranges;
  }
  try {
    const forced = await convert("numbers.xlsx", "Gnumeric_Excel:xlsx");
    for (const filename of ["numbers.xlsx", "unrecognized.data"])
      expect(await convert(filename)).toEqual(forced);
  } finally { await engine.dispose(); }
});
