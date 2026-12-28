import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

test("xq uses Unicode jq character classes for XML text in the C locale", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = "", stderr = "";
  const result = await createXqCommand().execute({
    command: "xq", args: ["-c", '.root | [scan("[[:alpha:]]+"), scan("[[:digit:]]"), scan("[[:punct:]]"), test("[^[:alnum:][:punct:]]")]'],
    cwd: "/", env: { LC_ALL: "C" }, fs, signal: new AbortController().signal,
    stdin: toByteSource("<root>éΩ中１。</root>"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, '["éΩ中","１","。",false]\n');
});
