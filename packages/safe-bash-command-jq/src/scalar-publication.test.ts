import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

for (const [filter, expected] of [[".id", "42"], [".active", "true"], [".missing", "null"]]) {
  test(`scalar ${filter} batches a chunk of JSON lines`, async () => {
    const chunks: Uint8Array[] = [];
    const result = await run(["-c", filter!], '{"id":42,"active":true}\n'.repeat(20), {}, {
      stdout: { async write(bytes) { chunks.push(bytes); } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.concat(chunks).toString(), `${expected}\n`.repeat(20));
    assert.equal(chunks.length, 1);
  });
}

test("scalar buffering preserves numeric text and formatting", async () => {
  const input = '{"n":-0}\n{"n":9007199254740993}\n{"n":1e100}\n{"n":null}\n{"n":false}\n';
  for (const flags of [[], ["-c"], ["-r"], ["-j"], ["-a"], ["-C"], ["-S"], ["--seq"]]) {
    const fast = await run([...flags, ".n"], input);
    const slow = await run(["--unbuffered", ...flags, ".n"], input);
    assert.deepEqual([fast.exitCode, fast.stdout, fast.stderr], [slow.exitCode, slow.stdout, slow.stderr]);
  }
});

test("scalar buffering preserves resource failures and preceding output", async () => {
  const input = '{"n":42}\n{"n":false}\n';
  for (const name of ["maxSteps", "maxOutputBytes", "maxResults", "maxValueBytes"] as const) {
    const boundaries = name === "maxSteps" ? Array.from({ length: 120 }, (_, i) => i + 1) : [1, 2, 3, 4, 5, 6, 8, 20];
    for (const limit of boundaries) {
      const options = { limits: { [name]: limit } };
      const fast = await run(["-c", ".n"], input, options);
      const slow = await run(["--unbuffered", "-c", ".n"], input, options);
      assert.deepEqual([fast.exitCode, fast.stdout, fast.stderr], [slow.exitCode, slow.stdout, slow.stderr], `${name}=${limit}`);
    }
  }
});

for (const completion of ["resolve", "reject", "abort"] as const) {
  test(`scalar sink retains its bytes across ${completion} and buffer reuse`, async () => {
    const controller = new AbortController();
    const reason = new Error("stop scalar output");
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const blocked = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
    let started!: () => void;
    const publishing = new Promise<void>(done => { started = done; });
    const chunks: Uint8Array[] = [];
    let settled = false;
    const running = run([".n"], '{"n":42}\n'.repeat(20), {}, {
      signal: controller.signal,
      stdout: { write(bytes) { chunks.push(bytes); started(); return blocked; } },
    }).then(result => { settled = true; return result.exitCode; }, error => { settled = true; return error; });
    try {
      await publishing;
      assert.equal((await run([".n"], '{"n":999}\n')).stdout, "999\n");
      assert.equal(settled, false);
      assert.equal(chunks.length, 1);
      if (completion === "resolve") resolve();
      else if (completion === "reject") reject(reason);
      else { controller.abort(reason); reject(new Error("late rejection")); }
      assert.equal(await running, completion === "resolve" ? 0 : reason);
      assert.equal((await run([".n"], '{"n":123}\n')).stdout, "123\n");
      assert.equal(Buffer.concat(chunks).toString(), "42\n".repeat(20));
    } finally {
      controller.abort(reason);
      resolve();
      await running;
    }
  });
}
