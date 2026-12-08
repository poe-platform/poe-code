import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./split-filename-cases.json" with {type: "json"};

// Filenames and bytes captured from Mike yq 4.54.3.
for (const item of cases) test(`yq split filenames: ${item.args.join(" ")}`, async () => {
  let stdout = "", stderr = "";
  const fs = createMemoryFileSystem();
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: fs.fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  for (const [path, expected] of Object.entries(item.files)) assert.equal(new TextDecoder().decode(await fs.readFile(`/${path}`)), expected);
  if (Object.keys(item.files).length === 0) assert.deepEqual(await fs.readdir("/"), []);
  if (item.args.includes('"a","b"')) await assert.rejects(fs.readFile("/b.yml"), {code: "ENOENT"});
});
