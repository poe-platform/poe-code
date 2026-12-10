import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createAwkCommand} from "./index.js";

const cases = JSON.parse(readFileSync(new URL("../tests/counters.json", import.meta.url), "utf8")) as {name: string; args: string[]; stdin: string; stdout: string; exitCode: number}[];
for (const file of [false, true]) for (const entry of cases) test(`awk counters ${file ? "file" : "inline"}: ${entry.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  if (file) await writeFuseFile(fs, "/program", new TextEncoder().encode(entry.args[0]!));
  const argumentValues = createCommandArguments(file ? ["--file", "/program", ...entry.args.slice(1)] : entry.args);
  let stdout = "", stderr = "";
  const result = await createAwkCommand().execute({command: "awk", args: argumentValues.args, argumentValues,
    cwd: "/", env: {LC_ALL: "C"}, fs: fs, stdin: toByteSource(entry.stdin),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    signal: new AbortController().signal});
  assert.deepEqual([result.exitCode, stdout], [entry.exitCode, entry.stdout]);
  assert.equal(stderr, "");
});
