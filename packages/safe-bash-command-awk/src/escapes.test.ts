import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createAwkCommand} from "./index.js";

const cases = JSON.parse(readFileSync(new URL("../tests/escapes.json", import.meta.url), "utf8")) as {name: string; args: string[]; stdin: string; stdout: string}[];
for (const entry of cases) test(`awk escape bytes: ${entry.name}`, async () => {
  const argumentValues = createCommandArguments(entry.args);
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createAwkCommand().execute({command: "awk", args: argumentValues.args, argumentValues,
    cwd: "/", env: {LC_ALL: "C"}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(Buffer.from(entry.stdin, "hex")),
    stdout: {async write(bytes) {chunks.push(bytes.slice());}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    signal: new AbortController().signal});
  assert.deepEqual([result.exitCode, stderr, Buffer.concat(chunks).toString("hex")], [0, "", entry.stdout]);
});
