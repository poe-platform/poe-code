import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { copyOptions } from "./copy-options.js";
import { createCpCommand } from "./index.js";

// GNU cp: the last -i/-n wins; optional long arguments require '='.
for (const [args, interactive] of [
  [["-i", "--no-clob"], false],
  [["-n", "--inter"], true],
  [["--inter", "--no-clob"], false],
  [["--no-clob", "--inter"], true],
  [["-i", "--no-clobber"], false],
  [["-n", "--interactive"], true],
  [["-in"], false],
  [["-ni"], true],
] as const) {
  test(`cp ${args.join(" ")} applies overwrite precedence after resolving options`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    const context: CommandContext = {
      command: "cp", args: [...args, "s", "d"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource("y\n"),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    };
    try {
      await writeFuseFile(fs, "/s", Uint8Array.of(1));
      await writeFuseFile(fs, "/d", Uint8Array.of(2));
      const parsed = copyOptions(context);
      assert.equal(parsed.flags.has("i"), interactive);
      assert.equal(parsed.flags.has("n"), !interactive);
      assert.deepEqual(await createCpCommand().execute(context), { exitCode: 0 });
      assert.equal(stdout, "");
      assert.equal(stderr, interactive ? "cp: overwrite 'd'? " : "");
      assert.deepEqual(await readFuseFile(fs, "/d"), Uint8Array.of(interactive ? 1 : 2));
      assert.deepEqual(await readFuseFile(fs, "/s"), Uint8Array.of(1));
    } finally { await fs.destroy(); }
  });
}

for (const [args, env, backup] of [
  [["--back"], {}, "/d~"],
  [["--b"], {}, "/d~"],
  [["--backup"], {}, "/d~"],
  [["--back=numbered"], {}, "/d.~1~"],
  [["--back"], { VERSION_CONTROL: "numbered" }, "/d.~1~"],
  [["--backup", "--suffix", "--back"], {}, "/d--back"],
  [["--backup", "--suf", "--back"], {}, "/d--back"],
] as const) {
  test(`cp ${args.join(" ")} keeps operands and optional backup values`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    const context: CommandContext = {
      command: "cp", args: [...args, "s", "d"], fs, cwd: "/", env,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    };
    try {
      await writeFuseFile(fs, "/s", Uint8Array.of(1));
      await writeFuseFile(fs, "/d", Uint8Array.of(2));
      assert.deepEqual(copyOptions(context).operands, ["s", "d"]);
      assert.deepEqual(await createCpCommand().execute(context), { exitCode: 0 });
      assert.equal(stdout, "");
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/d"), Uint8Array.of(1));
      assert.deepEqual(await readFuseFile(fs, backup), Uint8Array.of(2));
      assert.deepEqual(await readFuseFile(fs, "/s"), Uint8Array.of(1));
    } finally { await fs.destroy(); }
  });
}

test("cp leaves option-like operands after -- untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const parsed = copyOptions({ command: "cp", args: ["--", "--back", "--inter"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} } });
    assert.deepEqual(parsed.operands, ["--back", "--inter"]);
    assert.equal(parsed.backup, undefined);
    assert.equal(parsed.flags.has("i"), false);
  } finally { await fs.destroy(); }
});
