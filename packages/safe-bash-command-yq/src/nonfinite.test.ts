import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./nonfinite-cases.json" with {type: "json"};

// Output bytes captured from Mike yq 4.54.3. Failed saves retain existing
// files, following safe-bash’s atomic output policy (native split truncates).
for (const item of cases) test(`yq non-finite float: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const file of item.files ?? []) await writeFuseFile(fs, file.path, new TextEncoder().encode(file.before));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  for (const file of item.files ?? []) assert.equal(new TextDecoder().decode(await readFuseFile(fs, file.path)), file.after);
});
