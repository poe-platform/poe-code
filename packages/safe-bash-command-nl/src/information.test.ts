import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, createCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { createNlCommand, createNlCommands, nlCommands } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}, command = createNlCommand(), events: string[] = []) {
  let stdout = "", stderr = "", consumed = false;
  const result = await command.execute({
    command: "nl", ...createCommandArguments(args), cwd: "/", env: { LC_ALL: "C", ...env },
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() { consumed = true; yield new TextEncoder().encode("A\n"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); events.push("stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); events.push("stderr"); } },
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
          const deferred = "bhfn".includes(short) && args.at(-1) === information;
          assert.equal(result.exitCode, deferred ? 0 : 1, args.join(" "));
          if (deferred) assert.match(result.stdout, information.startsWith("--h") ? /^Usage: nl / : /^nl \(safe-bash/);
          else assert.equal(result.stdout, "");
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

test("nl retains all style/format diagnostics while parsing subsequent options", async () => {
  const errors = "nl: invalid numbering style: 'bad'\nnl: invalid line numbering format: 'bad'\n";
  for (const information of ["--help", "--version"]) {
    const result = await run(["-bbad", "-nbad", information]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, (await run([information])).stdout);
    assert.equal(result.stderr, errors);
    assert.equal(result.consumed, false);
  }
  for (const suffix of [[], ["-ba", "-nrn"], ["--", "--help"], ["missing", "--help"]]) {
    const result = await run(["-bbad", "-nbad", ...suffix], { POSIXLY_CORRECT: "" });
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: errors, consumed: false });
  }
  for (const fatal of ["-wbad", "-bp["]) {
    const result = await run(["-bbad", "-nbad", fatal, "--help"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith(errors), result.stderr);
    assert.ok(result.stderr.length > errors.length);
    assert.equal(result.consumed, false);
  }
});

const factories: Record<string, () => CommandDefinition | Promise<CommandDefinition>> = {
  direct: createNlCommand,
  family: () => createNlCommands()[0]!,
  plugin: async () => {
    const commands = new CommandRegistry();
    await nlCommands().setup({ commands, use() {}, registerFileSystem() {} });
    return commands.get("nl")!;
  },
};

for (const [factory, create] of Object.entries(factories)) {
  for (const syntax of ["--audit-unknown", "-Q", "--num", "--no-renumber=x", "--help=x"]) {
    test(`nl ${factory} defers ${syntax} until after information options`, async () => {
      const command = await create();
      const failure = await run([syntax], {}, command);
      assert.equal(failure.exitCode, 1);
      assert.equal(failure.stdout, "");
      assert.match(failure.stderr, /^nl: /);
      assert.equal(failure.consumed, false);
      for (const information of ["--help", "--hel", "--version", "--v"]) {
        const expected = await run([information], {}, command);
        const events: string[] = [];
        assert.deepEqual(await run([syntax, information], {}, command, events), { ...expected, stderr: failure.stderr });
        assert.equal(events[0], "stderr");
        assert.equal(events.at(-1), "stdout");
        assert.deepEqual(await run([information, syntax], {}, command), expected);
      }
      for (const [suffix, env] of [
        [["--", "--help"], {}], [["missing", "--help"], { POSIXLY_CORRECT: "" }],
        [["-s", "--help"], {}], [["--number-s=--help"], {}],
      ] as [string[], Record<string, string>][]) {
        assert.deepEqual(await run([syntax, ...suffix], env, command), failure);
      }
    });
  }

  test(`nl ${factory} retains mixed diagnostics and stops at fatal numeric errors`, async () => {
    const command = await create();
    const args = ["-bbad", "--unknown", "-QZnbad", "--help=x"];
    const errors = "nl: invalid numbering style: 'bad'\nnl: unrecognized option '--unknown'\n"
      + "nl: invalid option -- 'Q'\nnl: invalid option -- 'Z'\nnl: invalid line numbering format: 'bad'\n"
      + "nl: option '--help' does not take an argument\n";
    const help = await run(["--help"], {}, command);
    assert.deepEqual(await run([...args, "--hel"], {}, command), { ...help, stderr: errors });
    assert.deepEqual(await run(args, {}, command), { exitCode: 1, stdout: "", stderr: errors, consumed: false });
    for (const fatal of ["-wbad", "-ibad", "-vbad", "-lbad", "-w", "--number-width"]) {
      const suffix = fatal === "-w" || fatal === "--number-width" ? [fatal] : [fatal, "--help"];
      const failure = await run(suffix, {}, command);
      assert.deepEqual(await run([...args, ...suffix], {}, command), { ...failure, stderr: errors + failure.stderr });
      assert.equal(failure.exitCode, 1);
      assert.equal(failure.stdout, "");
      assert.equal(failure.consumed, false);
    }
  });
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
