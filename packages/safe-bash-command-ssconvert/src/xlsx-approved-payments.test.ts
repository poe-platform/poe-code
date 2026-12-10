import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it("preserves the approved payments, release total and Excel FILTER formula on repeated saves", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payments.xlsx", new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/approved-payments.xlsx", import.meta.url))));
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    for (const [input, output] of [["payments.xlsx", "saved.xlsx"], ["saved.xlsx", "saved-again.xlsx"]]) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs: fs,
        ...createCommandArguments([input!, output!]),
        signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      const bytes = await readFuseFile(fs, `/${output}`);
      const book = await readXlsx(bytes, context);
      for (const [row, column, value] of [[1, 4, 400], [2, 4, 250], [1, 6, 650]]) {
        expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)?.value)
          .toEqual({ kind: "number", value });
      }
      const sheet = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml"));
      expect(sheet).toContain("_xlfn._xlws.FILTER(C2:C4,B2:B4=1,0)");
      expect(sheet).toContain('ref="E2:E3"');
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
