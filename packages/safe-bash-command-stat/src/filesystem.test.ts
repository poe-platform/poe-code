import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createStatCommand, createStatCommands, statCommands, type StatCommandsOptions } from "./index.js";

// GNU stat(1) filesystem directives, with fixed provider data rather than host capacity.
const filesystem = { bavail: 700n, blocks: 1000n, ffree: 80n, files: 100n,
  bfree: 800n, fsid: 0x1234abcdefn, namelen: 255n, bsize: 4096n, frsize: 1024n,
  type: 0xef53n, typeName: "ext2/ext3" };

async function run(args: string[], options: StatCommandsOptions = {}, fs: FuseFileSystem = createMemoryFuseFileSystem(), command = createStatCommand(options)) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "stat", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("GNU filesystem directives report provider statistics without rounding bigint counts", async () => {
  assert.deepEqual(await run(["-f", "-c", "%a|%b|%c|%d|%f|%i|%l|%n|%s|%S|%t|%T|%%", "/"], {
    statfs: () => ({ ...filesystem, blocks: 9007199254740993n }),
  }), { exitCode: 0, stdout: "700|9007199254740993|100|80|800|1234abcdef|255|/|4096|1024|ef53|ext2/ext3|%\n", stderr: "" });
});

test("GNU filesystem unsigned decimals ignore sign flags and preserve padding", async t => {
  // Recorded GNU coreutils 9.4 formatting: c/l/s/S use unsigned decimal,
  // a/b/d/f use signed decimal, and i/t use unsigned hexadecimal.
  const cases = [
    { value: 0n, plain: "0", padded: "00000000" },
    { value: 7n, plain: "7", padded: "00000007" },
    { value: 9007199254740993n, plain: "9007199254740993", padded: "9007199254740993" },
  ];
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const { value, plain, padded } of cases) {
    for (const [flags, expected] of [["+", plain], [" ", plain], ["+08", padded], [" 08", padded]]) {
      for (const mode of ["-c", "--printf"]) {
        await t.test(`${mode} %${flags} with ${value}`, async () => {
          const format = ["c", "l", "s", "S"].map(code => `[%${flags}${code}]`).join("|")
            + "|%+a|% b|%+08d|% 08f|%+i|% t|%#08t";
          assert.deepEqual(await run(["--file-system", mode, format, "/"], {
            statfs: () => ({ files: value, namelen: value, bsize: value, frsize: value,
              bavail: 7n, blocks: 7n, ffree: 7n, bfree: 7n, fsid: 42n, type: 42n }),
          }, fs), { exitCode: 0, stderr: "", stdout:
            `[${expected}]|[${expected}]|[${expected}]|[${expected}]|+7| 7|+0000007| 0000007|2a|2a|0x00002a`
              + (mode === "-c" ? "\n" : "") });
        });
      }
    }
  }
});

test("GNU filesystem default and terse output include every documented field", async () => {
  const options = { statfs: () => filesystem };
  assert.deepEqual(await run(["--file-system", "/"], options), { exitCode: 0, stderr: "", stdout:
    '  File: "/"\n    ID: 1234abcdef Namelen: 255     Type: ext2/ext3\nBlock size: 4096       Fundamental block size: 1024\nBlocks: Total: 1000       Free: 800        Available: 700\nInodes: Total: 100        Free: 80\n' });
  assert.deepEqual(await run(["-ft", "/"], options), { exitCode: 0, stderr: "", stdout: "/ 1234abcdef 255 ef53 4096 1024 1000 800 700 100 80\n" });
  assert.deepEqual(await run(["-ft", "--printf=%#t|%020i|%+08a|%#a|%.3T\\n", "/"], options), {
    exitCode: 0, stdout: "0xef53|00000000001234abcdef|+0000700|700|ext\n", stderr: "",
  });
});

