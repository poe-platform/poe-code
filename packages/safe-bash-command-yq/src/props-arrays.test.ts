import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";

async function run(input: string, mode = "stdin", limits: Partial<YqLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    if (mode !== "stdin") await writeFuseFile(fs, "/data.properties", new TextEncoder().encode(input));
    const result = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments([
        "-p=props", "-o=json", "-I=0", ...(mode === "inplace" ? ["-i"] : []),
        ".", mode === "stdin" ? "-" : "/data.properties",
      ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(mode === "stdin" ? input : ""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const file = mode === "stdin" ? undefined : new TextDecoder().decode(await readFuseFile(fs, "/data.properties"));
    return { exitCode: result.exitCode, stdout, stderr, file };
  } finally { await fs.destroy(); }
}

// Recorded with Mike Farah yq v4.54.3. Compare parsed values to preserve array/map types.
for (const [name, input, expected] of [
  ["contiguous", "items.0=a\nitems.1=b\n", { items: ["a", "b"] }],
  ["one-based", "items.1=a\nitems.2=b\n", { items: [null, "a", "b"] }],
  ["gap", "items.0=a\nitems.2=c\n", { items: ["a", null, "c"] }],
  ["nested", "items.0.name=alice\nitems.1.name=bob\n", { items: [{ name: "alice" }, { name: "bob" }] }],
  ["leading zero", "items.01=a\nitems.02=b\n", { items: [null, "a", "b"] }],
  ["numeric root", "0=a\n1=b\n", { "0": "a", "1": "b" }],
  ["ordinary dotted keys", "server.host=example.test\nserver.port=8080\n", { server: { host: "example.test", port: "8080" } }],
] as const) test(`properties paths: ${name}`, async () => {
  const result = await run(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), expected);
});

for (const mode of ["file", "inplace"]) test(`properties arrays from ${mode}`, async () => {
  const input = "items.0.name=alice\nitems.1.name=bob\n";
  const expected = '{"items":[{"name":"alice"},{"name":"bob"}]}\n';
  assert.deepEqual(await run(input, mode), {
    exitCode: 0, stdout: mode === "inplace" ? "" : expected, stderr: "",
    file: mode === "inplace" ? expected : input,
  });
});

for (const index of ["20", "4294967295", "9007199254740993"]) {
  test(`properties array expansion is bounded at index ${index}`, async () => {
    const input = `items.${index}=value\n`;
    const result = await run(input, "inplace", { maxParserNodes: 20 });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maxParserNodes/);
    assert.equal(result.file, input);
  });
}
