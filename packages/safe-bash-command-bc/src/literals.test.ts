import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

async function evaluate(program: string, chunkSize: number) {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(program);
  let stdout = "", stderr = "";
  try {
    const result = await createBcCommand().execute({
      command: "bc", args: createCommandArguments([]).args, cwd: "/",
      env: { BC_LINE_LENGTH: "0" }, fs,
      stdin: (async function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          yield bytes.subarray(offset, offset + chunkSize);
        }
      })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    return { exitCode: result.exitCode, stdout, diagnostic: stderr !== "" };
  } finally { await fs.destroy(); }
}

// Recorded GNU bc 1.07.1 results, in input bases 2, 8, 10 and 16.
// Base 10 clamps fractional constants; other bases convert the integral part
// separately. Leading zeros and a trailing point do not make an integer multi-digit.
for (const [literal, outputs] of [
  ["A.A", ["10.5", "10.8", "9.9", "10.6"]],
  ["A.0", ["10.0", "10.0", "9.0", "10.0"]],
  ["A.", ["10", "10", "10", "10"]],
  ["9.1", ["9.5", "9.1", "9.1", "9.0"]],
  ["F.F", ["15.5", "15.8", "9.9", "15.9"]],
  ["AA.A", ["3.5", "63.8", "99.9", "170.6"]],
  ["0A.A", ["10.5", "10.8", "9.9", "10.6"]],
  [".A", [".5", ".8", ".9", ".6"]],
  ["A", ["10", "10", "10", "10"]],
  ["1.1", ["1.5", "1.1", "1.1", "1.0"]],
  ["0A", ["10", "10", "10", "10"]],
  ["00A.", ["10", "10", "10", "10"]],
  ["00AA.A", ["3.5", "63.8", "99.9", "170.6"]],
  ["A.00", ["10.00", "10.00", "9.00", "10.00"]],
  ["0.0A", [".25", ".10", ".09", ".03"]],
  ["0.00", ["0", "0", "0", "0"]],
  ["Z.Z", ["35.5", "35.8", "9.9", "35.9"]],
] as const) {
  for (const [index, ibase] of [2, 8, 10, 16].entries()) {
    const program = `ibase=${ibase};${literal}\n1+1\n`;
    for (const chunkSize of [1, program.length]) {
      test(`bc converts ${literal} in base ${ibase}, ${chunkSize}-byte chunks`, async () => {
        assert.deepEqual(await evaluate(program, chunkSize), {
          exitCode: 0, stdout: `${outputs[index]}\n2\n`, diagnostic: false,
        });
      });
    }
  }
}

// Recorded status/stdout and diagnostic presence; bytecode addresses and wording
// are not part of these recovery and function/array controls.
for (const [program, stdout, diagnostic] of [
  ["ibase=2\nA.A;1/0;9\n0A.A\n", "10.5\n10.5\n", true],
  ["ibase=2\nA.A+*1\n0A.A\n", "10.5\n", true],
  ["define f(a,a[]) { return a+a[0]+A.A; }\nx[0]=1\nibase=2\nf(1,x[])\nx[0]\n", "12.5\n1\n", false],
  ["define f() { ibase=2; return A.A; }\nf()\nA.A\n", "9.9\n10.5\n", false],
] as const) {
  for (const chunkSize of [1, program.length]) {
    test(`bc retains literal context and recovery: ${JSON.stringify(program)}, ${chunkSize}-byte chunks`, async () => {
      assert.deepEqual(await evaluate(program, chunkSize), { exitCode: 0, stdout, diagnostic });
    });
  }
}
