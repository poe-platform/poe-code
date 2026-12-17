import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

async function run(mode: string, terminal?: number, chunkSize = 1,
  limits: Partial<StringsLimits> = {}, env: Record<string, string> = {}) {
  const bytes = new TextEncoder().encode("\0Aé€B\0é\0");
  const output: Uint8Array[] = [];
  let stderr = "";
  const context: CommandContext = {
    command: "strings", args: createCommandArguments(["-U", mode, "-n", "4", "-t", "x"]).args,
    cwd: "/", env, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
    })(),
    stdout: { async write(chunk) { output.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    ...(terminal === undefined ? {} : { shellPredicates: {
      terminal: descriptor => descriptor === terminal,
      variable: () => false, reference: () => false, option: () => false,
    } }),
  };
  const result = await createStringsCommand({ limits }).execute(context);
  return { ...result, stdout: Buffer.concat(output).toString(), stderr };
}

// GNU binutils 2.44 strings.c display_utf8_char: isatty(1), red on white,
// then reset after each escape. Color bytes do not count as input characters.
test("highlight colors Unicode escapes only when stdout is a terminal", async () => {
  for (const [mode, terminal, expected] of [
    ["highlight", 1, "A\x1b[31;47m\\u00e9\x1b[0m\x1b[31;47m\\u20ac\x1b[0mB"],
    ["h", 1, "A\x1b[31;47m\\u00e9\x1b[0m\x1b[31;47m\\u20ac\x1b[0mB"],
    ["highlight", 0, "A\\u00e9\\u20acB"],
    ["highlight", undefined, "A\\u00e9\\u20acB"],
    ["escape", 1, "A\\u00e9\\u20acB"],
  ] as const) {
    for (const chunkSize of [1, 32]) {
      assert.deepEqual(await run(mode, terminal, chunkSize), {
        exitCode: 0, stdout: `      1 ${expected}\n`, stderr: "",
      });
    }
  }
});

test("locale preserves UTF-8 bytes independently of host locale and terminal", async () => {
  for (const env of [{}, { LC_ALL: "C" }, { LANG: "C.UTF-8" }]) {
    assert.deepEqual(await run("locale", 1, 1, {}, env), {
      exitCode: 0, stdout: "      1 Aé€B\n", stderr: "",
    });
  }
});

test("highlight escape and color bytes count toward record and output limits", async () => {
  // 2 ASCII bytes + 2 * (8-byte color + 6-byte escape + 4-byte reset).
  assert.equal((await run("highlight", 1, 32, { maxRecordBytes: 38, maxOutputBytes: 47 })).exitCode, 0);
  for (const [limits, label] of [
    [{ maxRecordBytes: 37 }, "record"], [{ maxOutputBytes: 46 }, "output"],
  ] as const) {
    const result = await run("highlight", 1, 32, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
    assert.ok(Buffer.byteLength(result.stdout) <= (limits.maxOutputBytes ?? Infinity));
  }
});
