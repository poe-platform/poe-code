import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createFactorCommand } from "./index.js";

// Exact factorizations, including the Mersenne primes 2^89-1 and 2^127-1.
for (const [input, expected] of [
  ["170141183460469231731687303715884105727", "170141183460469231731687303715884105727"],
  ["618970019642690137449562111", "618970019642690137449562111"],
  // n-1 = 136 * (2^89-1), requiring another proof above uint64.
  ["84179922671405858693140447097", "84179922671405858693140447097"],
  // A strong pseudoprime to the first twelve prime Miller–Rabin bases.
  ["318665857834031151167461", "399165290221 798330580441"],
  ["18446744400127067027", "4294967311 4294967357"],
  ["18446744202558570721", "4294967311^2"],
  ["340282366920938463463374607431768211454", "2 170141183460469231731687303715884105727"],
  ["18446744073709551616", "2^64"],
  ["18446744073709551557", "18446744073709551557"],
] as const) test(`factor large integer ${input} within bounded work`, async () => {
  const values = createCommandArguments(["-h", input]);
  let stdout = "", stderr = "";
  const result = await createFactorCommand({ limits: { maxWork: 5_000_000 } }).execute({
    command: "factor", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, `${input}: ${expected}\n`);
});

for (const mode of ["stdin", "work", "buffer", "value", "output", "abort"] as const) test(`large factorization respects ${mode}`, async () => {
  const input = "170141183460469231731687303715884105727";
  const controller = new AbortController();
  const cancelled = new Error("cancelled large factorization");
  const values = createCommandArguments([]);
  let stdout = "", stderr = "";
  const timer = mode === "abort" ? setImmediate(() => controller.abort(cancelled)) : undefined;
  try {
    const execution = createFactorCommand({ limits: {
      maxWork: mode === "work" ? 10_000 : 5_000_000,
      maxBufferedBytes: mode === "buffer" ? 4096 : undefined,
      maxValue: mode === "value" ? (1n << 64n) - 1n : undefined,
      maxOutputBytes: mode === "output" ? 16 : undefined,
    } }).execute({
      command: "factor", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: controller.signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (mode === "abort") await assert.rejects(Promise.resolve(execution), error => error === cancelled);
    else {
      assert.equal((await execution).exitCode, mode === "stdin" ? 0 : 1, stderr);
      const diagnostics = {
        stdin: "",
        work: "factor: work limit exceeded\n",
        buffer: "factor: buffered bytes limit exceeded\n",
        value: `factor: '${input}' exceeds supported maximum 18446744073709551615\n`,
        output: "factor: output bytes limit exceeded\n",
      };
      assert.equal(stderr, diagnostics[mode]);
    }
    assert.equal(stdout, mode === "stdin" ? `${input}: ${input}\n` : "");
  } finally { if (timer) clearImmediate(timer); }
});
