import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { defaultNetworkLimits } from "safe-bash-network-engine/types";
import { parseCurlInput } from "./input.js";

function context(): CommandContext {
  return {
    command: "curl", args: ["-K", "/a"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const source of ["/b", "-"]) {
  for (const maxConfigDepth of [1, 2]) {
    test(`curl admits config ${source} before reading at depth limit ${maxConfigDepth}`, async t => {
      const input = context();
      const child = new TextEncoder().encode("url https://example.test/a");
      await writeFuseFile(input.fs, "/a", new TextEncoder().encode(`config ${source}`));
      await writeFuseFile(input.fs, "/b", child);
      const open = t.mock.method(input.fs, "openSnapshot");
      const read = t.mock.method(input.fs, "read");
      const release = t.mock.method(input.fs, "release");
      const stdin = t.mock.fn(async function* () { yield child; });
      input.stdin = { [Symbol.asyncIterator]: stdin };
      const parsed = parseCurlInput(input, { ...defaultNetworkLimits, maxConfigDepth });
      if (maxConfigDepth === 1) {
        await assert.rejects(parsed, { exitCode: 2, message: "Config nesting exceeds host limit" });
      } else {
        assert.deepEqual((await parsed).urls, ["https://example.test/a"]);
      }
      const files = source === "/b" && maxConfigDepth === 2 ? 2 : 1;
      assert.equal(open.mock.callCount(), files);
      assert.ok(read.mock.callCount() >= files, "allowed configs are read");
      assert.equal(release.mock.callCount(), files, "all opened configs are released");
      assert.equal(stdin.mock.callCount(), source === "-" && maxConfigDepth === 2 ? 1 : 0);
    });
  }
}

for (const child of [undefined, `#${"x".repeat(128)}`, 'url "unterminated']) {
  test(`curl depth error precedes forbidden child errors (${child === undefined ? "missing" : child.length + " bytes"})`, async t => {
    const input = context();
    await writeFuseFile(input.fs, "/a", new TextEncoder().encode("config /b"));
    if (child !== undefined) await writeFuseFile(input.fs, "/b", new TextEncoder().encode(child));
    const lookup = t.mock.method(input.fs, "lookup");
    const open = t.mock.method(input.fs, "openSnapshot");
    await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxConfigDepth: 1, maxBufferBytes: 32 }),
      { exitCode: 2, message: "Config nesting exceeds host limit" });
    assert.ok(!lookup.mock.calls.some(call => call.arguments[1] === "b"), "forbidden config is not resolved");
    assert.equal(open.mock.callCount(), 1);
  });
}
