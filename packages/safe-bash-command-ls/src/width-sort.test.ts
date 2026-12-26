import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function list(names: readonly string[], args: string[], configuration: LsCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of names) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args: [...args, "/d"], fs, cwd: "/", env: { LC_ALL: "C" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.7 cmp_width: shortest printed name first, then name.
for (const [args, stdout] of [
  [["--sort=width"], "z\naa\nlong\n"],
  [["--sort", "width"], "z\naa\nlong\n"],
  [["--sort=width", "-r"], "long\naa\nz\n"],
  [["--sort=width", "-C", "-w80"], "z  aa  long\n"],
  [["-C", "-w80", "--sort=width", "-r"], "long  aa  z\n"],
  [["--sort=width", "-C", "-w8"], "z\naa\nlong\n"],
  [["--sort=width", "-C", "-w9"], "z   long\naa\n"],
  [["-S", "--sort=width"], "z\naa\nlong\n"],
  [["--sort=width", "--sort=name"], "aa\nlong\nz\n"],
] as const) test(`ls width sorting preserves options: ${args.join(" ")}`, async () => {
  assert.deepEqual(await list(["long", "z", "aa"], [...args]), { exitCode: 0, stdout, stderr: "" });
});

test("ls width ties use names and reverse together", async () => {
  assert.deepEqual(await list(["bb", "aa", "c"], ["--sort=width"]), { exitCode: 0, stdout: "c\naa\nbb\n", stderr: "" });
  assert.deepEqual(await list(["bb", "aa", "c"], ["--sort=width", "-r"]), { exitCode: 0, stdout: "bb\naa\nc\n", stderr: "" });
});

test("ls width sorting measures the selected quoting style", async () => {
  assert.deepEqual(await list(["a\n", "zzz"], ["--sort=width", "-Q"]), { exitCode: 0, stdout: '"a\\n"\n"zzz"\n', stderr: "" });
  assert.deepEqual(await list([" ", "aa"], ["--sort=width", "--quoting-style=shell"]), { exitCode: 0, stdout: "aa\n' '\n", stderr: "" });
});

test("ls UTF-8 width counts wide and combining characters using portable cells", async () => {
  assert.deepEqual(await list(["界", "e\u0301", "zz", "aaa"], ["--sort=width"], {}, { env: { LC_ALL: "C.UTF-8" } }), {
    exitCode: 0, stdout: "e\u0301\nzz\n界\naaa\n", stderr: "",
  });
});

test("ls C width counts non-ASCII bytes and quoted escapes", async () => {
  assert.deepEqual(await list(["é", "aaa"], ["--sort=width"]), { exitCode: 0, stdout: "é\naaa\n", stderr: "" });
  assert.deepEqual(await list(["é", "aaa"], ["--sort=width", "-b"]), { exitCode: 0, stdout: "aaa\n\\303\\251\n", stderr: "" });
});

test("ls width sorting retains directory and aggregate output limits", async () => {
  const directory = await list(["long", "z", "aa"], ["--sort=width"], { limits: { maxDirectoryEntries: 2 } });
  assert.equal(directory.exitCode, 2, directory.stderr);
  assert.equal(directory.stdout, "");
  assert.ok(directory.stderr.includes("EFBIG"), directory.stderr);
  const output = await list(["long", "z", "aa"], ["--sort=width"], { limits: { maxOutputBytes: 5 } });
  assert.equal(output.exitCode, 2);
  assert.equal(output.stdout, "z\naa\n");
  assert.ok(output.stderr.includes("output limit"), output.stderr);
});

for (const during of ["measurement", "sorting"] as const) test(`ls width ${during} checks work budgets and preserves cancellation`, async () => {
  const controller = new AbortController();
  const reason = new Error(`stop ${during}`);
  let checks = 0;
  await assert.rejects(list(["long", "z", "aa"], ["--sort=width"], {}, {
    signal: controller.signal,
    checkBudget() { if (++checks === (during === "measurement" ? 1 : 4)) { controller.abort(reason); throw reason; } },
  }), error => error === reason);
  assert.equal(checks, during === "measurement" ? 1 : 4);
});
