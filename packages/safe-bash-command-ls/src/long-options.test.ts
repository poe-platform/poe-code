import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/sub", { recursive: true });
  for (const [name, size] of [["a", 1], ["bb", 2], ["backup~", 0]] as const) {
    await writeFuseFile(fs, `/dir/${name}`, new Uint8Array(size));
    await setattrFusePath(fs, `/dir/${name}`, { mode: 0o644, mtimeNs: BigInt(size) * 1_000_000_000n, atimeNs: BigInt(3 - size) * 1_000_000_000n });
  }
  return fs;
}

async function list(fs: FuseFileSystem, args: string[], configuration: LsCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/dir", env: { LC_ALL: "C", TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU ls long-option contract: unambiguous prefixes, attached/separate required
// arguments, attached-only optional arguments, and aliases for -n and -G.
for (const [abbreviated, exact] of [
  [["--wid=4", "-C"], ["--width=4", "-C"]],
  [["--wid", "4", "-C"], ["--width", "4", "-C"]],
  [["--form=commas"], ["--format=commas"]],
  [["--form", "long", "--time-st=+fixed"], ["--format", "long", "--time-style=+fixed"]],
  [["--time=access", "--sor=time"], ["--time=access", "--sort=time"]],
  [["--time", "access", "--sor", "time"], ["--time", "access", "--sort", "time"]],
  [["--col=never"], ["--color=never"]],
  [["--colou=auto"], ["--colour=auto"]],
  [["--col"], ["--color"]],
  [["--full-t"], ["--full-time"]],
  [["--group-d"], ["--group-directories-first"]],
  [["--ignore-b"], ["--ignore-backups"]],
  [["--hide", "bb"], ["--hide", "bb"]],
] as const) test(`ls accepts ${abbreviated.join(" ")}`, async () => {
  const fs = await fixture();
  const expected = await list(fs, [...exact, "a", "bb"]);
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.equal(expected.stderr, "");
  assert.deepEqual(await list(fs, [...abbreviated, "a", "bb"]), expected);
});

test("numeric and no-group aliases preserve long format and option order", async () => {
  const fs = await fixture();
  for (const option of ["-n", "--numeric-uid-gid", "--num"]) {
    assert.deepEqual(await list(fs, [option, "--time-style=+fixed", "a"]), {
      exitCode: 0, stdout: "-rw-r--r-- 1 0 0 1 fixed a\n", stderr: "",
    });
  }
  for (const option of ["-G", "--no-group", "--no-g"]) {
    assert.deepEqual(await list(fs, ["-l", option, "--time-style=+fixed", "a"]), {
      exitCode: 0, stdout: "-rw-r--r-- 1 0 1 fixed a\n", stderr: "",
    });
  }
  for (const option of ["-l", "--numeric-uid-gid"]) {
    assert.deepEqual(await list(fs, [option, "--form=commas", "a", "bb"]), { exitCode: 0, stdout: "a, bb\n", stderr: "" });
  }
  assert.deepEqual(await list(fs, ["--form=commas", "-n", "-1", "--no-g", "--time-st=+fixed", "a"]), {
    exitCode: 0, stdout: "-rw-r--r-- 1 0 1 fixed a\n", stderr: "",
  });
});

test("sort diagnostics describe all supported selections and reject missing values", async () => {
  const fs = await fixture();
  fs.lookup = async () => { assert.fail("invalid options must not access paths"); };
  const invalid = await list(fs, ["--sor=bogus"]);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("invalid argument 'bogus' for '--sort'"), invalid.stderr);
  for (const mode of ["name", "time", "size", "none", "extension", "version", "width"]) assert.ok(invalid.stderr.includes(`'${mode}'`), invalid.stderr);
  for (const option of ["--sort", "--sor", "--wid", "--form", "--time", "--time-st"]) {
    const missing = await list(fs, [option]);
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.stdout, "");
    assert.ok(missing.stderr.includes("requires an argument"), missing.stderr);
  }
});

test("distinct option prefixes remain ambiguous and exact names win", async () => {
  const fs = await fixture();
  for (const option of ["--tim", "--f", "--i", "--ign"]) {
    const result = await list(fs, [option]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("is ambiguous"), result.stderr);
  }
  assert.deepEqual(await list(fs, ["--time=access", "--sort=time", "a", "bb"]), { exitCode: 0, stdout: "a\nbb\n", stderr: "" });
});

test("long option values and double dash preserve literal operands", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/dir/--sort=size", new Uint8Array());
  assert.deepEqual(await list(fs, ["--", "--sort=size"]), { exitCode: 0, stdout: "--sort=size\n", stderr: "" });
  assert.deepEqual(await list(fs, ["--color", "a"]), { exitCode: 0, stdout: "a\n", stderr: "" });
  assert.deepEqual(await list(fs, ["--ignore", "--sort=size"]), { exitCode: 0, stdout: "a\nbackup~\nbb\nsub\n", stderr: "" });
});

test("abbreviated options retain output and directory admission limits", async () => {
  const fs = await fixture();
  for (const limits of [{ maxOutputBytes: 1 }, { maxDirectoryEntries: 1 }]) {
    const result = await list(fs, ["--form=single-column", "--sor=size"], { limits });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  }
});

test("sort abbreviations retain last-option precedence and reject ambiguous values", async () => {
  const fs = await fixture();
  for (const args of [["--sor=si"], ["-t", "--sor=si"], ["--sor=na", "-S"]]) {
    assert.deepEqual(await list(fs, [...args, "a", "bb"]), { exitCode: 0, stdout: "bb\na\n", stderr: "" });
  }
  assert.deepEqual(await list(fs, ["-S", "--sor=na", "a", "bb"]), { exitCode: 0, stdout: "a\nbb\n", stderr: "" });
  const ambiguous = await list(fs, ["--sor=n"]);
  assert.equal(ambiguous.exitCode, 1);
  assert.equal(ambiguous.stdout, "");
  assert.ok(ambiguous.stderr.includes("ambiguous argument 'n' for '--sort'"), ambiguous.stderr);
});

// Recorded GNU coreutils 9.4 statuses; invalid values also verified on 9.7/9.10.
// A separate "tree" token is consumed as an invalid value, not a path operand.
test("sort value failures differ from missing arguments and unknown options", async () => {
  const fs = await fixture();
  fs.lookup = async () => { assert.fail("option failures must not access paths"); };
  for (const [args, exitCode] of [
    [["--sort=invalid", "tree"], 1],
    [["--sort", "tree"], 1],
    [["--sort="], 1],
    [["--sort"], 2],
    [["--bad-option", "tree"], 2],
    [["--sort=invalid", "--bad-option"], 1],
    [["--bad-option", "--sort=invalid"], 2],
  ] as const) {
    const result = await list(fs, [...args]);
    assert.equal(result.exitCode, exitCode, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
});
