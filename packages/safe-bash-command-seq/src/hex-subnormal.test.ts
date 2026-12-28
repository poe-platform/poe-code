import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSeqCommand } from "./index.js";

// Recorded GNU coreutils 9.4, x86_64 Linux/glibc, LC_ALL=C: x87 %La
// keeps exponent -16385 for subnormals and the adjacent minimum normal.
const cases: { operand: string; format: string; output: string }[] = [];
for (const [operand, short, precise, general] of [
  ["0x1p-16382", "0x8p-16385", "0x8.00000000000000000000p-16385", "3.36210314311209350626e-4932"],
  ["0x1p-16383", "0x4p-16385", "0x4.00000000000000000000p-16385", "1.68105157155604675313e-4932"],
  ["0x1p-16444", "0x0.000000000000002p-16385", "0x0.00000000000000200000p-16385", "7.29039906376494920506e-4951"],
  ["0x1p-16445", "0x0.000000000000001p-16385", "0x0.00000000000000100000p-16385", "3.64519953188247460253e-4951"],
] as const) {
  for (const sign of ["", "-"]) {
    for (const [format, output] of [
      ["%a", short], ["%A", short.toUpperCase()],
      ["%.20a", precise], ["%.20A", precise.toUpperCase()], ["%.21g", general],
    ] as const) cases.push({ operand: sign + operand, format, output: sign + output + "\n" });
  }
}
for (const [operand, format, output] of [
  ["0x1p-16445", "%+040.20a", "+0x000000000.00000000000000100000p-16385\n"],
  ["-0x1p-16445", "%040.20A", "-0X000000000.00000000000000100000P-16385\n"],
  ["0x1p-16444", "%-40.20a", "0x0.00000000000000200000p-16385         \n"],
  ["-0x1p-16445", "%#.0a", "-0x0.p-16385\n"],
  ["0x1p-16383", "%.0a", "0x4p-16385\n"],
  ["0x7.fffffffffffffffp-16385", "%.0a", "0x8p-16385\n"],
] as const) cases.push({ operand, format, output });

for (const maxChunkBytes of [7, 16384]) {
  for (const { operand, format, output } of cases) {
    test(`seq x87 exponent floor (${maxChunkBytes} bytes): ${format} ${operand}`, async () => {
      const values = createCommandArguments(["-f", format, "--", operand, operand, operand]);
      let stdout = "", stderr = "";
      const result = await createSeqCommand({ limits: { maxChunkBytes, maxSteps: 20, maxOutputBytes: 100000 } }).execute({
        command: "seq", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, output);
    });
  }
}
