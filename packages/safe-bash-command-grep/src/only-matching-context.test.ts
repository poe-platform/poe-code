import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createGrepCommand, type GrepCommandsOptions } from "./index.js";

async function run(args: readonly string[], stdin: ByteSource, options: GrepCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createGrepCommand(options).execute({
      command: "grep", args, cwd: "/", env: { LC_ALL: "C" }, fs, stdin, signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { fs.destroy(); }
}

test("only matching does not copy preceding line payloads", async t => {
  const copies = t.mock.method(Uint8Array, "from");
  const chunk = new Uint8Array(2049).fill(120);
  chunk[2048] = 10;
  const stdin = (async function* () {
    for (let index = 0; index < 8; index++) yield chunk;
    yield new TextEncoder().encode("hit\n");
  })();
  assert.deepEqual(await run(["-F", "-o", "-B8", "hit"], stdin), {
    exitCode: 0, stdout: "hit\n", stderr: "",
  });
  const copied = copies.mock.calls.reduce((total, call) => {
    const source = call.arguments[0];
    return total + (source instanceof Uint8Array && source.length >= 2048 ? source.length : 0);
  }, 0);
  assert.equal(copied, 0, "suppressed context must not allocate payload copies");
});

for (const [flags, expected] of [
  [["-B2"], "hit\n--\nhit\n--\nhit\n"],
  [["-C2"], "hit\nhit\n--\nhit\n"],
  [["-B2", "--group-separator=SEP"], "hit\nSEP\nhit\nSEP\nhit\n"],
  [["-B2", "--no-group-separator"], "hit\nhit\nhit\n"],
  [["-B2", "-n", "-m2"], "1:hit\n--\n5:hit\n"],
] as const) test(`only matching keeps context grouping: ${flags.join(" ")}`, async () => {
  const input = "hit one\nx\nx\nx\nhit two\nx\nx\nx\nx\nx\nhit three\n";
  assert.deepEqual(await run(["-F", "-o", ...flags, "hit"], toByteSource(input)), {
    exitCode: 0, stdout: expected, stderr: "",
  });
});

for (const maxContextBytes of [1, 9, 10, Infinity]) {
  test(`only matching preserves context byte admission and eviction at ${maxContextBytes}`, async () => {
    const result = await run(["-F", "-o", "-B2", "hit"], toByteSource("xxx\nxxxxx\nx\nxxxxxxx\nhit\nxxx\nxxxxx\nhit\n"), { maxContextBytes });
    if (maxContextBytes < 10) {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /context byte limit exceeded/);
    } else {
      assert.deepEqual(result, { exitCode: 0, stdout: "hit\nhit\n", stderr: "" });
    }
  });
}

for (const failure of ["read", "abort"] as const) test(`only matching closes context input after ${failure}`, async () => {
  const controller = new AbortController();
  const reason = new Error("stop context input");
  let closed = false;
  const stdin = (async function* () {
    try {
      yield new TextEncoder().encode("preceding\n");
      if (failure === "abort") controller.abort(reason);
      throw reason;
    } finally { closed = true; }
  })();
  const result = run(["-F", "-o", "-B2", "hit"], stdin, {}, controller.signal);
  if (failure === "abort") await assert.rejects(result, error => error === reason);
  else {
    const output = await result;
    assert.equal(output.exitCode, 2);
    assert.equal(output.stdout, "");
    assert.equal(output.stderr, "grep: internal error\n");
  }
  assert.equal(closed, true);
});
