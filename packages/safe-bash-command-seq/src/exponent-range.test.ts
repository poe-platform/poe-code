import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSeqCommand } from "./index.js";

// Recorded GNU coreutils 9.4 / glibc 2.39, x86_64, LC_ALL=C.
// Decimal gradual underflow uses the recorded strtold result: current gnulib
// accepts nonzero subnormals, unlike coreutils 9.4. Hex subnormal layout is separate.
const cases: [args: string[], output: string, diagnostic?: string][] = [];
for (const sign of ["", "-"]) {
  for (const format of ["%.21g", "%.20a"]) {
    for (const operand of ["1e4933", "1e5000", "0x1p16384", "0x1.ffffffffffffffffp16383"]) {
      for (const position of [0, 1, 2]) {
        const operands = ["0", "1", "0"];
        operands[position] = sign + operand;
        cases.push([["-f", format, "--", ...operands], "", `invalid floating point argument: '${sign + operand}'`]);
      }
    }
    for (const operand of ["1e-5000", "0x1p-16446"]) {
      const zero = format === "%.21g" ? "0" : "0x0.00000000000000000000p+0";
      cases.push(
        [["-f", format, "--", sign + operand, sign + operand], sign + zero + "\n"],
        [["-f", format, "--", sign + operand, "1", "0"], sign + zero + "\n"],
        [["-f", format, "--", "0", "1", sign + operand], zero + "\n"],
        [["-f", format, "--", "0", sign + operand, "0"], "", `invalid Zero increment value: '${sign + operand}'`],
      );
    }
    for (const [operand, general, hex] of [
      ["1e4932", "1.00000000000000000001e+4932", "0xd.72cb2a95c7ef6cd00000p+16380"],
      ["0x1p16383", "5.94865747678615882543e+4931", "0x8.00000000000000000000p+16380"],
      ["0x1.fffffffffffffffep16383", "1.18973149535723176502e+4932", "0xf.fffffffffffffff00000p+16380"],
      ["0x1p-16382", "3.36210314311209350626e-4932", "0x8.00000000000000000000p-16385"],
    ]) {
      cases.push([["-f", format, "--", sign + operand, operand!, sign + operand], sign + (format === "%.21g" ? general : hex) + "\n"]);
    }
  }
  for (const [operand, output] of [
    ["0x1p-16445", "3.64519953188247460253e-4951"],
    ["0x3p-16446", "7.29039906376494920506e-4951"],
    ["0x5p-16446", "7.29039906376494920506e-4951"],
    ["1e-4932", "9.99999999999999999935e-4933"],
    ["1e-4950", "1.09355985956474238076e-4950"],
  ]) {
    cases.push([["-f", "%.21g", "--", sign + operand, operand!, sign + operand], sign + output + "\n"]);
  }
  cases.push(
    [["--", sign + "1e5000"], "", `invalid floating point argument: '${sign}1e5000'`],
    [["--", sign + "0x1p-16446", "0"], sign + "0\n"],
    [["--", "0", sign + "1e-5000", "0"], "", `invalid Zero increment value: '${sign}1e-5000'`],
    [["--", "0", sign + "1e-5000"], "0\n"],
    [["--", sign + "1e-5000", "0"], sign + "0." + "0".repeat(5000) + "\n"],
  );
}
// The decimal integer path retains integers beyond the floating exponent range.
const integer = "1" + "0".repeat(5000);
cases.push([[integer, integer], integer + "\n"]);

for (const [args, output, diagnostic] of cases) {
  for (const maxChunkBytes of [7, 16384]) {
    test(`seq exponent range, chunk ${maxChunkBytes}: ${args.join(" ").slice(0, 160)}`, async () => {
      const values = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createSeqCommand({ limits: { maxChunkBytes, maxSteps: output.length > 1000 ? 2000 : 20, maxOutputBytes: 100000 } }).execute({
        command: "seq", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, diagnostic ? 1 : 0, stderr);
      assert.equal(stdout, output);
      assert.equal(stderr, diagnostic ? `seq: ${diagnostic}\nTry 'seq --help' for more information.\n` : "");
    });
  }
}
