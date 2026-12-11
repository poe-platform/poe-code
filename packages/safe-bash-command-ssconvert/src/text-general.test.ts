import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { createSsconvertCommand as createCompatibilityCommand } from "./command.js";
import { createEngine } from "./engine.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { excelTextGeneralNumber } from "./text-general.js";

// Excel-authored cached TEXT results: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/TEXT.xlsx, NUMBERS!H3:H21. Exercise both signs.
const examples: readonly (readonly [number, string])[] = [
  [12, "12"], [1 / 3, "0.333333333"], [12345.6789, "12345.6789"], [0, "0"],
  [123456789012, "1.23457E+11"], [1.2e-16, "1.2E-16"], [1.23456e19, "1.23456E+19"],
  [25000000000, "25000000000"], [250000000000, "2.5E+11"], [1e16, "1E+16"],
  [1e-16, "1E-16"], [2.7e-18, "2.7E-18"], [2.5e-10, "2.5E-10"],
  [2.5e-9, "2.5E-09"], [1e-8, "0.00000001"], [1e9, "1000000000"]
];

it.each(examples)("formats Excel TEXT General %s as %s", (value, expected) => {
  expect(excelTextGeneralNumber(value)).toBe(expected);
  if (value !== 0) expect(excelTextGeneralNumber(-value)).toBe("-" + expected);
});

it.each([
  [1e-9, "0.000000001"], [1e-10, "1E-10"], [1e10, "10000000000"],
  [99999999999, "99999999999"], [1e11, "1E+11"], [-0, "0"],
  [Number.MIN_VALUE, "4.94066E-324"], [Number.MAX_VALUE, "1.79769E+308"]
] as const)("formats General threshold %s as %s", (value, expected) => {
  expect(excelTextGeneralNumber(value)).toBe(expected);
});

it.each(["command", "compatibility", "sdk"])("recalculates Excel TEXT General with live formulas through %s", async route => {
  const signed = examples.flatMap(([value, text]) => value === 0 ? [[value, text] as const]
    : [[value, text] as const, [-value, "-" + text] as const]);
  const sheet = utils.aoa_to_sheet(signed.map(([value]) => [value]));
  for (const [row, [value]] of signed.entries()) {
    if (Math.abs(value) === 1 / 3) sheet[`A${row + 1}`]!.f = value < 0 ? "-1/3" : "1/3";
  }
  const formats = ["General", "gEnErAl", "0.000000000", "0.00000000"];
  for (let row = 0; row < signed.length; row++) {
    for (const [index, pattern] of formats.entries()) {
      sheet[utils.encode_cell({ r: row, c: index + 1 })] = { t: "s", v: "stale", f: `TEXT(A${row + 1},"${pattern}")` };
    }
    sheet[`F${row + 1}`] = { t: "n", v: 999, f: `A${row + 1}` };
  }
  sheet["!ref"] = `A1:F${signed.length}`;
  const book = utils.book_new(); utils.book_append_sheet(book, sheet, "Numbers");
  const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const signal = new AbortController().signal;
  let output: Uint8Array;
  if (route === "sdk") {
    const engine = createEngine({ formats: [xlsxFormat] }), chunks: Uint8Array[] = [];
    try {
      const result = await engine.convert({ input: { kind: "stream", source: [input] },
        importType: "Gnumeric_Excel:xlsx", exportType: "Gnumeric_Excel:xlsx", recalc: true,
        destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } }
      }, { signal });
      expect(result.exitCode).toBe(0);
      expect(result.diagnostics).toEqual([]);
      output = Buffer.concat(chunks);
    } finally { await engine.dispose(); }
  } else {
    const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
    try {
      await writeFuseFile(fs, "/input.xlsx", input);
      const command = route === "command" ? createSsconvertCommand : createCompatibilityCommand;
      const result = await command({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--recalc", "input.xlsx", "output.xlsx"]),
        signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      expect(errors).toEqual([]);
      output = await readFuseFile(fs, "/output.xlsx");
    } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
  }
  const saved = read(output).Sheets.Numbers!;
  for (const [row, [value, general]] of signed.entries()) {
    expect(saved[`A${row + 1}`]).toMatchObject({ t: "n", v: value });
    expect(saved[`A${row + 1}`]!.f).toBe(sheet[`A${row + 1}`]!.f);
    expect(saved[`F${row + 1}`]).toMatchObject({ t: "n", v: value, f: `A${row + 1}` });
    for (const [index] of formats.entries()) {
      const address = utils.encode_cell({ r: row, c: index + 1 });
      const decimals = index === 2 ? 9 : 8, fixed = value.toFixed(decimals);
      expect(saved[address], address).toMatchObject({ t: "s", f: sheet[address]!.f,
        v: index < 2 ? general : Number(fixed) === 0 ? (0).toFixed(decimals) : fixed });
    }
  }
});
