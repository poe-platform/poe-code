import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createRevCommand } from "./index.js";

// util-linux 2.41 rev: -0/--zero selects NUL instead of LF, preserving terminators.
for (const fixture of [
  { name: "short option", args: ["-0"], chunks: ["abc\0def\0"], expected: "cba\0fed\0" },
  { name: "long option and embedded newline", args: ["--zero"], chunks: ["ab\ncd\0"], expected: "dc\nba\0" },
  { name: "split UTF-8 records and unterminated tail", args: ["-0"], chunks: ["\0aé", "🙂\0\0xy"], expected: "\0🙂éa\0\0yx" },
  { name: "byte locale", args: ["-0"], chunks: ["ab\ncd\0"], expected: "dc\nba\0", locale: "C" },
  { name: "bounded output chunks", args: ["-0"], chunks: ["aé", "🙂", "\0"], expected: "🙂éa\0", limits: { maxChunkBytes: 4 } },
  { name: "record limit includes embedded newlines", args: ["-0"], chunks: ["ab\n", "cd\0"], expected: "", limits: { maxRecordBytes: 4 }, error: "record limit exceeded" },
  { name: "output limit includes NUL terminator", args: ["--zero"], chunks: ["abc\0"], expected: "", limits: { maxOutputBytes: 3 }, error: "output limit exceeded" },
  { name: "empty input", args: ["--zero"], chunks: [], expected: "" },
  { name: "default newline delimiter with embedded NUL", args: [], chunks: ["ab\0cd\nxy"], expected: "dc\0ba\nyx" },
]) {
  test(`rev record delimiter: ${fixture.name}`, async () => {
    const output: Uint8Array[] = [];
    let stderr = "";
    const result = await createRevCommand({ limits: fixture.limits ?? {} }).execute({
      command: "rev", args: fixture.args, cwd: "/",
      env: { LC_ALL: fixture.locale ?? "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
      stdin: { async *[Symbol.asyncIterator]() {
        for (const chunk of fixture.chunks) yield new TextEncoder().encode(chunk);
      } },
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, fixture.error ? 1 : 0, stderr);
    if (fixture.error) assert.ok(stderr.includes(fixture.error), stderr);
    else assert.equal(stderr, "");
    if (fixture.limits?.maxChunkBytes) assert.ok(output.every(chunk => chunk.length <= fixture.limits!.maxChunkBytes!));
    assert.equal(Buffer.concat(output).toString("utf8"), fixture.expected);
  });
}
