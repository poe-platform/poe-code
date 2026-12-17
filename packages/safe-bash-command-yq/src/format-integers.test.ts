import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";

async function run(format: string, input: string, limits: Partial<YqLimits> = {}) {
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits }).execute({
    command: "yq", ...createCommandArguments([`-o=${format}`, "."]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return [result.exitCode, stdout, stderr];
}

// The native integer contract preserves signed 64-bit values across output formats.
for (const value of ["42", "9007199254740991", "9007199254740993", "-9007199254740993", "9223372036854775807", "-9223372036854775808"]) {
  for (const [format, input, expected] of [
    ["csv", `[[${value}, 1.5, true, null, "${value}"]]`, `${value},1.5,true,,${value}\n`],
    ["tsv", `[[${value}, 1.5, true, null, "${value}"]]`, `${value}\t1.5\ttrue\t\t${value}\n`],
    ["toml", `{ "id": ${value}, "text": "${value}" }`, `id = ${value}\ntext = "${value}"\n`],
    ["ini", `{ "id": ${value} }`, `id = ${value}\n`],
    ["props", `{ "nested": { "id": ${value} } }`, `nested.id = ${value}\n`],
    ["shell", `{ "nested": { "id": ${value} } }`, `nested_id=${value}\n`],
    ["xml", `{ "id": ${value} }`, `<id>${value}</id>\n`],
    ["lua", `{ "id": ${value}, "text": "${value}" }`, `return {\n\t["id"] = ${value};\n\t["text"] = "${value}";\n};\n`],
  ] as const) test(`${format} preserves integer ${value}`, async () => {
    assert.deepEqual(await run(format, input), [0, expected, ""]);
  });
}

for (const [format, input, expected] of [
  ["csv", '[[[9007199254740993], {"id": -9007199254740993}]]', '[9007199254740993],"{""id"":-9007199254740993}"\n'],
  ["toml", '{"ids": [9007199254740993, {"id": -9007199254740993}]}', 'ids = [9007199254740993, { id = -9007199254740993 }]\n'],
  ["ini", '{"ids": [9007199254740993]}', 'ids = [9007199254740993]\n'],
  ["xml", '{"id": {"+@value": 9007199254740993, "+content": -9007199254740993}}', '<id value="9007199254740993">-9007199254740993</id>\n'],
] as const) test(`${format} preserves nested integers`, async () => {
  assert.deepEqual(await run(format, input), [0, expected, ""]);
});

for (const [format, input, expected] of [
  ["base64", '"9007199254740993"', "OTAwNzE5OTI1NDc0MDk5Mw=="],
  ["uri", '"9007199254740993"', "9007199254740993"],
] as const) test(`${format} keeps string encoding`, async () => {
  assert.deepEqual(await run(format, input), [0, expected, ""]);
});

test("exact integer output still respects the output limit", async () => {
  const expected = "<id>9007199254740993</id>\n";
  assert.deepEqual(await run("xml", "id: 9007199254740993", { maxOutputBytes: expected.length }), [0, expected, ""]);
  const [status, stdout, stderr] = await run("xml", "id: 9007199254740993", { maxOutputBytes: expected.length - 1 });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.ok(String(stderr).includes("maxOutputBytes"));
});
