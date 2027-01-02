import assert from "node:assert/strict";
import test from "node:test";
import { streamCommands } from "../../src/commands/streams.js";
import { run } from "./helpers.js";

for (const [text, words] of [["alpha\tbeta\né \u2003猫\nx", 5], ["éclair", 1], ["ascii\n", 1], ["\u00a0a\u2007b\u2060c", 3]] as const) {
  test(`wc counts ASCII prefixes and split UTF-8: ${JSON.stringify(text)}`, async () => {
    const input = Buffer.from(text);
    for (let split = 0; split <= input.length; split++) {
      const result = await run("wc", ["-lwmc", "--total=only"], {
        commands: streamCommands(),
        stdin: (async function* () { yield input.subarray(0, split); yield input.subarray(split); })(),
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${text.split("\n").length - 1} ${words} ${Array.from(text).length} ${input.length}\n`);
    }
  });
}

test("wc -m counts split characters and newlines without requesting line totals", async () => {
  const result = await run("wc", ["-m"], {
    commands: streamCommands(),
    stdin: (async function* () { yield Uint8Array.of(0xc3); yield Uint8Array.of(0xa9, 10, 10); })(),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), "3");
});

test("wc selects word, character and width counts across split UTF-8", async () => {
  const input = Buffer.from("猫\té a\n");
  for (const [flag, expected] of [["-w", "3"], ["-m", "6"], ["-L", "11"]] as const) {
    const result = await run("wc", [flag], {
      commands: streamCommands(),
      stdin: (async function* () { for (const byte of input) yield Uint8Array.of(byte); })(),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});
