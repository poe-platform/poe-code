import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "../shell/helpers.js";
import { soxCommands } from "../../src/commands/sox/index.js";

test("published SoX reports its compatibility version without audio operands", async () => {
  const { fs, shell } = setup({ cwd: "/" });
  shell.use(soxCommands());
  try {
    const result = await shell.exec("sox --version missing.wav output.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "sox: SoX 14.4.2-compatible subset (Safe Bash)\n");
    assert.equal(result.stderr, "");

    const pipe = await shell.exec('sox --version | pass; say "${PIPESTATUS[@]}"');
    assert.equal(pipe.exitCode, 0, pipe.stderr);
    assert.equal(pipe.stdout, result.stdout + "0 0\n");
    assert.equal(pipe.stderr, "");

    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.startsWith("Usage: sox "));
    assert.equal(help.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
