import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { command, settings } from "./stream-inspection/shared.js";

for (const fixture of [
  { name: "owned invalid UTF-8 at the byte limit", values: [shellValueFromBytes(Uint8Array.of(0xff))], limit: 1, accepted: true },
  { name: "owned bytes over the limit", values: [shellValueFromBytes(Uint8Array.of(0xff, 0xfe))], limit: 1, accepted: false },
  { name: "mixed arguments at the byte limit", values: ["-s", shellValueFromBytes(Uint8Array.of(0xff))], limit: 3, accepted: true },
  { name: "mixed arguments over the byte limit", values: ["-s", shellValueFromBytes(Uint8Array.of(0xff))], limit: 2, accepted: false },
  { name: "ASCII at the byte limit", values: ["a"], limit: 1, accepted: true },
  { name: "UTF-8 at the byte limit", values: ["é"], limit: 2, accepted: true },
  { name: "UTF-8 over the byte limit", values: ["é"], limit: 1, accepted: false },
  { name: "literal replacement character over the byte limit", values: ["\ufffd"], limit: 1, accepted: false },
]) {
  test(`stream-inspection counts ${fixture.name}`, async () => {
    const argumentValues = createCommandArguments(fixture.values);
    let stdout = "";
    let stderr = "";
    let ran = false;
    const result = await command("strings", settings({ limits: { maxArgumentBytes: fixture.limit } }), async session => {
      ran = true;
      await session.output(new TextEncoder().encode("accepted\n"));
    }).execute({
      command: "strings", args: argumentValues.args, argumentValues,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, fixture.accepted ? 0 : 1, stderr);
    assert.equal(ran, fixture.accepted);
    assert.equal(stdout, fixture.accepted ? "accepted\n" : "");
    assert.equal(stderr, fixture.accepted ? "" : "strings: EFBIG: stream-inspection argument limit exceeded\n");
  });
}
