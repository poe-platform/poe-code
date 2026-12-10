import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

// Excel reference: IronCalc/IronCalc at 4b72c356200583572b2de0327710f81515b5604c,
// xlsx/tests/calc_tests/STATISTICAL/T_TEST.xlsx (reduced to integer and fractional controls).
it.each(["t-test-calibration", "t-test-reference"])(
  "preserves T.TEST probabilities and the calibration review in %s after recalculation", async fixture => {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
    await writeFuseFile(fs, "/input.xlsx", input);
    const original = await readXlsx(input, context);
    const errors: string[] = [];
    const cleanups: (() => void | Promise<void>)[] = [];
    try {
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs: fs,
        ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
        signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
      for (const sheet of original.sheets) {
        const recalculated = output.sheets.find(candidate => candidate.name === sheet.name)!;
        for (const cell of sheet.cells.filter(cell => cell.formula)) {
          const actual = recalculated.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!;
          expect(actual.formula).toBe(cell.formula);
          if (cell.value.kind === "number") {
            const expected = { kind: "number", value: expect.closeTo(cell.value.value, 13) };
            expect(actual).toMatchObject({ value: expected, cachedResult: expected });
          } else {
            expect(actual).toMatchObject({ value: cell.value, cachedResult: cell.value });
          }
        }
      }
      expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    } finally {
      for (const cleanup of cleanups.reverse()) await cleanup();
    }
  }
);
