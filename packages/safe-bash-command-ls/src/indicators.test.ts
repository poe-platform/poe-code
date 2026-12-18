import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function list(args: string[], configuration: LsCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  await writeFuseFile(fs, "/d/a", new Uint8Array());
  await setattrFusePath(fs, "/d/a", { mode: 0o755 });
  await symlinkFusePath(fs, "a", "/d/link");
  await symlinkFusePath(fs, "d", "/dir-link");
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.7: accepted unique long abbreviations select the same option.
for (const option of ["--classify", "--classi", "--cl", "-F"]) {
  test(`ls ${option} classifies entries and preserves operand directory links`, async () => {
    assert.deepEqual(await list([option, "/d"]), { exitCode: 0, stdout: "a*\nlink@\nsub/\n", stderr: "" });
    assert.deepEqual(await list([option, "/dir-link"]), { exitCode: 0, stdout: "/dir-link@\n", stderr: "" });
    assert.deepEqual(await list([option, "-H", "/dir-link"]), { exitCode: 0, stdout: "a*\nlink@\nsub/\n", stderr: "" });
  });
}

test("ls indicator options use their argument order with classify abbreviations", async () => {
  for (const [args, stdout] of [
    [["--classi", "-p"], "a\nlink\nsub/\n"],
    [["-p", "--classi"], "a*\nlink@\nsub/\n"],
    [["--classi", "--indicator-style=none"], "a\nlink\nsub\n"],
    [["--indicator-style", "none", "--classi"], "a*\nlink@\nsub/\n"],
    [["--classi", "--file-type"], "a\nlink@\nsub/\n"],
    [["--file-type", "--classi"], "a*\nlink@\nsub/\n"],
    [["-Fp"], "a\nlink\nsub/\n"],
    [["-pF"], "a*\nlink@\nsub/\n"],
  ] as const) {
    assert.deepEqual(await list([...args, "/d"]), { exitCode: 0, stdout, stderr: "" }, args.join(" "));
  }
  assert.deepEqual(await list(["--classi", "-p", "/dir-link"]), { exitCode: 0, stdout: "a\nlink\nsub/\n", stderr: "" });
});

test("ls rejects invalid and ambiguous options before listing", async () => {
  for (const [option, diagnostic] of [["--classifyx", "unrecognized option"], ["--d", "ambiguous"]] as const) {
    const result = await list([option, "/d"]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
  assert.deepEqual(await list(["--", "--classi"]), { exitCode: 2, stdout: "", stderr: "ls: ENOENT: no such file or directory, lookup '/--classi'\n" });
});

test("ls classify abbreviations retain directory and output limits", async () => {
  for (const limits of [{ maxDirectoryEntries: 1 }, { maxOutputBytes: 1 }]) {
    const result = await list(["--classi", "/d"], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  }
});

test("ls indicator-style retains missing and option-like argument diagnostics", async () => {
  for (const [args, diagnostic, exitCode] of [
    [["--indicator-style"], "requires an argument", 2],
    [["--indicator-style", "-l", "/d"], "invalid argument '-l'", 1],
    [["--indicator-style="], "ambiguous argument ''", 1],
  ] as const) {
    const result = await list([...args]);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});