test("filesystem statistics are opt-in and unavailable values stay unknown", async () => {
  assert.deepEqual(await run(["-ft", "/"]), { exitCode: 0, stderr: "", stdout: "/ ? ? ? ? ? ? ? ? ? ?\n" });
  assert.deepEqual(await run(["-f", "-c", "%T|%n|%a|%#t", "/"]), {
    exitCode: 0, stdout: "memory|/|?|?\n", stderr: "",
  });
  assert.deepEqual(await run(["-f", "-c", "%a|%b|%T", "/"], { statfs: () => ({ bavail: 0n, blocks: 0n }) }), {
    exitCode: 0, stdout: "0|0|memory\n", stderr: "",
  });
  assert.deepEqual(await run(["-f", "--printf=[%+08c]|[% 08l]|[%+s]|[% S]", "/"]), {
    exitCode: 0, stdout: "[       ?]|[       ?]|[?]|[?]", stderr: "",
  });
});

test("filesystem statistics follow symlinks, validate operands and leave files unchanged", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
    await symlinkFusePath(fs, "/file", "/link");
    const before = await statFusePath(fs, "/file");
    const paths: string[] = [];
    const options: StatCommandsOptions = { async statfs(path, context) {
      assert.equal(context.fs, fs);
      context.signal.throwIfAborted();
      paths.push(path);
      return filesystem;
    } };
    assert.deepEqual(await run(["-f", "-c", "%n %b", "/link"], options, fs), { exitCode: 0, stdout: "/link 1000\n", stderr: "" });
    assert.deepEqual(paths, ["/file"]);
    const missing = await run(["-f", "-c", "%b", "/missing", "/file"], options, fs);
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "1000\n");
    assert.match(missing.stderr, /ENOENT/);
    assert.deepEqual(paths, ["/file", "/file"]);
    assert.deepEqual(await run(["-c", "%s %n", "/file"], options, fs), { exitCode: 0, stdout: "5 /file\n", stderr: "" });
    assert.deepEqual(await run(["--printf=[%+s]|[% s]|[%+08s]", "/file"], options, fs), {
      exitCode: 0, stdout: "[5]|[5]|[00000005]", stderr: "",
    });
    assert.deepEqual(paths, ["/file", "/file"]);
    assert.deepEqual(await statFusePath(fs, "/file"), before);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "hello");
  } finally { await fs.destroy(); }
});

test("filesystem failures and limits do not emit partial records", async () => {
  for (const options of [
    { statfs() { throw new FsError("EACCES"); } },
    { statfs: () => filesystem, limits: { maxOutputBytes: 10 } },
  ]) {
    const result = await run(["-f", "/"], options);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.length > 0);
  }
});

test("filesystem counters reject invalid numbers and retain exact numeric zero", async () => {
  for (const blocks of [NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await run(["-f", "--printf=prefix%b", "/"], { statfs: () => ({ blocks }) });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /EIO/);
  }
  assert.deepEqual(await run(["-f", "-c", "%b|%t", "/"], { statfs: () => ({ blocks: 0, type: 0 }) }), {
    exitCode: 0, stdout: "0|0\n", stderr: "",
  });
});

test("command collection and plugin forward filesystem statistics", async () => {
  const options = { statfs: () => filesystem };
  const commands = createStatCommands(options);
  const fs = createMemoryFuseFileSystem();
  try {
    const plugin = statCommands(options);
    plugin.setup({ commands: { register(command) { commands.push(command); } } } as Parameters<typeof plugin.setup>[0]);
    for (const command of commands) assert.deepEqual(await run(["-f", "-c", "%b", "/"], {}, fs, command), {
      exitCode: 0, stdout: "1000\n", stderr: "",
    });
  } finally { await fs.destroy(); }
});

test("BSD formats retain aggregate output and width limits, even with quiet enabled", async () => {
  for (const args of [["-f", "%100z"], ["-f", "%.100Fm"], ["-f", "%Sm", "-t", "%100Y"], ["-f", "01234567890123456789"]]) {
    const result = await run(["-q", ...args, "/"], { limits: { maxOutputBytes: 16 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /limit exceeded/);
  }
});
