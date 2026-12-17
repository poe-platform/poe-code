import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";

async function run(args: string[], files: Record<string, string> = {}, input = "", limits: Partial<YqLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, content] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits }).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const contents: Record<string, string> = {};
  for (const name of Object.keys(files)) contents[name] = new TextDecoder().decode(await readFuseFile(fs, `/${name}`));
  return { result: [result.exitCode, stdout, stderr], files: contents };
}

// Mike yq v4.53.3 pkg/yqlib/format.go and cmd/utils.go: recognized extensions
// select the input and default output formats; the first filename governs all inputs.
for (const [extensions, input, expected] of [
  [["hcl", "h", "tf"], "value = 7\n", '{"value":7}\n'],
  [["kyaml", "ky"], '{value: 7,}\n', '{"value":7}\n'],
  [["lua", "l"], "return {value = 7}", '{"value":7}\n'],
  [["toml", "TOML"], "value = 7\n", '{"value":7}\n'],
  [["xml", "x"], "<value>seven</value>\n", '{"value":"seven"}\n'],
  [["csv", "c"], "value\n7\n", '[{"value":7}]\n'],
  [["tsv", "t"], "value\n7\n", '[{"value":7}]\n'],
  [["props", "properties", "p"], "value = seven\n", '{"value":"seven"}\n'],
  [["ini", "i"], "value = seven\n", '{"value":"seven"}\n'],
  [["base64"], "c2V2ZW4=", '"seven"\n'],
  [["uri"], "seven+words", '"seven words"\n'],
  [["json", "j", "JSON"], '{"value":7}\n', '{"value":7}\n'],
  [["yaml", "yml", "y", "unknown", "", "constructor"], "value: 7\n", '{"value":7}\n'],
] as const) for (const extension of extensions) test(`automatic input format: ${extension || "no extension"}`, async () => {
  const name = extension ? `data.${extension}` : "data";
  const files = { [name]: input };
  assert.deepEqual(await run(["-ojson", "-I0", ".", name], files), { result: [0, expected, ""], files });
});

for (const [name, input] of [
  ["data.toml", "value = 7\n"], ["data.xml", "<value>seven</value>\n"],
  ["data.csv", "value\n7\n"], ["data.tsv", "value\n7\n"],
  ["data.properties", "value = seven\n"],
] as const) test(`automatic output format: ${name}`, async () => {
  const files = { [name]: input };
  assert.deepEqual(await run([name], files), { result: [0, input, ""], files });
});

for (const mode of ["eval", "eval-all"]) test(`${mode} uses the first filename's format for all operands`, async () => {
  const files = { "first.toml": "value = 1\n", "second.yaml": "value = 2\n" };
  assert.deepEqual(await run([mode, "-ojson", "-I0", ".value", ...Object.keys(files)], files), { result: [0, "1\n2\n", ""], files });
});

test("explicit input and output formats override filenames", async () => {
  const files = { "data.toml": "value: 7\n" };
  assert.deepEqual(await run(["-pyaml", "-oyaml", ".", "data.toml"], files), { result: [0, "value: 7\n", ""], files });
});

test("stdin defaults to YAML", async () => {
  assert.deepEqual(await run([".value"], {}, "value: seven\n"), { result: [0, "seven\n", ""], files: {} });
});

test("in-place editing retains the detected format", async () => {
  assert.deepEqual(await run(["-i", ".value = 8", "data.toml"], { "data.toml": "value = 7\n" }), {
    result: [0, "", ""], files: { "data.toml": "value = 8\n" },
  });
});

test("automatically detected codecs retain input limits and failed edits preserve the file", async () => {
  const files = { "data.toml": "value = 7\n" };
  const result = await run(["-i", ".value = 8", "data.toml"], files, "", { maxInputBytes: 4 });
  assert.equal(result.result[0], 1);
  assert.equal(result.result[1], "");
  assert.match(String(result.result[2]), /maxInputBytes/);
  assert.deepEqual(result.files, files);
});

for (const extension of ["sh"]) test(`automatic detection preserves the bounded profile for .${extension}`, async () => {
  const files = { [`data.${extension}`]: "value: 7\n" };
  const result = await run(["-ojson", ".", ...Object.keys(files)], files);
  assert.equal(result.result[0], 1);
  assert.equal(result.result[1], "");
  assert.match(String(result.result[2]), /not supported|does not support decoding/);
  assert.deepEqual(result.files, files);
  assert.deepEqual(await run(["-pyaml", "-oyaml", ".", ...Object.keys(files)], files), {
    result: [0, "value: 7\n", ""], files,
  });
});

for (const [name, input, output] of [
  ["data.hcl", "value = 7\n", "value = 8\n"],
  ["data.kyaml", "{value: 7,}\n", "{\n  value: 8,\n}\n"],
  ["data.lua", "return {value = 7}", 'return {\n\t["value"] = 8;\n};\n'],
] as const) test(`in-place editing preserves ${name}'s format`, async () => {
  assert.deepEqual(await run(["-i", ".value = 8", name], { [name]: input }), {
    result: [0, "", ""], files: { [name]: output },
  });
  const files = { [name]: input };
  const failed = await run(["-i", ".value = 8", name], files, "", { maxOutputBytes: 2 });
  assert.equal(failed.result[0], 1);
  assert.deepEqual(failed.files, files);
});
