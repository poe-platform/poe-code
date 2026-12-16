import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 df.c long_options and getopt_long contract, with VFS mounts.
const mounts = [
  { source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 },
  { source: "memory", fstype: "tmpfs", target: "/tmp", totalBytes: 4096, usedBytes: 1024, totalInodes: 8, usedInodes: 1 },
];
const command = createDfCommand({ mounts });

async function run(args: string[]) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "df", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

const aliases: [string[], string[]][] = [
  [["--out=source"], ["--output=source"]],
  [["--o"], ["--output"]],
  [["--a"], ["--all"]],
  [["--b=2K"], ["--block-size=2K"]],
  [["--b", "2K"], ["--block-size", "2K"]],
  [["--i"], ["--inodes"]],
  [["--hu"], ["--human-readable"]],
  [["--si"], ["-H"]],
  [["--l"], ["--local"]],
  [["--po"], ["--portability"]],
  [["--pr"], ["--print-type"]],
  [["--sy"], ["--sync"]],
  [["--n"], ["--no-sync"]],
  [["--to"], ["--total"]],
  [["--ty=vfs"], ["--type=vfs"]],
  [["--ty", "vfs"], ["--type", "vfs"]],
  [["--e=tmpfs"], ["--exclude-type=tmpfs"]],
  [["--e", "tmpfs"], ["--exclude-type", "tmpfs"]],
  [["--he"], ["--help"]],
  [["--v"], ["--version"]],
  [["-v"], []],
  [["-vh"], ["-h"]],
  [["-F", "vfs"], ["-t", "vfs"]],
  [["-vFtmpfs"], ["-ttmpfs"]],
];
for (const [args, full] of aliases) {
  test(`df accepts ${args.join(" ")}`, async () => {
    const before = structuredClone(mounts);
    const expected = await run(full);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run(args), expected);
    assert.equal(evalSyncDf(args, "/", {}, () => { throw new Error("configured mounts must not inspect files"); }, command.execute), expected.stdout);
    assert.deepEqual(mounts, before);
  });
}

test("df abbreviated output selects the requested column", async () => {
  assert.deepEqual(await run(["--out=source"]), { exitCode: 0, stdout: "Filesystem\ndisk\nmemory\n", stderr: "" });
  assert.deepEqual(await run(["-Fvfs", "--out=source"]), { exitCode: 0, stdout: "Filesystem\ndisk\n", stderr: "" });
});

for (const [args, diagnostic] of [
  [["--h"], "option '--h' is ambiguous; possibilities: '--human-readable' '--help'"],
  [["--p"], "option '--p' is ambiguous; possibilities: '--portability' '--print-type'"],
  [["--s"], "option '--s' is ambiguous; possibilities: '--si' '--sync'"],
  [["--t=vfs"], "option '--t=vfs' is ambiguous; possibilities: '--total' '--type'"],
  [["--out=source,bogus"], "option --output: field 'bogus' unknown"],
  [["--o=source,source"], "option --output: field 'source' used more than once"],
  [["--o", "--i"], "options -i and --output are mutually exclusive"],
  [["--pr", "--o"], "options -T and --output are mutually exclusive"],
] satisfies [string[], string][]) {
  test(`df rejects ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args), { exitCode: 1, stdout: "", stderr: `df: ${diagnostic}\nTry 'df --help' for more information.\n` });
    assert.equal(evalSyncDf(args, "/", {}, () => undefined, command.execute), undefined);
  });
}

for (const args of [["--unknown"], ["--hu=yes"], ["--i=yes"], ["--b"], ["--ty"], ["-F"], ["-Fvfs", "-xvfs"]]) {
  test(`df refuses invalid options ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.equal(evalSyncDf(args, "/", {}, () => undefined, command.execute), undefined);
  });
}

test("df does not consume the next operand as an optional output argument or expand options after --", async () => {
  assert.deepEqual(await run(["--o", "/tmp"]), await run(["--output", "/tmp"]));
  assert.deepEqual(await run(["--out=source", "--", "--v"]), {
    exitCode: 1, stdout: "", stderr: "df: --v: No such file or directory\n",
  });
});
