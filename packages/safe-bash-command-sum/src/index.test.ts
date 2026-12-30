import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { CommandRegistry, toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createSumCommand, sumCommands, type SumCommandsOptions } from "./index.js";

async function run(args: string[] = [], input: string | ByteSource = "abc", options: SumCommandsOptions = {}, extra: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/a", new TextEncoder().encode("abc"));
    await writeFuseFile(fs, "/work/-s", new Uint8Array());
    await writeFuseFile(fs, "/work/--help", new Uint8Array());
    await writeFuseFile(fs, "/work/--version", new Uint8Array());
    let stdout = "", stderr = "";
    const result = await createSumCommand(options).execute({
      command: "sum", args, cwd: "/work", env: {}, fs,
      stdin: typeof input === "string" ? toByteSource(input) : input,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal, ...extra,
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const [args, input, expected] of [
  [[], "abc", "16556     1\n"],
  [[], "", "00000     0\n"],
  [["a"], "", "16556     1 a\n"],
  [["a", "-", "-"], "abc", "16556     1 a\n16556     1 -\n00000     0 -\n"],
  [["--", "-s"], "", "00000     0 -s\n"],
  [["-r"], "abc", "16556     1\n"],
  [["-s"], "abc", "294 1\n"],
  [["--sysv", "a"], "", "294 1 a\n"],
  [["-sr"], "abc", "16556     1\n"],
  [["-rs"], "abc", "294 1\n"],
] as const) test(`sum ${args.join(" ")} preserves native output for ${JSON.stringify(input)}`, async () => {
  assert.deepEqual(await run([...args], input), { exitCode: 0, stdout: expected, stderr: "" });
});

for (const size of [0, 1, 512, 513, 1024, 1025, 65537]) {
  test(`sum counts blocks across streamed ${size}-byte input`, async () => {
    async function* input() {
      for (let offset = 0; offset < size; offset += 17) yield new Uint8Array(Math.min(17, size - offset));
    }
    assert.equal((await run([], input())).stdout, `00000 ${String(Math.ceil(size / 1024)).padStart(5)}\n`);
    assert.equal((await run(["-s"], input())).stdout, `0 ${Math.ceil(size / 512)}\n`);
  });
}

test("sum reports operand failures and continues with readable files", async () => {
  const result = await run(["missing", ".", "a"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "16556     1 a\n");
  assert.match(result.stderr, /sum:.*missing/);
  assert.match(result.stderr, /sum:.*\./);
});

test("sum preserves binary bytes and checksum state across chunk boundaries", async () => {
  async function* input() {
    for (let i = 0; i < 1000; i++) yield Uint8Array.of(0, 255, 195, 169, 128, 10);
  }
  assert.deepEqual(await run([], input()), { exitCode: 0, stdout: "02967     6\n", stderr: "" });
  assert.deepEqual(await run(["-s"], input()), { exitCode: 0, stdout: "36115 12\n", stderr: "" });
});

test("sum rejects unsupported options with status one", async () => {
  for (const option of ["--check", "-z", "--sysv=yes"]) {
    const result = await run([option]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /sum:/);
  }
});

for (const env of [{ LC_ALL: "C" }, { LC_ALL: "C", POSIXLY_CORRECT: "" }]) {
  for (const [args, kind] of [
    [["--help", "--bad"], "help"],
    [["--version", "--bad"], "version"],
    [["--version", "--help"], "version"],
    [["--hel", "--bad"], "help"],
    [["--ver", "--hel"], "version"],
    [["--bad", "--help"], "error"],
    [["-rz", "--version"], "error"],
    [["--help=yes", "--version"], "error"],
    [["--help", "--version"], "help"],
    [["--help"], "help"],
    [["--version"], "version"],
    [["-rs", "--sysv", "--help", "missing"], "help"],
  ] as const) test(`sum ${args.join(" ")} stops at the first information option (POSIX=${env.POSIXLY_CORRECT !== undefined})`, async () => {
    const fs = createMemoryFuseFileSystem();
    let accesses = 0;
    async function* input(): ByteSource { yield assert.fail("unexpected input read"); }
    try {
      const result = await run([...args], input(), {}, {
        env,
        fs: new Proxy(fs, { get() { accesses++; assert.fail("unexpected filesystem access"); } }),
      });
      assert.equal(accesses, 0);
      assert.equal(result.exitCode, kind === "error" ? 1 : 0);
      if (kind === "error") {
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /sum:.*option/);
      } else {
        assert.equal(result.stderr, "");
        assert.match(result.stdout, kind === "help" ? /^Usage: sum / : /^sum \(safe-bash\)\n$/);
      }
    } finally { await fs.destroy(); }
  });

  test(`sum honors -- before information operands (POSIX=${env.POSIXLY_CORRECT !== undefined})`, async () => {
    assert.deepEqual(await run(["--", "--help", "--version"], "", {}, { env }), {
      exitCode: 0, stdout: "00000     0 --help\n00000     0 --version\n", stderr: "",
    });
  });
}

test("sum permutes information options after operands unless POSIXLY_CORRECT is set", async () => {
  assert.deepEqual(await run(["missing", "--version", "--help", "--bad"]), {
    exitCode: 0, stdout: "sum (safe-bash)\n", stderr: "",
  });
  assert.deepEqual(await run(["a", "--help", "--version"], "", {}, { env: { POSIXLY_CORRECT: "" } }), {
    exitCode: 0, stdout: "16556     1 a\n00000     0 --help\n00000     0 --version\n", stderr: "",
  });
});

test("sum shares its input allowance across file and stdin operands", async () => {
  const result = await run(["a", "-", "a"], "abc", { limits: { maxInputBytes: 5 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "16556     1 a\n");
  assert.match(result.stderr, /EFBIG/);
  assert.equal((await run([], "", { limits: { maxInputBytes: 0 } })).exitCode, 0);
});

test("sum reports cumulative input to the host budget and stops on rejection", async () => {
  const seen: number[] = [];
  const result = await run(["a", "a", "a"], "", {}, {
    inputBudget: { maxBytes: 5, check(total) { seen.push(total); if (total > 5) throw new Error("host limit"); } },
  });
  assert.deepEqual(seen, [3, 6]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "16556     1 a\n");
});

test("sum preserves cancellation and closes its input iterator", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel sum");
  let closed = false;
  async function* input() {
    try { yield new Uint8Array(1); controller.abort(reason); yield new Uint8Array(1); }
    finally { closed = true; }
  }
  await assert.rejects(run([], input(), {}, { signal: controller.signal }), error => error === reason);
  assert.ok(closed);
});

test("sum validates input limits and registers its portable plugin", async () => {
  for (const maxInputBytes of [-1, NaN, 0.5]) assert.throws(() => createSumCommand({ limits: { maxInputBytes } }), RangeError);
  const commands = new CommandRegistry();
  const host = { commands, use() {}, registerFileSystem() {} };
  await sumCommands().setup(host);
  assert.ok(commands.has("sum"));
  assert.throws(() => sumCommands().setup(host), /already registered/);
  await sumCommands({ replace: true }).setup(host);
});
