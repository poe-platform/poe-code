import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

async function run(mode: string, terminal?: number, chunkSize = 1,
  limits: Partial<StringsLimits> = {}, env: Record<string, string> = {},
  bytes = new TextEncoder().encode("\0Aé€B\0é\0")) {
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

// Recorded GNU binutils 2.44 output, including non-scalar four-byte sequences.
// These historical escapes are deliberately not canonical Unicode code points.
test("four-byte escapes preserve GNU's historical calculation for every lead byte", async () => {
  const bytes = Uint8Array.of(
    65, 0xf0, 0x9f, 0x98, 0x80, 0xf1, 0x80, 0x80, 0x80,
    0xf2, 0x80, 0x80, 0x80, 0xf3, 0x80, 0x80, 0x80,
    0xf4, 0x80, 0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf,
    66, 0xf5, 0x80, 0x80, 0x80, 0xf6, 0x80, 0x80, 0x80,
    0xf7, 0x80, 0x80, 0x80, 90, 0,
  );
  const escaped = "A\\u07c600\\u400000\\u800000\\uc00000\\u1000000\\u103cfffB\\u1400000\\u1800000\\u1c00000Z";
  for (const mode of ["escape", "e", "highlight", "h", "hex"]) {
    const expected = mode === "hex"
      ? "A<0xf09f9880><0xf1808080><0xf2808080><0xf3808080><0xf4808080><0xf48fbfbf>B<0xf5808080><0xf6808080><0xf7808080>Z"
      : escaped;
    for (const chunkSize of [1, 3, bytes.length]) {
      assert.deepEqual(await run(mode, undefined, chunkSize, {}, { LC_ALL: "C" }, bytes), {
        exitCode: 0, stdout: `      0 ${expected}\n`, stderr: "",
      });
    }
  }
});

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
