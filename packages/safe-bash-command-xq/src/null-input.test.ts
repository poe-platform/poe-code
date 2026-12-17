import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createXqCommand, evalSyncXq } from "./index.js";

for (const flag of ["-n", "--null-input", "-cn"]) {
  const inputs = flag === "-n" ? ["not XML", "<a><b></a>", "", "<!DOCTYPE a><a/>", "<a/>"] : ["not XML", "<a/>"];
  for (const xml of inputs) {
    test(`xq ${flag} validates XML before accepting synchronous evaluation: ${JSON.stringify(xml)}`, async () => {
      const args = [flag, "42"];
      let stdout = "", stderr = "";
      const result = await createXqCommand().execute({
        command: "xq", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        stdin: toByteSource(xml), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const valid = xml === "<a/>";
      // The XML frontend validates its input even though jq evaluates against null.
      assert.equal(result.exitCode, valid ? 0 : 1, stderr);
      assert.equal(stdout, "42\n");
      if (valid) assert.equal(stderr, "");
      else assert.ok(stderr.includes("Invalid XML:"), stderr);
      const sync = evalSyncXq(new TextEncoder().encode(xml), args);
      if (valid) assert.deepEqual(sync, { jsonStr: "null", jqArgs: flag === "-cn" ? ["-c", "-n", "42"] : ["-n", "42"] });
      else assert.equal(sync, undefined, "invalid XML must fall back to normal execution");
    });
  }
}

test("xq null input keeps the validated XML conversion cache usable", () => {
  const xml = new TextEncoder().encode("<root>value</root>");
  assert.deepEqual(evalSyncXq(xml, ["-n", "."]), { jsonStr: "null", jqArgs: ["-n", "."] });
  assert.deepEqual(evalSyncXq(xml, ["-c", "."]), { jsonStr: '{"root":"value"}', jqArgs: ["-c", "."] });
  assert.deepEqual(evalSyncXq(xml, ["-n", "."]), { jsonStr: "null", jqArgs: ["-n", "."] });
});
