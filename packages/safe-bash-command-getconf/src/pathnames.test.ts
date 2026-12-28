import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

function invocation(args: readonly string[], fs: FuseFileSystem, signal = new AbortController().signal) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "getconf", args: createCommandArguments(args).args, cwd: "/work", env: {}, fs, signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  return { output, context };
}

// Recorded GNU libc 2.39 results: options end at the variable operand.
for (const [variable, value] of [["NAME_MAX", "255\n"], ["FILESIZEBITS", "64\n"]] as const) {
  for (const pathname of ["-a", "--help", "--version", "-vPOSIX_V7_LP64_OFF64", "-v", "-x", "--", "-", "plain", "é😀"]) {
    for (const exists of [true, false]) {
      test(`getconf ${variable} treats ${JSON.stringify(pathname)} as an ${exists ? "existing" : "absent"} pathname`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/work");
          if (exists) await writeFuseFile(fs, `/work/${pathname}`, new Uint8Array());
          for (const args of [[variable, pathname], ["--", variable, pathname], [variable, `./${pathname}`]]) {
            const { context, output } = invocation(args, fs);
            const result = await createGetconfCommand().execute(context);
            assert.deepEqual({ ...result, ...output }, {
              exitCode: exists ? 0 : 3,
              stdout: exists ? value : "",
              stderr: exists ? "" : `getconf: pathconf: ${args.at(-1)}: No such file or directory\n`,
            }, JSON.stringify(args));
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}

test("getconf preserves leading specifications and owned option-shaped pathnames", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/--help", new Uint8Array());
    for (const prefix of [["-v", "POSIX_V7_LP64_OFF64"], ["-vPOSIX_V7_LP64_OFF64"]]) {
      const argumentValues = createCommandArguments([...prefix, "NAME_MAX", "--help"]);
      const { context, output } = invocation(argumentValues.args, fs);
      const result = await createGetconfCommand({ variables: { NAME_MAX: 123 } }).execute({ ...context, argumentValues });
      assert.deepEqual({ ...result, ...output }, { exitCode: 0, stdout: "123\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("getconf counts trailing options as operands when validating arity", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const extra of ["--help", "--version", "--", "-a", "-vPOSIX_V7_LP64_OFF64"]) {
      const { context, output } = invocation(["NAME_MAX", "/", extra], fs);
      assert.deepEqual(await createGetconfCommand().execute(context), { exitCode: 1 });
      assert.equal(output.stdout, "");
      assert.match(output.stderr, /^Usage: getconf /);
    }
  } finally { await fs.destroy(); }
});

for (const mode of ["NAME_MAX", "LINK_MAX", "-a"]) {
  test(`getconf ${mode} preserves filesystem pathname traversal`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await mkdirFusePath(fs, "/target/child", { recursive: true });
    await writeFuseFile(fs, "/target/only", new Uint8Array());
    await writeFuseFile(fs, "/work/file", new Uint8Array());
    await symlinkFusePath(fs, "/target/child", "/work/link");
    await symlinkFusePath(fs, "/missing", "/work/dangling");
    await symlinkFusePath(fs, "loop", "/work/loop");
    // POSIX pathname traversal, with getconf's documented virtual profile values.
    const cases = [
      ["", "No such file or directory"],
      ["/missing/..", "No such file or directory"],
      ["missing/../file", "No such file or directory"],
      ["dangling/..", "No such file or directory"],
      ["file/", "Not a directory"],
      ["file/.", "Not a directory"],
      ["file/..", "Not a directory"],
      ["loop", "Too many levels of symbolic links"],
      ["link/../only", ""],
      ["/work/link/../only", ""],
      ["file", ""],
      [".", ""],
      ["/target/child/..", ""],
      ["/../../", ""],
    ];
    try {
      for (const [path, error] of cases) {
        const { context, output } = invocation([mode, path!], fs);
        const result = await createGetconfCommand().execute(context);
        assert.equal(result.exitCode, error ? 3 : 0, `${mode} ${JSON.stringify(path)}`);
        assert.equal(output.stderr, error ? `getconf: pathconf: ${path}: ${error}\n` : "");
        if (error) assert.equal(output.stdout, "");
        else if (mode === "-a") assert.ok(output.stdout.includes("NAME_MAX                           255\n"));
        else assert.equal(output.stdout, mode === "NAME_MAX" ? "255\n" : "65000\n");
      }
    } finally { await fs.destroy(); }
  });

  test(`getconf ${mode} reports filesystem errors without replacing their cause`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [code, message] of [
        ["EACCES", "Permission denied"], ["EIO", "Input/output error"],
        ["ENAMETOOLONG", "File name too long"],
      ] as const) {
        const failing = { ...fs, async getattr(): Promise<never> { throw new FsError(code); } };
        const { context, output } = invocation([mode, "/"], failing);
        assert.deepEqual(await createGetconfCommand().execute(context), { exitCode: 3 });
        assert.deepEqual(output, { stdout: "", stderr: `getconf: pathconf: /: ${message}\n` });
      }
    } finally { await fs.destroy(); }
  });

  test(`getconf ${mode} preserves cancellation and unexpected failures during stat`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const abort of [true, false]) {
        const controller = new AbortController();
        const reason = new Error("provider stopped");
        const failing = { ...fs, async getattr(): Promise<never> {
          if (abort) controller.abort(reason);
          throw reason;
        } };
        const { context, output } = invocation([mode, "/"], failing, controller.signal);
        await assert.rejects(async () => createGetconfCommand().execute(context), error => error === reason);
        assert.deepEqual(output, { stdout: "", stderr: "" });
      }
    } finally { await fs.destroy(); }
  });
}

test("getconf retains filesystem path budgets before removing dot components", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const { context, output } = invocation(["NAME_MAX", "/./././"], { ...fs, pathLimits: { maxPathComponents: 2 } });
    assert.deepEqual(await createGetconfCommand().execute(context), { exitCode: 3 });
    assert.deepEqual(output, { stdout: "", stderr: "getconf: pathconf: /./././: File name too long\n" });
  } finally { await fs.destroy(); }
});
