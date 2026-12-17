import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

// GNU touch's documented failure status is 1, including operand/option errors.
for (const [args, diagnostic] of [
  [[], "missing operand"],
  [["-c"], "missing operand"],
  [["/new", "--unknown"], "unrecognized option '--unknown'"],
  [["/new", "-Z"], "invalid option -- 'Z'"],
  [["/new", "-r"], "option requires an argument -- 'r'"],
  [["/new", "--time"], "option '--time' requires an argument"],
  [["/new", "--time=invalid"], "invalid argument 'invalid' for '--time'"],
] as const) test(`touch rejects ${JSON.stringify(args)} with failure status 1 and no effects`, async () => {
  const fs = createMemoryFuseFileSystem();
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  try {
    const result = await createTouchCommand().execute({
      command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, `touch: ${diagnostic}\n`);
    await assert.rejects(fs.lookup(fs.root, new TextEncoder().encode("new")), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

for (const args of [["-f", "--help"], ["--time", "atime", "--help"], ["--time=mtime", "--version"]]) {
  test(`touch ${args.join(" ")} displays information without creating files`, async () => {
    const fs = createMemoryFuseFileSystem();
    const values = createCommandArguments([...args, "/new"]);
    let stdout = "", stderr = "";
    try {
      const result = await createTouchCommand().execute({
        command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      if (args.includes("--help")) {
        assert.ok(stdout.startsWith("Usage: touch "));
        assert.ok(stdout.includes("  -f\n"));
        assert.ok(stdout.includes("  --time=WORD\n"));
      } else assert.equal(stdout, "touch (safe-bash virtual implementation)\n");
      await assert.rejects(fs.lookup(fs.root, new TextEncoder().encode("new")), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
}
