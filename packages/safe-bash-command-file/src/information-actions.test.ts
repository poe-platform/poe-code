import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

for (const action of ["--help", "--version"]) {
  test(`${action} stops before later options, files and stdin lists`, async () => {
    const expected = await run([action]);
    let lookups = 0, pulls = 0;
    const memory = createMemoryFuseFileSystem();
    const fs = proxyFs(memory, { async lookup(...args: Parameters<typeof memory.lookup>) {
      lookups++;
      return memory.lookup(...args);
    } });
    const stdin = (async function* () { pulls++; yield Buffer.from("missing\n"); })();
    for (const tail of [["-f", "missing"], ["-f", "-"], ["--unknown"], ["--version"], ["--help"]]) {
      const result = await run([action, ...tail], {}, { fs, stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected.stdout);
      assert.equal(result.stderr, "");
    }
    assert.equal(lookups, 0);
    assert.equal(pulls, 0);
  });
}

test("information actions preserve earlier filename-list output and failures", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/names", Buffer.from("input\n"));
  await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
  const expected = await run(["--version"]);
  const result = await run(["-f", "names", "--version", "-f", "missing"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `input: ASCII text\n${expected.stdout}`);
  assert.equal(result.stderr, "");
  const failed = await run(["-f", "missing", "--version"], {}, { fs });
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.ok(failed.stderr.includes("ENOENT"));
});

test("information actions retain output limits and bounded writes", async () => {
  const chunks: Uint8Array[] = [];
  const expected = await run(["--version"]);
  const result = await run(["--version", "--unknown"], { limits: { maxChunkBytes: 4 } }, {
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(chunks.every(chunk => chunk.length <= 4));
  assert.equal(Buffer.concat(chunks).toString(), expected.stdout);
  const limited = await run(["--version", "--unknown"], { limits: { maxOutputBytes: 8 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stdoutBytes.length + limited.stderrBytes.length <= 8);
});

test("information output preserves cancellation and stops writing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel information output");
  let writes = 0;
  await assert.rejects(run(["--help", "-f", "missing"], { limits: { maxChunkBytes: 4 } }, {
    signal: controller.signal,
    stdout: { async write() { writes++; controller.abort(reason); } },
  }), error => error === reason);
  assert.equal(writes, 1);
});
