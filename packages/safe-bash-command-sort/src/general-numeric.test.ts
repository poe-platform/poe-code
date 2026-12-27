import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";

// Recorded with GNU coreutils 9.4, x86-64 extended-precision long double, LC_ALL=C.
const midpoint = "1.0000000000000000000542101086242752217003726400434970855712890625";
const aboveMidpoint = midpoint + "0".repeat(12_000) + "1";
const cases = [
  { name: "discarded decimal tail above a midpoint", args: ["-gs"], input: ["0x1.0000000000000002p0", aboveMidpoint, midpoint, "1"], output: [midpoint, "1", "0x1.0000000000000002p0", aboveMidpoint] },
  { name: "negative values and reverse field keys", args: ["-s", "-k2,2gr"], input: ["a -9007199254740993", "b -9007199254740992", "c 9.007199254740993e15", "d 9007199254740992"], output: ["c 9.007199254740993e15", "d 9007199254740992", "b -9007199254740992", "a -9007199254740993"] },
  { name: "integers beyond binary64", args: ["-gs"], input: ["9007199254740993", "9007199254740992"], output: ["9007199254740992", "9007199254740993"] },
  { name: "unique integers beyond binary64", args: ["-gu"], input: ["9007199254740993", "9007199254740992", "9007199254740992"], output: ["9007199254740992", "9007199254740993"] },
  { name: "round to even at 64 significant bits", args: ["-gu"], input: ["18446744073709551616", "18446744073709551617", "18446744073709551618"], output: ["18446744073709551616", "18446744073709551618"] },
  { name: "extended exponent range", args: ["-gs"], input: ["1e4000", "1e400", "1e-400", "1e-4000"], output: ["1e-4000", "1e-400", "1e400", "1e4000"] },
  { name: "hexadecimal and decimal equality", args: ["-gu"], input: ["0x20000000000001p0", "9007199254740992", "9007199254740993"], output: ["9007199254740992", "0x20000000000001p0"] },
  { name: "overflow and subnormal rounding", args: ["-gu"], input: ["inf", "1e5000", "0", "1e-5000", "0x1p-16445", "0x1p-16446", "0x1.0000000000000001p-16446"], output: ["0", "0x1p-16445", "inf"] },
  { name: "existing special values and ordinary numbers", args: ["-gs"], input: ["NaN", "invalid", "+inf", "-Inf", "-0", "0", ".5", "-2e1", "0x1p4"], output: ["invalid", "NaN", "-Inf", "-2e1", "-0", "0", ".5", "0x1p4", "+inf"] },
  { name: "valid hexadecimal exponent markers and signs", args: ["-gs"], input: ["0x1P+2", "0x1p2", "2", "0x1P-2"], output: ["0x1P-2", "2", "0x1P+2", "0x1p2"] },
];

for (const row of cases) for (const padding of [0, 20_000]) {
  test(`general numeric ${row.name}, padding ${padding}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const lines = (values: string[]) => values.map(value => `${value} ${"x".repeat(padding)}\n`).join("");
    const ctx: CommandContext = {
      command: "sort", args: row.args, fs, cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal,
      stdin: toByteSource(lines(row.input)),
      stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
      onInternalError(error) { throw error; },
    };
    const result = await createSortCommand({ limits: { memoryBytes: 1024 * 1024 } }).execute(ctx);
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.equal(Buffer.concat(output).toString(), lines(row.output));
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

// Recorded GNU sort 9.4, LC_ALL=C: incomplete exponents retain the mantissa.
for (const token of ["0x1p 2", "0x1p\t2", "0x1p\r2", "0x1p\v2", "0x1p\f2", "0x1p\xa02", "0x1P +2", "0x1p -2", "0x1p+ 2", "0x1p", "0x1P-", "1e 2"]) {
  for (const args of [["-gs"], ["-gu"], ["-grs"], ["-s", "-t:", "-k2,2g"]]) {
    test(`general numeric incomplete exponent ${JSON.stringify(token)} ${args.join(" ")}`, async () => {
      for (const width of [1, 17]) {
        const fs = createMemoryFuseFileSystem();
        const output: Uint8Array[] = [], errors: Uint8Array[] = [];
        const records = args.includes("-k2,2g") ? [`bad:${token}`, "mid:2", "valid:0x1p2"] : [token, "2", "0x1p2"];
        const bytes = Buffer.from(records.join("\n") + "\n", "latin1");
        const stdin = (async function* () {
          for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
        })();
        try {
          const result = await createSortCommand().execute({
            command: "sort", args, fs, cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal, stdin,
            stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
            stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
            onInternalError(error) { throw error; },
          });
          assert.equal(result.exitCode, 0);
          assert.deepEqual(Buffer.concat(errors), Buffer.alloc(0));
          const expected = args.includes("-grs") ? records.toReversed() : records;
          assert.deepEqual(Buffer.concat(output), Buffer.from(expected.join("\n") + "\n", "latin1"));
          assert.deepEqual(await readFuseDirectory(fs, "/"), []);
        } finally {
          await fs.destroy();
        }
      }
    });
  }
}
