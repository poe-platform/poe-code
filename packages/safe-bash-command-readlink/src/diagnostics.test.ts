import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createReadlinkCommand } from "./index.js";

// GNU coreutils readlink.c reports quotef(original operand), not the resolved
// component where lookup failed. Recorded C-locale messages (GNU 9.4/9.10).
for (const [args, stderr] of [
  [["-v", "./missing"], "readlink: ./missing: No such file or directory\n"],
  [["-v", "./file"], "readlink: ./file: Invalid argument\n"],
  [["-ve", "./file/child"], "readlink: ./file/child: Not a directory\n"],
  [["-ve", "./loop"], "readlink: ./loop: Too many levels of symbolic links\n"],
  [["-ve", "./broken"], "readlink: ./broken: No such file or directory\n"],
  [["-v", "missing name"], "readlink: 'missing name': No such file or directory\n"],
  [[], "readlink: missing operand\nTry 'readlink --help' for more information.\n"],
  [["-q"], "readlink: missing operand\nTry 'readlink --help' for more information.\n"],
  [["-Q"], "readlink: invalid option -- 'Q'\nTry 'readlink --help' for more information.\n"],
  [["--unknown"], "readlink: unrecognized option '--unknown'\nTry 'readlink --help' for more information.\n"],
] as const) {
  test(`readlink diagnostics for ${JSON.stringify(args)}`, async () => {
    assert.deepEqual(await run(args), { exitCode: 1, stdout: "", stderr });
  });
}

test("readlink preserves successful output and continues after diagnosed failures", async () => {
  assert.deepEqual(await run(["-v", "./missing", "link"]), {
    exitCode: 1, stdout: "file\n", stderr: "readlink: ./missing: No such file or directory\n",
  });
  assert.deepEqual(await run(["-v", "link"]), { exitCode: 0, stdout: "file\n", stderr: "" });
  assert.deepEqual(await run(["-q", "missing", "link"]), { exitCode: 1, stdout: "file\n", stderr: "" });
});

test("readlink honors the virtual UTF-8 locale's filename encoding", async () => {
  assert.deepEqual(await run(["-v", "é"], { LC_ALL: "en_US.UTF-8" }), {
    exitCode: 1, stdout: "", stderr: "readlink: é: No such file or directory\n",
  });
});

test("readlink entry point exposes complete shared help", async () => {
  const result = await run(["--help"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  for (const text of ["-q, --quiet", "-s, --silent", "-v, --verbose", "report error messages"]) {
    assert.ok(result.stdout.includes(text), text);
  }
});

async function run(args: readonly string[], env: Record<string, string> = { LC_ALL: "C" }) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new Uint8Array());
    await symlinkFusePath(fs, "file", "/link");
    await symlinkFusePath(fs, "missing/target", "/broken");
    await symlinkFusePath(fs, "loop", "/loop");
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createReadlinkCommand().execute({
      command: "readlink", args: values.args, argumentValues: values, cwd: "/", env,
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}
