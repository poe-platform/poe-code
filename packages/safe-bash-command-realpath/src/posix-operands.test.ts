import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createRealpathCommand } from "./index.js";

async function run(args: readonly ShellValue[], posix: string | undefined) {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    await mkdirFusePath(fs, "/work/tree");
    const values = createCommandArguments(args);
    const stdout: Buffer[] = [];
    let stderr = "";
    const result = await createRealpathCommand().execute({
      command: "realpath", args: values.args, argumentValues: values, cwd: "/work",
      env: { LC_ALL: "C", ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr };
  } finally { await fs.destroy(); }
}

// Recorded GNU coreutils 9.12 behavior; all filesystem fixtures are in memory.
for (const posix of ["", "1", undefined]) {
  test(`realpath operand ordering with POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
    for (const [args, ordered, permuted] of [
      [[".", "-z"], "/work\n/work/-z\n", "/work\0"],
      [[".", "--"], "/work\n/work/--\n", "/work\n"],
      [["-z", ".", "-m"], "/work\0/work/-m\0", "/work\0"],
      [["--relative-to", "/work", ".", "-z"], ".\n-z\n", ".\0"],
      [["--", "-z", "--help"], "/work/-z\n/work/--help\n", "/work/-z\n/work/--help\n"],
      [["-m", "tree/absent/child"], "/work/tree/absent/child\n", "/work/tree/absent/child\n"],
    ] as const) {
      assert.deepEqual(await run(args, posix), {
        exitCode: 0, stdout: Buffer.from(posix === undefined ? permuted : ordered), stderr: "",
      }, args.join(" "));
    }
    assert.deepEqual(await run([".", "-m", "tree/absent/child"], posix), posix === undefined
      ? { exitCode: 0, stdout: Buffer.from("/work\n/work/tree/absent/child\n"), stderr: "" }
      : { exitCode: 1, stdout: Buffer.from("/work\n/work/-m\n"), stderr: "realpath: tree/absent/child: No such file or directory\n" });
  });

  test(`realpath information ordering with POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
    for (const option of ["--help", "--hel", "--version", "--vers"]) {
      const information = await run([option], posix);
      assert.equal(information.exitCode, 0);
      assert.equal(information.stderr, "");
      assert.ok(information.stdout.includes(option.startsWith("--h") ? "Usage: realpath" : "realpath ("));
      assert.deepEqual(await run(["-z", "--relative-to", "/work", option, "."], posix), information);
      assert.deepEqual(await run([".", option], posix), posix === undefined ? information
        : { exitCode: 0, stdout: Buffer.from(`/work\n/work/${option}\n`), stderr: "" });
    }
  });
}

for (const posix of ["", "1"]) {
  test(`realpath preserves raw operands after the POSIX boundary (${JSON.stringify(posix)})`, async () => {
    assert.deepEqual(await run(["-ms", ".", shellValueFromBytes(Uint8Array.of(45, 255))], posix), {
      exitCode: 0, stdout: Buffer.concat([Buffer.from("/work\n/work/-"), Buffer.from([255, 10])]), stderr: "",
    });
  });
}
