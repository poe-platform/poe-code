import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";

async function run(format: string, value: unknown, limits: Partial<YqLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
  try {
    const result = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments(["-p=json", `-o=${format}`, "."]),
      cwd: "/", env: {}, fs, stdin: toByteSource(JSON.stringify(value)), signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } },
    });
    return [result.exitCode, Buffer.concat(chunks).toString(), Buffer.concat(errors).toString()];
  } finally { await fs.destroy(); }
}

for (const format of ["shell", "toml", "xml"]) {
  test(`${format} scans a large key without allocating a character array`, async t => {
    const from = Array.from;
    t.mock.method(Array, "from", (...args: Parameters<typeof Array.from>) => {
      assert.ok(typeof args[0] !== "string" || args[0].length <= 8192, "must not materialize every key character");
      return Reflect.apply(from, Array, args);
    });
    const key = "a".repeat(16384);
    const expected = format === "shell" ? `${key}=1\n` : format === "toml" ? `${key} = 1\n` : `<${key}>1</${key}>\n`;
    assert.deepEqual(await run(format, { [key]: 1 }), [0, expected, ""]);
  });
}

for (const [key, shell, toml, xml] of [
  ["a_Z9", "a_Z9", "a_Z9", "a_Z9"],
  ["9a", null, "9a", "9a"],
  ["a-b", null, "a-b", "a-b"],
  ["", null, '""', null],
  ["a b", null, '"a b"', null],
  ["a\t", null, '"a\\t"', null],
  ["a\r\n", null, '"a\\r\\n"', null],
  ["é", null, '"é"', "é"],
  ["𐀀", null, '"𐀀"', "𐀀"],
  ["a'", null, '"a\'"', null],
  ['a"', null, '"a\\""', null],
  ["a?", null, '"a?"', "a?"],
] as const) {
  for (const [format, name] of [["shell", shell], ["toml", toml], ["xml", xml]] as const) {
    test(`${format} preserves key ${JSON.stringify(key)}`, async () => {
      const expected = name === null
        ? [1, "", `Error: invalid ${format === "shell" ? "shell variable" : "XML element"} name\n`]
        : [0, format === "shell" ? `${name}=1\n` : format === "toml" ? `${name} = 1\n` : `<${name}>1</${name}>\n`, ""];
      assert.deepEqual(await run(format, { [key]: 1 }), expected);
    });
  }
}

for (const format of ["shell", "toml", "xml"]) {
  test(`${format} preserves output quota boundaries for keys`, async () => {
    const key = "a".repeat(32);
    const output = format === "shell" ? `${key}=1\n` : format === "toml" ? `${key} = 1\n` : `<${key}>1</${key}>\n`;
    // Native JSON encoding also checks this quota before format-specific validation.
    const limit = Math.max(Buffer.byteLength(JSON.stringify({ [key]: 1 })) + 1, Buffer.byteLength(output));
    assert.deepEqual(await run(format, { [key]: 1 }, { maxOutputBytes: limit }), [0, output, ""]);
    assert.deepEqual(await run(format, { [key]: 1 }, { maxOutputBytes: limit - 1 }), [1, "", "Error: yq limit exceeded: maxOutputBytes\n"]);
  });
}

for (const format of ["shell", "xml"]) test(`${format} preserves quota failure before invalid-name diagnostics`, async () => {
  const value = { valid: 1, "bad name": 1 };
  assert.deepEqual(await run(format, value, { maxOutputBytes: 1 }), [1, "", "Error: yq limit exceeded: maxOutputBytes\n"]);
  assert.deepEqual(await run(format, value), [1, "", `Error: invalid ${format === "shell" ? "shell variable" : "XML element"} name\n`]);
});

test("TOML quotes table and inline-table keys consistently", async () => {
  assert.deepEqual(await run("toml", { "a b": { "": 1 }, list: [{ "😀": 2 }] }), [0, 'list = [{ "😀" = 2 }]\n\n["a b"]\n"" = 1\n', ""]);
});
