import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./root-scalar-header-cases.json" with {type: "json"};

// Output and file contents recorded from Mike yq 4.54.3.
for (const item of cases) test(`yq root scalar header: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [name, content] of Object.entries(item.files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(item.args),
      cwd: "/", env: {}, fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
    for (const [name, content] of Object.entries(item.outputFiles)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${name}`)), content);
  } finally { await fs.destroy(); }
});
