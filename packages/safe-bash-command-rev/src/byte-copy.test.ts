import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createRevCommand } from "./index.js";

test("rev copies mixed-width UTF-8 without per-character byte views", async t => {
  const input = "aé界🙂".repeat(1024);
  const expected = "🙂界éa".repeat(1024);
  const subarray = Uint8Array.prototype.subarray;
  let characterViews = 0;
  t.mock.method(Uint8Array.prototype, "subarray", function (this: Uint8Array, begin?: number, end?: number) {
    const view = subarray.call(this, begin, end);
    if (view.length > 0 && view.length <= 4) characterViews++;
    return view;
  });
  let stdout = "", stderr = "";
  const result = await createRevCommand().execute({
    command: "rev", args: [], cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.ok(characterViews <= 4, `allocated ${characterViews} character-sized byte views`);
});
