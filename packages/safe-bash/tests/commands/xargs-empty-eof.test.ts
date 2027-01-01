import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncXargs, executionCommands } from "../../src/commands/execution.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { Shell } from "../../src/shell/shell.js";
import { fixture } from "./helpers.js";

// Recorded GNU findutils 4.9.0 / 4.10.0 results: only the final undelimited
// empty quoted word is omitted. Delimited empty records remain arguments.
const cases = [
  { input: '""', args: [] },
  { input: "''", args: [] },
  { input: 'a ""', args: ["a"] },
  { input: "a ''", args: ["a"] },
  { input: '"" ""', args: [""] },
  { input: "'' ''", args: [""] },
  { input: '"" ', args: [""] },
  { input: '""\n', args: [""] },
  { input: 'a "" ', args: ["a", ""] },
  { input: 'a ""\n', args: ["a", ""] },
  { input: "a", args: ["a"] },
  { input: "", args: [] },
  { input: "\0", args: [""], options: ["-0"] },
  { input: "a\0\0", args: ["a", ""], options: ["-0"] },
  { input: ":", args: [""], options: ["-d", ":"] },
  { input: "a::", args: ["a", ""], options: ["-d", ":"] },
];

for (const entry of cases) for (const options of [[], ["-r"], ["-r", "-n1"], ["-r", "-L1"]]) {
  const flags = [...options, ...(entry.options ?? [])];
  const batches = !entry.args.length ? (options.includes("-r") ? [] : [[]])
    : options.includes("-n1") || entry.options && options.includes("-L1")
      ? entry.args.map(arg => [arg]) : [entry.args];
  const label = `${JSON.stringify(entry.input)} ${flags.join(" ")}`;

  test(`Shell xargs empty EOF: ${label}`, async () => {
    const bytes = new TextEncoder().encode(entry.input);
    const fs = await fixture({ input: bytes });
    const shell = new Shell({ fs }).use(printfCommands());
    for (const command of executionCommands(() => assert.fail("Shell must invoke the child"))) shell.register(command);
    try {
      for (const source of ["whole", "reused-byte", "file"]) {
        const stdin = source === "reused-byte" ? (async function* () {
          const buffer = new Uint8Array(1);
          for (const byte of bytes) {
            buffer[0] = byte;
            yield buffer;
          }
        })() : source === "file" ? "ignored stdin" : bytes;
        const result = await shell.exec(
          `xargs ${flags.join(" ")} ${source === "file" ? "-a /work/input" : ""} sh -c 'printf "argc=%s\\n" "$#"' audit`,
          { stdin },
        );
        assert.equal(result.stderr, "", source);
        assert.equal(result.exitCode, 0, source);
        assert.equal(result.stdout, batches.map(args => `argc=${args.length}\n`).join(""), source);
      }
    } finally { await shell.dispose(); }
  });

  // Delimiter + line grouping intentionally falls back to asynchronous execution.
  if (entry.options && options.includes("-L1")) continue;
  test(`synchronous xargs empty EOF: ${label}`, () => {
    const bytes = new TextEncoder().encode(entry.input);
    const expected = batches.map(args => (args.length ? args : [""]).map(arg => `[${arg}]`).join("")).join("");
    assert.equal(evalSyncXargs(bytes, [...flags, "printf", "[%s]"]), expected);
    assert.equal(evalSyncXargs(bytes, [...flags, "echo", "initial"]),
      batches.map(args => ["initial", ...args].join(" ") + "\n").join(""));
    assert.equal(evalSyncXargs(undefined, [...flags, "-a", "/input", "printf", "[%s]"], path => {
      assert.equal(path, "/input");
      return bytes;
    }), expected);
  });
}
