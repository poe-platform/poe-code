import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";

function fixture(input = "@0\n@1\n") {
  let live = 0, peak = 0, stdout = "", stderr = "";
  const reservations: number[] = [];
  const controller = new AbortController();
  const values = createCommandArguments(["-f", "-", "+%s"]);
  const context: CommandContext = {
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: controller.signal,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    memoryBudget: { reserve(bytes) {
      assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
      reservations.push(bytes);
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => {
        assert.equal(released, false, "release exactly once");
        released = true;
        live -= bytes;
      };
    } },
  };
  return { context, controller, reservations,
    get live() { return live; }, get peak() { return peak; },
    get stdout() { return stdout; }, get stderr() { return stderr; } };
}

test("date rejects line storage before decoding, parsing or output", async t => {
  const run = fixture();
  const reason = { denied: true };
  const decode = t.mock.method(TextDecoder.prototype, "decode");
  let attempts = 0, clocks = 0;
  await assert.rejects(async () => createDateCommand({ clock() { clocks++; return 0; } }).execute({
    ...run.context, memoryBudget: { reserve() { attempts++; throw reason; } },
  }), error => error === reason);
  assert.equal(attempts, 1);
  assert.equal(decode.mock.callCount(), 0);
  assert.equal(clocks, 0);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
});

for (const input of ["@0\n@1\n", "invalid\n@1\n", "é🙂\n@1\n", "@0\0ignored suffix\n@1\n"]) {
  test(`date admits decoded storage and retires each line: ${JSON.stringify(input)}`, async t => {
    const run = fixture(input);
    const original = TextDecoder.prototype.decode;
    const decodedStorage: number[] = [];
    t.mock.method(TextDecoder.prototype, "decode", function (this: TextDecoder, ...args: Parameters<typeof original>) {
      const value = original.apply(this, args);
      assert.ok(run.live >= value.length * 2, "UTF-16 line storage is already admitted");
      assert.equal(run.live, run.reservations.at(-1), "previous line and formatter storage have retired");
      decodedStorage.push(run.live);
      return value;
    });
    const result = await createDateCommand().execute(run.context);
    assert.equal(result.exitCode, input.startsWith("@") ? 0 : 1);
    assert.equal(run.stdout, input.startsWith("@") ? "0\n1\n" : "1\n");
    assert.equal(decodedStorage.length, 2);
    assert.equal(run.live, 0);
    if (input.includes("\0")) assert.equal(run.reservations[0], 4, "ignored NUL suffix is not decoded");
  });
}

for (const outcome of ["cancel during decode", "cancel at stdout", "stdout failure", "stderr failure"] as const) {
  test(`date releases line storage on ${outcome}`, async t => {
    const run = fixture(outcome === "stderr failure" ? "invalid\n@1\n" : undefined);
    const reason = { outcome };
    let triggered = false;
    let context = run.context;
    if (outcome === "cancel during decode") {
      const original = TextDecoder.prototype.decode;
      t.mock.method(TextDecoder.prototype, "decode", function (this: TextDecoder, ...args: Parameters<typeof original>) {
        assert.ok(run.live > 0);
        triggered = true;
        run.controller.abort(reason);
        return original.apply(this, args);
      });
    } else {
      const sink = outcome === "stderr failure" ? "stderr" : "stdout";
      context = { ...context, [sink]: { async write() {
        triggered = true;
        if (outcome === "cancel at stdout") run.controller.abort(reason);
        else throw reason;
      } } };
    }
    await assert.rejects(async () => createDateCommand().execute(context), error => error === reason);
    assert.equal(triggered, true);
    assert.ok(run.reservations.length >= 1);
    assert.equal(run.live, 0);
  });
}

test("date live decoded storage stays constant as record count increases", async () => {
  let peak = 0, reservations = 0;
  for (const count of [1, 32, 128]) {
    const run = fixture("@0\n".repeat(count));
    assert.equal((await createDateCommand().execute(run.context)).exitCode, 0);
    assert.equal(run.stdout, "0\n".repeat(count));
    peak ||= run.peak;
    reservations ||= run.reservations.length;
    assert.equal(run.reservations.length, reservations * count);
    assert.equal(run.peak, peak);
    assert.equal(run.live, 0);
  }
});

test("date preserves finite input limits before decoding", async t => {
  const run = fixture("@0\0" + "x".repeat(32) + "\n");
  const decode = t.mock.method(TextDecoder.prototype, "decode");
  await assert.rejects(async () => createDateCommand({ limits: { maxArgumentBytes: 16 } }).execute(run.context),
    /date input line limit exceeded/);
  assert.equal(decode.mock.callCount(), 0);
  assert.deepEqual(run.reservations, []);
  assert.equal(run.stdout, "");
});
