import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./anchor-replacement-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3.
for (const item of cases) for (const inplace of [false, true]) {
  test(`yq anchor replacement${inplace ? " in place" : ""}: ${item.args.join(" ")} on ${JSON.stringify(item.input)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (inplace) await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(item.input));
    let stdout = "", stderr = "";
    const context = {
      command: "yq", cwd: "/", env: {}, fs: fs, stdin: toByteSource(inplace ? "" : item.input), signal: new AbortController().signal,
      stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}},
    };
    const args = inplace ? [...item.args.slice(0, -1), "-i", item.args.at(-1)!, "/input.yaml"] : item.args;
    const result = await createYqCommand().execute({...context, ...createCommandArguments(args)});
    assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, inplace ? "" : item.stdout, item.stderr]);
    if (inplace) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), item.stdout);
      if (!item.args.at(-1)!.includes("|")) {
        const json = cases.find(other => other.input === item.input && other.args.at(-1) === item.args.at(-1) && other.args.includes("-ojson"))!;
        stdout = "";
        const reloaded = await createYqCommand().execute({...context, ...createCommandArguments([...(item.args.includes("-ojson") ? ["-pjson"] : []), "-ojson", "-I0", ".", "/input.yaml"])});
        assert.deepEqual([reloaded.exitCode, stdout, stderr], [0, json.stdout, ""]);
      }
    }
  });
}
