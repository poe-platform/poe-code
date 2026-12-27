import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { Scanner, type RecordRow } from "./csv.js";
import { createXanCommand, type XanLimits } from "./index.js";

async function run(args: string[], input: string, limits: Partial<XanLimits> = {}, signal = new AbortController().signal) {
  const argumentValues = createCommandArguments(args);
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createXanCommand({ limits }).execute({
      command: "xan", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
      stdin: toByteSource(input), signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test("top retains only its requested rows under a memory budget", async () => {
  const input = "id,n\n" + Array.from({ length: 100 }, (_, i) => `${i},${i}\n`).join("");
  assert.deepEqual(await run(["top", "n", "-l", "3"], input, { maxRetainedBytes: 4096 }), {
    exitCode: 0, stdout: "id,n\n99,99\n98,98\n97,97\n", stderr: "",
  });
});

for (const reverse of [false, true]) test(`top matches stable numeric sort with composite keys, reverse=${reverse}`, async () => {
  const rows = ["a,9007199254740993,2", "b,2e0,3", "c,+09007199254740993,2",
    "d,-9223372036854775808,1", "e,9223372036854775807,0", "f,2.5,1", "g,2,3", "h,-0,0",
    "i,9007199254740993,1", "j,2.0,3", "k,1e100,0", "l,-1e100,0"];
  const input = "id,n,m\n" + rows.join("\n") + "\n";
  const sorted = await run(["sort", "-N", "-s", "n,m", ...(!reverse ? ["-R"] : [])], input);
  assert.equal(sorted.exitCode, 0);
  for (const limit of ["0", "1", "3", "10", "12", "100", "9007199254740993"]) {
    assert.deepEqual(await run(["top", "n,m", "-l", limit, ...(reverse ? ["-R"] : [])], input), {
      exitCode: 0, stdout: sorted.stdout.split("\n").slice(0, Math.min(Number(limit), rows.length) + 1).join("\n") + "\n", stderr: "",
    });
  }
});

test("top validates discarded rows, including zero-limit input", async () => {
  for (const limit of ["0", "1"]) for (const row of ["bad,nope", "bad,", "bad,NaN", "bad,Infinity", "bad,0xff", "bad, 1", "bad,1,extra"]) {
    const result = await run(["top", "n", "-l", limit], "id,n\ngood,100\n" + row + "\n");
    assert.equal(result.exitCode, 1, row);
    assert.equal(result.stdout, "id,n\n");
    assert.match(result.stderr, /could not parse cell as number|inconsistent field count/);
  }
});

test("top honors input, work, retained and output budgets", async () => {
  const input = "id,n\n" + Array.from({ length: 100 }, (_, i) => `${i},${i}\n`).join("");
  for (const limits of [{ maxWork: 100 }, { maxRecords: 50 }, { maxInputBytes: 100 }, { maxRetainedBytes: 128 }, { maxOutputBytes: 6 }]) {
    assert.equal((await run(["top", "n", "-l", "3"], input, limits)).exitCode, 1);
  }
});

test("top yields to cancellation while consuming losing rows", async () => {
  const controller = new AbortController();
  const reason = new Error("stop top");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(run(["top", "n", "-l", "1"], "id,n\nbest,999999\n" + "loser,1\n".repeat(20000), {}, controller.signal), error => error === reason);
  } finally { clearTimeout(timer); }
});


test("top releases retained rows on success, invalid input and exhausted work", async t => {
  const rows: RecordRow[] = [];
  const next = Scanner.prototype.next;
  t.mock.method(Scanner.prototype, "next", async function(this: Scanner) {
    const row = await next.call(this);
    if (row) rows.push(row);
    return row;
  });
  const input = "id,n\n" + Array.from({ length: 20 }, (_, i) => `${i},${(i * 7) % 20}\n`).join("");
  for (const maxWork of [100, 500, 1000, 2000, Infinity]) {
    await run(["top", "n", "-l", "10"], input, { maxWork });
    await run(["top", "n", "-l", "10"], input + "bad,nope\n", { maxWork });
  }
  for (const row of rows) assert.equal(row.cells.length, 0);
});
