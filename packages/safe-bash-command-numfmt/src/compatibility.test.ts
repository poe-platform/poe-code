import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createNumfmtCommand} from "./index.js";
import {unit} from "./selection.js";

const cases = ["units", "fields", "numbers", "suffixes", "formats", "options"].flatMap(name => JSON.parse(readFileSync(new URL(`../tests/${name}.json`, import.meta.url), "utf8"))) as {args: string[]; stdin?: string; stdout: string; stderr: string; exitCode: number}[];
for (const entry of cases) test(`numfmt: ${JSON.stringify(entry.args)}`, async () => {
  const argumentValues = createCommandArguments(entry.args);
  let stdout = "", stderr = "";
  const result = await createNumfmtCommand().execute({command: "numfmt", args: argumentValues.args, argumentValues,
    cwd: "/", env: {LC_ALL: "C"}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(entry.stdin ?? ""),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    signal: new AbortController().signal});
  assert.deepEqual([result.exitCode, stdout, stderr], [entry.exitCode, entry.stdout, entry.stderr]);
});

test("unit sizes retain all 64 bits and tolerate Wasm memory growth", () => {
  assert.equal(unit("18446744073709551615", false), 18446744073709551615n);
  assert.equal(unit("0".repeat(1_000_000) + "2Ki", false), 2048n);
  assert.equal(unit("+1", false), 1n);
});
