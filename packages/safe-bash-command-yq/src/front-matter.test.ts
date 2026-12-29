import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./front-matter-cases.json" with {type: "json"};

// Recorded with Mike yq 4.54.3; the 80 focused delimiter cases also agree with 4.53.3.
for (const item of cases) test(`yq front matter: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [name, content] of Object.entries(item.files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(item.args),
      cwd: "/", env: {}, fs, stdin: toByteSource(item.stdin), signal: AbortSignal.timeout(5000),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    const files: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "." && name !== "..") files[name] = new TextDecoder().decode(await readFuseFile(fs, `/${name}`));
    }
    assert.deepEqual({exitCode: result.exitCode, stdout, stderr, files}, item.expected);
  } finally { await fs.destroy(); }
});
