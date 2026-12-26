import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, shellValueFromBytes, type ShellValue } from "../../src/contracts/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { Shell, ShellLimitError, CommandRegistry, createMemoryFuseFileSystem } from "../../src/index.js";

const raw = (...bytes: number[]) => shellValueFromBytes(Uint8Array.from(bytes));
const input = Buffer.from("fffffeefbfbd4141ffff", "hex");
// Recorded GNU coreutils outputs under LC_ALL=C and C.UTF-8; no host tr is run.
const cases: readonly [string, readonly ShellValue[], string][] = [
  ["delete FF", ["-d", raw(255)], "feefbfbd4141"],
  ["delete FE", ["-d", raw(254)], "ffffefbfbd4141ffff"],
  ["delete U+FFFD", ["-d", "�"], "fffffe4141ffff"],
  ["translate FF to FE", [raw(255), raw(254)], "fefefeefbfbd4141fefe"],
  ["translate FF to FF", [raw(255), raw(255)], "fffffeefbfbd4141ffff"],
  ["translate FF to U+FFFD", [raw(255), "�"], "efeffeefbfbd4141efef"],
  ["translate FE to FF", [raw(254), raw(255)], "ffffffefbfbd4141ffff"],
  ["squeeze FF", ["-s", raw(255)], "fffeefbfbd4141ff"],
  ["complement FF", ["-cd", raw(255)], "ffffffff"],
  ["octal escape", ["-d", "\\377"], "feefbfbd4141"],
  ["UTF-8 bytes", ["-d", raw(239, 191, 189)], "fffffe4141ffff"],
  ["ASCII class", ["--delete", "[:upper:]"], "fffffeefbfbdffff"],
  ["raw range", ["-d", raw(254, 45, 255)], "efbfbd4141"],
  ["raw equivalence", ["-d", raw(91, 61, 255, 61, 93)], "feefbfbd4141"],
  ["raw repeat", [raw(254, 255), raw(91, 255, 42, 93)], "ffffffefbfbd4141ffff"],
  ["quoted raw byte", ["-d", raw(92, 255)], "feefbfbd4141"],
  ["option terminator", ["-d", "--", raw(45, 255)], "feefbfbd4141"],
  ["delete and squeeze", ["-ds", raw(254), raw(255)], "ffefbfbd4141ff"],
];

for (const locale of ["C", "C.UTF-8"]) for (const width of [input.length, 1, 3]) {
  test(`tr preserves operand bytes with ${width}-byte chunks in ${locale}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const tr = streamCommands().find(command => command.name === "tr")!;
    // Repeat with new carriers to exercise both consecutive and interleaved cache hits.
    for (const [name, values, expected] of [...cases, ...cases]) for (let repeat = 0; repeat < 2; repeat++) {
      const args = createCommandArguments(values);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await tr.execute({
        command: "tr", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: locale }, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          const buffer = new Uint8Array(width);
          for (let offset = 0; offset < input.length; offset += width) {
            const chunk = input.subarray(offset, offset + width);
            buffer.set(chunk);
            yield buffer.subarray(0, chunk.length);
            yield new Uint8Array();
          }
        })(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, name);
      assert.equal(Buffer.concat(stderr).toString(), "", name);
      assert.equal(Buffer.concat(stdout).toString("hex"), expected, name);
    }
  });
}

test("public shell tr retains raw set operands and output limits", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry(streamCommands()) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [script, expected] of [
    ["tr -d $'\\xff'", "feefbfbd4141"],
    ["from=$'\\xff'; to=$'\\xfe'; tr \"$from\" \"$to\"", "fefefeefbfbd4141fefe"],
    ["tr -s $'\\xff'", "fffeefbfbd4141ff"],
    ["tr -cd $'\\xff'", "ffffffff"],
    ["tr -d '�'", "fffffe4141ffff"],
  ] as const) {
    const result = await shell.exec(script, { stdin: input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected, script);
  }
  await assert.rejects(shell.exec("tr $'\\xff' $'\\xfe'", { stdin: input, limits: { maxOutputBytes: 3 } }),
    error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
});
