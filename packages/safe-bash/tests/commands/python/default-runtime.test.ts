import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../../src/core.js";
import { pythonCommands } from "../../../src/commands/python/index.js";

test("default pythonCommands() runs supplied source and propagates script failures", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work", { recursive: true });
  const shell = new Shell({ fs: fs, cwd: "/work" })
    .use(pythonCommands());
  context.after(() => shell.dispose());

  const ver = await shell.exec("python3 --version");
  assert.equal(ver.exitCode, 0);
  assert.equal(ver.stdout, "Python 3.12.0\n");

  await writeFuseFile(fs, "/work/render_docx.py", new TextEncoder().encode(
    'import sys\nopen("result.txt", "w").write(sys.argv[1])\nprint("real source")\nraise RuntimeError("actual failure")\n'
  ));
  const result = await shell.exec("python3 render_docx.py 'two words'");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "real source\n");
  assert.ok(result.stderr.includes("RuntimeError: actual failure"), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/result.txt")), "two words");

  const missing = await shell.exec("python3 /skills/presentations/render_slides.py");
  assert.equal(missing.exitCode, 2, missing.stderr);
  assert.equal(missing.stdout, "");
  assert.ok(missing.stderr.includes("No such file or directory"), missing.stderr);
});
