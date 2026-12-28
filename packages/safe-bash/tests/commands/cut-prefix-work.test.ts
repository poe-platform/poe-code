import assert from "node:assert/strict";
import test from "node:test";
import { SortWork } from "safe-bash-command-sort/work";
import { FsError } from "../../src/contracts/index.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { textCommands } from "../../src/commands/text.js";
import { chunks, fixture, run } from "./helpers.js";

test("cut charges a discarded byte suffix without visiting every byte", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const bytes = Buffer.alloc(128 * 1024, 120);
  bytes[bytes.length - 1] = 10;
  const controller = new AbortController();
  const checkpoints: number[] = [];
  let calls = 0;
  let charged = 0;
  const charge = SortWork.prototype.charge;
  t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units = 1) {
    calls++;
    charged += units;
    return charge.call(this, units);
  });
  registerYieldCheckpoint(controller.signal, () => { checkpoints.push(charged); });
  const result = await run("cut", ["-b1-32"], {
    fs, commands: textCommands(), stdin: chunks(bytes, 1024), signal: controller.signal,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x".repeat(32) + "\n");
  assert.equal(charged, bytes.length - 1 + 33 + 6);
  assert.deepEqual(checkpoints, Array.from({ length: 33 }, (_, index) => index * 4096));
  assert.ok(calls < 8192, `${calls} charge calls for a 32-byte prefix`);
});

for (const failureCheckpoint of [1, 2, 3]) {
  test(`cut suffix checkpoint ${failureCheckpoint} failure preserves the next file's work`, async t => {
    const fs = await fixture({ first: "x".repeat(16384) + "\n", second: "ok\n" });
    t.after(() => fs.destroy());
    const controller = new AbortController();
    let charged = 0;
    const checkpoints: number[] = [];
    const charge = SortWork.prototype.charge;
    t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units = 1) {
      charged += units;
      return charge.call(this, units);
    });
    registerYieldCheckpoint(controller.signal, () => {
      checkpoints.push(charged);
      if (charged === failureCheckpoint * 4096) throw new FsError("EFBIG");
    });
    const result = await run("cut", ["-b1-32", "first", "second"], {
      fs, commands: textCommands(), signal: controller.signal,
    });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("EFBIG"));
    assert.equal(result.stdout, "x".repeat(32) + "ok\n");
    assert.equal(charged, failureCheckpoint * 4096 + 5);
    assert.deepEqual(checkpoints, Array.from({ length: failureCheckpoint + 1 }, (_, index) => index * 4096));
  });
}

test("cut carries a partial suffix work charge into the next file", async t => {
  const fs = await fixture({ first: "x".repeat(8192) + "\n", second: "y".repeat(4103) });
  t.after(() => fs.destroy());
  const controller = new AbortController();
  let charged = 0;
  const checkpoints: number[] = [];
  const charge = SortWork.prototype.charge;
  t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units = 1) {
    charged += units;
    return charge.call(this, units);
  });
  registerYieldCheckpoint(controller.signal, () => { checkpoints.push(charged); });
  const result = await run("cut", ["-b1-32", "first", "second"], {
    fs, commands: textCommands(), signal: controller.signal,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x".repeat(32) + "\n" + "y".repeat(32) + "\n");
  assert.equal(charged, 8192 + 4103 + 66 + 6);
  assert.deepEqual(checkpoints, [0, 4096, 8192, 12288]);
});
