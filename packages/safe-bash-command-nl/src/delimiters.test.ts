import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { createNlCommand } from "./index.js";

// Recorded GNU 9.10 behavior: short updates preserve the delimiter length,
// including an empty delimiter that disables section recognition.
for (const option of ["-d ", "-d", "--section-delimiter ", "--section-delimiter="]) {
  for (const values of [[""], ["", "X"], ["", "XY"], ["abc", "", "X", "XY"]]) {
    for (const chunkSize of [1, 7]) {
      test(`nl keeps sections disabled: ${JSON.stringify(values)}, ${option}, ${chunkSize}-byte chunks`, async () => {
        const args = values.flatMap(value => option.endsWith(" ") || (option === "-d" && value === "")
          ? [option.trimEnd(), value] : [option + value]);
        const argumentValues = createCommandArguments(["-w1", "-s|", ...args]);
        const input = Buffer.from("a\nX\nXX\nXXX\nXY\nXYXY\nXYXYXY\nX:\nX:X:\nX:X:X:\n\nb\n");
        async function* stdin() {
          const chunk = new Uint8Array(chunkSize);
          for (let offset = 0; offset < input.length; offset += chunkSize) {
            const bytes = input.subarray(offset, offset + chunkSize);
            chunk.set(bytes);
            yield chunk.subarray(0, bytes.length);
            chunk.fill(0xff);
          }
        }
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        try {
          const result = await createNlCommand().execute({
            command: "nl", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C" },
            fs, stdin: stdin(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 0);
          assert.equal(stderr, "");
          assert.equal(stdout, "1|a\n2|X\n3|XX\n4|XXX\n5|XY\n6|XYXY\n7|XYXYXY\n8|X:\n9|X:X:\n10|X:X:X:\n  \n11|b\n");
        } finally { await fs.destroy(); }
      });
    }
  }
}

for (const byte of [0xff, 0x80, 0x21]) {
  const raw = Uint8Array.of(byte);
  const pair = Uint8Array.of(byte, 0x3b);
  const long = Uint8Array.of(byte, 0x3b, 0x3f);
  for (const option of ["-d ", "-d", "--section-delimiter ", "--section-delimiter="]) {
    for (const [scenario, values, delimiter] of [
      ["single", [raw], Uint8Array.of(byte, 0x3a)],
      ["pair", [pair], pair],
      ["long", [long], long],
      ["repeat", [Uint8Array.of(0x3f, 0x3b), raw], pair],
      ["disabled", [raw, new Uint8Array()], pair],
    ] as const) {
      test(`nl preserves delimiter bytes: ${byte}, ${option}, ${scenario}`, async () => {
        const args = values.flatMap(value => option.endsWith(" ") || (option === "-d" && value.length === 0)
          ? [option.trimEnd(), shellValueFromBytes(value)]
          : [shellValueFromBytes(Buffer.concat([Buffer.from(option), value]))]);
        const argumentValues = createCommandArguments(args);
        const stdin = Buffer.concat([Buffer.from("a\n"), delimiter, Buffer.from("\nb\n")]);
        const stdout: Buffer[] = [];
        let stderr = "";
        const result = await createNlCommand().execute({
          command: "nl", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C" },
          fs: createMemoryFuseFileSystem(), stdin: toByteSource(stdin),
          stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, "");
        const expected = scenario === "disabled"
          ? Buffer.concat([Buffer.from("     1\ta\n     2\t"), delimiter, Buffer.from("\n     3\tb\n")])
          : Buffer.from("     1\ta\n\n       b\n");
        assert.deepEqual(Buffer.concat(stdout), expected);
      });
    }
  }
}

// GNU coreutils 9.10 keeps the current suffix for one- and two-byte -d values.
for (const [values, delimiter] of [
  [["abc", "x"], "xbc"],
  [["abc", "xy"], "xyc"],
  [["ab", "x"], "xb"],
  [["abc", "wxyz"], "wxyz"],
  [["", "abc"], "abc"],
  [["", "X", "abc", "y"], "ybc"],
] as const) {
  test(`nl updates the current delimiter: ${values.join(" then ")}`, async () => {
    const argumentValues = createCommandArguments(["-w1", "-s|", ...values.flatMap(value => ["-d", value])]);
    let stdout = "";
    let stderr = "";
    const result = await createNlCommand().execute({
      command: "nl", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C" },
      fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(`a\n${delimiter}\nb\n${delimiter}${delimiter}\nc\n${delimiter}${delimiter}${delimiter}\nd\n`),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.equal(stdout, "1|a\n\n  b\n\n1|c\n\n  d\n");
  });
}
