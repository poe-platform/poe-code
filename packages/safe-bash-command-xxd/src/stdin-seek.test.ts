import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext, type CommandInput } from "safe-bash-contracts";
import { cancelTurn, scheduleTurn, type TurnHandle } from "safe-bash-contracts/yield";
import { createXxdCommand } from "./index.js";

async function fixture(seekable = true) {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("abcdefghij");
  await writeFuseFile(fs, "/input", bytes);
  let position = 4;
  const seeks: number[] = [], reads: number[] = [];
  const input: CommandInput = {
    stat: await statFusePath(fs, "/input"),
    get position() { return position; },
    async read(maxBytes, signal) {
      signal.throwIfAborted();
      reads.push(maxBytes);
      const value = bytes.subarray(position, position + maxBytes);
      position += value.length;
      return value.length ? { done: false, value } : { done: true, value: undefined };
    },
    ...(seekable ? { async seek(target: number, signal: AbortSignal) {
      signal.throwIfAborted();
      seeks.push(target);
      position = target;
    } } : {}),
  };
  async function run(args: string[], maxInputBytes = Infinity, overrides: Partial<CommandContext> = {}) {
    let stdout = "", stderr = "";
    const result = await createXxdCommand({ maxInputBytes }).execute({
      command: "xxd", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      stdinInput: input,
      stdin: { [Symbol.asyncIterator]: () => ({ next: () => input.read(8192, new AbortController().signal) }) },
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...overrides,
    });
    return { ...result, stdout, stderr };
  }
  return { input, seeks, reads, run };
}

// Recorded Vim xxd output for stdin "abcdefghij" positioned at byte 4.
for (const operand of [[], ["-"]]) {
  for (const [seek, address, text, position] of [
    [undefined, 0, "ef", 6], ["0", 0, "ab", 2], ["2", 2, "cd", 4],
    ["+2", 6, "gh", 8], ["-2", 8, "ij", 10], ["+-2", 2, "cd", 4],
    ["+0", 0, "ef", 6],
  ] as const) {
    test(`stdin seek ${seek ?? "omitted"}, operand ${JSON.stringify(operand)}`, async () => {
      const { input, seeks, reads, run } = await fixture();
      const args = seek === undefined ? [] : ["-s", seek];
      assert.deepEqual(await run([...args, "-l", "2", ...operand]), {
        exitCode: 0,
        stdout: `${address.toString(16).padStart(8, "0")}: ${Buffer.from(text).toString("hex")}                                     ${text}\n`,
        stderr: "",
      });
      assert.equal(input.position, position);
      assert.deepEqual(reads, [2]);
      assert.deepEqual(seeks, seek === undefined || seek === "+0" ? [] : [address]);
      const tail = await input.read(10, new AbortController().signal);
      assert.equal(Buffer.from(tail.value ?? []).toString(), "abcdefghij".slice(position));
    });
  }
}

for (const seek of ["-11", "+-5"]) {
  test(`invalid stdin seek ${seek} leaves the cursor untouched`, async () => {
    const { input, seeks, reads, run } = await fixture();
    assert.deepEqual(await run(["-s", seek]), {
      exitCode: 4, stdout: "", stderr: "xxd: Sorry, cannot seek.\n",
    });
    assert.equal(input.position, 4);
    assert.deepEqual(seeks, []);
    assert.deepEqual(reads, []);
  });
}

