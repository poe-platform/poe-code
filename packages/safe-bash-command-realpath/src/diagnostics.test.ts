import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

// GNU coreutils 9.7 realpath.c: usage failures emit the help hint; path
// failures quote the original operand. Relative-directory setup ignores -q.
for (const [args, stderr] of [
  [[], "realpath: missing operand\nTry 'realpath --help' for more information.\n"],
  [["-q"], "realpath: missing operand\nTry 'realpath --help' for more information.\n"],
  [["-Q"], "realpath: invalid option -- 'Q'\nTry 'realpath --help' for more information.\n"],
  [["--unknown"], "realpath: unrecognized option '--unknown'\nTry 'realpath --help' for more information.\n"],
  [["--relative-to"], "realpath: option '--relative-to' requires an argument\nTry 'realpath --help' for more information.\n"],
  [["-e", "./missing"], "realpath: ./missing: No such file or directory\n"],
  [["-e", "file/child"], "realpath: file/child: Not a directory\n"],
  [["-e", "./loop"], "realpath: ./loop: Too many levels of symbolic links\n"],
  [["-e", "broken"], "realpath: broken: No such file or directory\n"],
  [["-e", "missing name"], "realpath: 'missing name': No such file or directory\n"],
  [["-qe", "--relative-base=./missing", "file"], "realpath: ./missing: No such file or directory\n"],
  [["-qe", "--relative-to=./link", "file"], "realpath: ./link: Not a directory\n"],
  [["-qe", "--relative-base=missing-base", "--relative-to=missing-to", "file"], "realpath: missing-to: No such file or directory\n"],
] as const) {
  test(`realpath diagnostics for ${JSON.stringify(args)}`, async () => {
    assert.deepEqual(await run(args), { exitCode: 1, stdout: "", stderr });
  });
}

test("realpath continues after operand failures and quiet mode only suppresses operand diagnostics", async () => {
  assert.deepEqual(await run(["-e", "./missing", "link"]), {
    exitCode: 1, stdout: "/file\n", stderr: "realpath: ./missing: No such file or directory\n",
  });
  assert.deepEqual(await run(["-qe", "./missing", "link"]), { exitCode: 1, stdout: "/file\n", stderr: "" });
  assert.deepEqual(await run(["-ez", "--relative-to=/", "link"]), { exitCode: 0, stdout: "file\0", stderr: "" });
});

async function run(args: readonly string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("unchanged"));
    await symlinkFusePath(fs, "file", "/link");
    await symlinkFusePath(fs, "missing/target", "/broken");
    await symlinkFusePath(fs, "loop", "/loop");
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createRealpathCommand().execute({
      command: "realpath", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "unchanged");
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}
