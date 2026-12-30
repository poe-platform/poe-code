import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createNlCommand } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}) {
  let stdout = "", stderr = "", consumed = false;
  const result = await createNlCommand().execute({
    command: "nl", ...createCommandArguments(args), cwd: "/", env: { LC_ALL: "C", ...env },
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() { consumed = true; yield new TextEncoder().encode("A\n"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr, consumed };
}

// Recorded GNU coreutils 9.4/9.12 ordering; no native executable is needed.
for (const [short, long, prefix, invalid, valid, diagnostic] of [
  ["w", "number-width", "number-w", "bad", "6", /invalid number/],
  ["w", "number-width", "number-w", "0", "6", /invalid number/],
  ["w", "number-width", "number-w", "2147483648", "6", /invalid number/],
  ["i", "line-increment", "l", "bad", "-2", /invalid line number/],
  ["v", "starting-line-number", "st", "bad", "-1", /invalid line number/],
  ["l", "join-blank-lines", "j", "bad", "2", /invalid line number of blank lines/],
  ["b", "body-numbering", "b", "bad", "all", /invalid numbering style/],
  ["h", "header-numbering", "hea", "bad", "none", /invalid numbering style/],
  ["f", "footer-numbering", "f", "bad", "text", /invalid numbering style/],
  ["n", "number-format", "number-f", "bad", "rz", /invalid line numbering format/],
] as const) {
  for (const information of ["--help", "--hel", "--version", "--v"]) {
    test(`nl validates ${long}=${invalid} in order with ${information}`, async () => {
      for (const option of [
        [`-${short}`, invalid], [`-${short}${invalid}`],
        [`--${long}`, invalid], [`--${long}=${invalid}`], [`--${prefix}=${invalid}`],
      ]) {
        for (const args of [option, [...option, information]]) {
          const result = await run(args);
          assert.equal(result.exitCode, 1, args.join(" "));
          assert.equal(result.stdout, "");
          assert.match(result.stderr, diagnostic);
          assert.equal(result.consumed, false);
        }
        const first = await run([information, ...option]);
        assert.equal(first.exitCode, 0, first.stderr);
        assert.equal(first.stderr, "");
        assert.equal(first.consumed, false);
        const afterValid = await run([`--${prefix}`, valid, information, ...option]);
        assert.deepEqual(afterValid, first);
        assert.match(first.stdout, information.startsWith("--h") ? /^Usage: nl / : /^nl \(safe-bash/);
      }
    });
  }
}

test("nl consumes information-looking values and respects option boundaries", async () => {
  const consumed = await run(["--number-s", "--help", "-w1"]);
  assert.equal(consumed.exitCode, 0, consumed.stderr);
  assert.equal(consumed.stdout, "1--helpA\n");
  const help = await run(["--help"]);
  assert.deepEqual(await run(["--number-s", "--version", "-w1", "--help", "--unknown"]), help);
  for (const env of [{}, { POSIXLY_CORRECT: "" }]) {
    const stopped = await run(["-w1", "--", "--help"], env);
    assert.equal(stopped.exitCode, 1);
    assert.equal(stopped.stdout, "");
  }
  const posix = await run(["-w1", "missing", "--help"], { POSIXLY_CORRECT: "" });
  assert.equal(posix.exitCode, 1);
  assert.equal(posix.stdout, "");
  assert.deepEqual(await run(["-w1", "missing", "--help"]), help);
});