test("stdin can seek beyond EOF without consuming bytes", async () => {
  const { input, reads, run } = await fixture();
  assert.deepEqual(await run(["-s", "20", "-l", "2"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(input.position, 20);
  assert.deepEqual(reads, [2]);
});

test("sequential stdin still charges discarded bytes to the input limit", async () => {
  const { input, seeks, run } = await fixture(false);
  assert.deepEqual(await run(["-p", "-s", "+2", "-l", "2"], 4), { exitCode: 0, stdout: "6768\n", stderr: "" });
  assert.equal(input.position, 8);
  assert.deepEqual(seeks, []);
  const limited = await fixture(false);
  const result = await limited.run(["-p", "-s", "2", "-l", "2"], 3);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /input limit exceeded/u);
});

test("seekable stdin preserves the shared input budget and cancellation", async () => {
  const { input, run } = await fixture();
  const totals: number[] = [];
  assert.equal((await run(["-s", "8", "-l", "2"], 2, {
    inputBudget: { maxBytes: 2, check(total) { totals.push(total); } },
  })).exitCode, 0);
  assert.deepEqual(totals, [2]);
  const failure = Object.assign(new Error("budget"), { name: "BudgetExceededError" });
  await assert.rejects(run(["-s", "0", "-l", "2"], 2, {
    inputBudget: { maxBytes: 1, check() { throw failure; } },
  }), error => error === failure);
  const controller = new AbortController();
  input.seek = async () => { controller.abort(); };
  await assert.rejects(run(["-s", "0"], Infinity, { signal: controller.signal }), { name: "AbortError" });
});

test("descriptor stdin publishes available rows before requesting another fragment", async () => {
  const { input, run } = await fixture(false);
  const read = input.read.bind(input);
  let output = "", calls = 0;
  input.readAvailable = async (maximum, signal) => {
    if (calls++ > 0) assert.equal(output, "65666768696a\n");
    return read(maximum, signal);
  };
  input.read = async () => { assert.fail("must not wait to fill a buffer when a fragment is available"); };
  const result = await run(["-p", "-c", "6"], Infinity, {
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(output, "65666768696a\n");
  assert.equal(calls, 2);
});

for (const args of [[], ["-p"], ["-p", "-s", "1"], ["-p", "-l", "2"], ["-s", "1", "-l", "2"]]) {
  test(`descriptor stdin ignores empty fragments: ${args.join(" ")}`, async () => {
    const contiguous = await fixture(false);
    const expected = await contiguous.run(args);
    const { input, run } = await fixture(false);
    const read = input.read.bind(input);
    let calls = 0;
    input.readAvailable = async (maximum, signal) => ++calls % 2
      ? { done: false, value: new Uint8Array() }
      : read(Math.min(maximum, 1), signal);
    assert.deepEqual(await run(args), expected);
    assert.equal(input.position, contiguous.input.position);
  });
}

test("empty descriptor fragments preserve read bounds and charge only bytes", async () => {
  const { input, run } = await fixture(false);
  const read = input.read.bind(input);
  const requested: number[] = [], totals: number[] = [];
  let calls = 0;
  // Exercise the older read-only contract too.
  input.read = async (maximum, signal) => {
    requested.push(maximum);
    return ++calls % 2 ? { done: false, value: new Uint8Array() } : read(1, signal);
  };
  assert.deepEqual(await run(["-p", "-s", "1", "-l", "2"], 3, {
    inputBudget: { maxBytes: 3, check(total) { totals.push(total); } },
  }), { exitCode: 0, stdout: "6667\n", stderr: "" });
  assert.deepEqual(requested, [3, 3, 2, 2, 1, 1]);
  assert.deepEqual(totals, [1, 2, 3]);
  assert.equal(input.position, 7);
  assert.equal(Buffer.from((await read(10, new AbortController().signal)).value!).toString(), "hij");
});

for (const value of ["", new Uint8Array(3)]) {
  test(`descriptor stdin rejects ${typeof value === "string" ? "invalid types" : "oversized fragments"}`, async () => {
    const { input, run } = await fixture(false);
    input.readAvailable = async () => ({ done: false, value: value as Uint8Array });
    assert.deepEqual(await run(["-p", "-l", "2"]), {
      exitCode: 2, stdout: "", stderr: "xxd: EIO: input/output error, read\n",
    });
  });
}

for (const reason of [new Error("cancel empty input"), false]) {
  test(`empty descriptor reads yield and preserve cancellation: ${String(reason)}`, async () => {
    const { input, run } = await fixture(false);
    const controller = new AbortController();
    let pulls = 0, pullsAtAbort = 0;
    let turn: TurnHandle | undefined;
    input.readAvailable = async () => {
      if (!pulls) turn = scheduleTurn(() => { pullsAtAbort = pulls; controller.abort(reason); });
      return ++pulls <= 1024
        ? { done: false, value: new Uint8Array() }
        : { done: true, value: undefined };
    };
    try {
      await assert.rejects(run(["-p"], Infinity, { signal: controller.signal }), error => error === reason);
      assert.equal(pulls, 32);
      assert.equal(pulls, pullsAtAbort);
    } finally { cancelTurn(turn); }
  });
}
