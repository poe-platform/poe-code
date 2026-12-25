import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommands } from "./index.js";
import { options } from "safe-bash-io-engine/internal";
import { grepFiles } from "./grep-files.js";

for (const [flags, exitCode, expectedOutput, diagnostic] of [
  [[], 2, "", true],
  [["--include=*.txt"], 2, "", true],
  [["--exclude=*"], 2, "", true],
  [["--include=*.txt", "-d", "read"], 2, "", true],
  [["--include=*.txt", "-s"], 2, "", false],
  [["--include=*.txt", "-d", "skip"], 1, "", false],
  [["--include=*.txt", "-r"], 0, "./a.txt:a\n", false],
] as const) {
  test(`grep ${flags.join(" ")} preserves directory handling with file filters`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new TextEncoder().encode("a\n"));
    await writeFuseFile(fs, "/a.txt", new TextEncoder().encode("a\n"));
    const values = createCommandArguments([...flags, "a", "."]);
    let stdout = "", stderr = "";
    const result = await createGrepCommands()[0]!.execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, exitCode);
    assert.equal(stdout, expectedOutput);
    if (diagnostic) assert.match(stderr, /^grep: .*directory.*'\.'/i);
    else assert.equal(stderr, "");
  });
}

// GNU grep: the first include/exclude rule sets the unmatched-file default;
// the last matching rule determines whether a matching file is searched.
for (const [filters, file, included] of [
  [["--exclude=*.log", "--include=*.txt"], "notes.md", true],
  [["--include=*.txt", "--exclude=*.log"], "notes.md", false],
  [["--exclude=*.log", "--include=*.txt"], "notes.txt", true],
  [["--exclude=*.log", "--include=*.txt"], "notes.log", false],
  [["--exclude=*", "--include=*.txt"], "notes.txt", true],
  [["--include=*.txt", "--exclude=*"], "notes.txt", false],
  [[], "notes.md", true],
] as const) {
  test(`grep file filters ${filters.join(" ")} ${file}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/${file}`, new TextEncoder().encode("needle\n"));
    const values = createCommandArguments([...filters, "needle", file]);
    let stdout = "", stderr = "";
    const result = await createGrepCommands()[0]!.execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: included ? 0 : 1, stdout: included ? "needle\n" : "", stderr: "",
    });
  });
}

// Explicit operands match component-aligned suffixes; traversal matches basenames.
for (const [filters, operand, expected] of [
  [["--exclude=dir/a.txt"], "/dir/a.txt", ""],
  [["--exclude=dir/a.txt"], "dir/a.txt", ""],
  [["--exclude=/dir/a.txt"], "/dir/a.txt", ""],
  [["--exclude=a.txt"], "/dir/a.txt", ""],
  [["--exclude=d?r/[a].txt"], "/dir/a.txt", ""],
  [["--exclude=ir/a.txt"], "/dir/a.txt", "alpha\n"],
  [["--include=dir/a.txt"], "/dir/a.txt", "alpha\n"],
  [["--exclude=dir/a.txt", "--include=a.txt"], "/dir/a.txt", "alpha\n"],
  [["--include=a.txt", "--exclude=dir/a.txt"], "/dir/a.txt", ""],
  [["--exclude=missing/path", "--include=other/path"], "/dir/a.txt", "alpha\n"],
  [["--include=missing/path", "--exclude=other/path"], "/dir/a.txt", ""],
  [["-r", "--exclude=dir/a.txt"], "/dir", "/dir/a.txt:alpha\n/dir/nested/d.txt:beta\n"],
  [["-r", "--exclude=a.txt"], "/dir", "/dir/nested/d.txt:beta\n"],
  [["-r", "--exclude-dir=dir/nested"], "/dir/nested", ""],
  [["-r", "--exclude-dir=nested"], "/dir/nested", ""],
  [["-r", "--exclude-dir=dir/nested"], "/dir", "/dir/a.txt:alpha\n/dir/nested/d.txt:beta\n"],
  [["-r", "--exclude-dir=nested"], "/dir", "/dir/a.txt:alpha\n"],
] as const) {
  test(`grep operand filters ${filters.join(" ")} ${operand}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/dir/nested", { recursive: true });
    await writeFuseFile(fs, "/dir/a.txt", new TextEncoder().encode("alpha\n"));
    await writeFuseFile(fs, "/dir/nested/d.txt", new TextEncoder().encode("beta\n"));
    const open = t.mock.method(fs, "open");
    const read = t.mock.method(fs, "read");
    const opendir = t.mock.method(fs, "opendir");
    const readdir = t.mock.method(fs, "readdir");
    const values = createCommandArguments([...filters, "a", operand]);
    let stdout = "", stderr = "";
    const result = await createGrepCommands()[0]!.execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: expected ? 0 : 1, stdout: expected, stderr: "",
    });
    if (!expected) {
      assert.equal(open.mock.callCount(), 0, "excluded subjects are never opened");
      assert.equal(read.mock.callCount(), 0, "excluded subjects are never read");
      assert.equal(opendir.mock.callCount(), 0, "excluded operands are never opened as directories");
      assert.equal(readdir.mock.callCount(), 0, "excluded operands are never enumerated");
    }
  });
}

test("grep preserves cancellation while filtering explicit paths", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const reason = new Error("stop filtering paths");
  const directory = "dir/".repeat(64);
  await mkdirFusePath(fs, `/${directory}`, { recursive: true });
  await writeFuseFile(fs, `/${directory}a.txt`, new TextEncoder().encode("a\n"));
  const throwIfAborted = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  t.mock.method(controller.signal, "throwIfAborted", () => {
    if (++checks === 32) controller.abort(reason);
    throwIfAborted();
  });
  const files = grepFiles({
    command: "grep", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  }, options([`${directory}a.txt`], ""),
  [{ key: "include", pattern: "missing/file" }], () => assert.fail("unexpected diagnostic"));
  await assert.rejects(files.next(), error => error === reason);
});
