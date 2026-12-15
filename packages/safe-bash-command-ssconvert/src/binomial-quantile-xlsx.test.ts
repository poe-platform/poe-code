import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

it("recalculates exact binomial boundaries through published dependencies and repeated saves", async () => {
  // Exact sums of C(n,j)/2^n, including central and tail boundaries.
  const cases = [
    [1, 0, 1 / 2, 1], [4, 2, 11 / 16, 15 / 16],
    [12, 6, 2510 / 4096, 3302 / 4096], [16, 7, 26333 / 65536, 39203 / 65536],
    [20, 0, 1 / 1048576, 21 / 1048576], [20, 19, 1048575 / 1048576, 1]
  ] as const;
  const probes = cases.flatMap(([n, k, alpha, nextCdf]) => [-1, 0, 1].map(direction =>
    ({ n, alpha: alpha + direction * 2 ** -24, quantile: direction > 0 ? k + 1 : k, cdf: direction > 0 ? nextCdf : alpha })));
  const sheet = utils.aoa_to_sheet(probes.map(({ n, alpha }) => [n, alpha]));
  for (let row = 1; row <= probes.length; row++) {
    sheet[`C${row}`] = { t: "n", f: `_xlfn.BINOM.INV(A${row},0.5,B${row})` };
    sheet[`D${row}`] = { t: "n", f: `CRITBINOM(A${row},0.5,B${row})` };
    sheet[`E${row}`] = { t: "n", f: `_xlfn.BINOM.DIST(C${row},A${row},0.5,TRUE)` };
    sheet[`F${row}`] = { t: "n", f: `_xlfn.BINOM.DIST(D${row},A${row},0.5,TRUE)` };
  }
  sheet["!ref"] = `A1:F${probes.length}`;
  const book = utils.book_new(); utils.book_append_sheet(book, sheet, "S");
  const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const uncached = read(input.slice(), { xlfn: true, sheetStubs: true }).Sheets.S!;
  for (let row = 1; row <= probes.length; row++) for (const column of ["C", "D", "E", "F"]) {
    expect(uncached[`${column}${row}`]!.f).toBe(sheet[`${column}${row}`]!.f);
    expect(uncached[`${column}${row}`]!.v).toBeUndefined();
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const command = createSsconvertCommand({ formats: [xlsxFormat, odsFormat] });
  let source = "input.xlsx";
  for (const target of ["first.xlsx", "repeated.xlsx", "roundtrip.ods", "roundtrip.xlsx"]) {
    const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    try {
      const result = await command.execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", source, target]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      // ODS imports report retained format-specific records that XLSX cannot export.
      if (source.endsWith(".xlsx")) expect(errors.join("")).toBe("");
      if (target.endsWith(".xlsx")) {
        const saved = read(await readFuseFile(fs, `/${target}`), { xlfn: true }).Sheets.S!;
        for (const [index, { n, alpha, quantile, cdf }] of probes.entries()) {
          const row = index + 1;
          expect(saved[`A${row}`]).toMatchObject({ t: "n", v: n });
          expect(saved[`B${row}`]).toMatchObject({ t: "n", v: alpha });
          for (const column of ["C", "D", "E", "F"]) {
            const address = `${column}${row}`;
            expect(saved[address], `${target}:${address}`).toMatchObject({ t: "n", f: sheet[address]!.f });
            if (column === "C" || column === "D") expect(saved[address]!.v, `${target}:${address}`).toBe(quantile);
            else expect(saved[address]!.v).toBeCloseTo(cdf, 14);
          }
        }
      }
    } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
    source = target;
  }
  expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
});
