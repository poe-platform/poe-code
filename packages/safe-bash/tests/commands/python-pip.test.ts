import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { pythonCommands } from "../../src/commands/python/index.js";
import { pythonExecutorCommands } from "../../src/commands/python/executor.js";

// The configured package bridge supports install/uninstall, not a full pip CLI.
// Exercise the published dependency through the consuming shell registration.
test("configured pip rejects unsupported operations before provisioning or interpreter startup", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(pythonExecutorCommands({
    createExecutor() { assert.fail("unsupported pip operation started an interpreter"); },
    environment: {
      async prepare() { assert.fail("unsupported pip operation prepared packages"); },
      async dispatch() { assert.fail("unsupported pip operation accessed package storage"); },
      finish() { assert.fail("unsupported pip operation opened a package session"); },
      async dispose() {},
    },
  }));
  try {
    for (const operation of ["list", "freeze", "check"]) {
      const result = await shell.exec(`python -m pip ${operation}`);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `python: unsupported pip command ${operation}\n`);
    }
    for (const option of ["--require-hashes", "--target=/packages", "--user"]) {
      const result = await shell.exec(`python -m pip install ${option} fixture==1`);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `python: unsupported pip option ${option}\n`);
    }
    const help = await shell.exec("python3 -m pip --help");
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: python -m pip install [OPTIONS] PACKAGE ...\n"));
    assert.ok(help.stdout.includes("python -m pip uninstall [-y/--yes] PACKAGE ...\n"));
  } finally { await shell.dispose(); }
});

test("configured pip installs through the supplied package environment", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  const events: string[] = [];
  shell.use(pythonExecutorCommands({
    environment: {
      async prepare(context) {
        events.push("prepare");
        assert.deepEqual(context.requirements, ["fixture==1"]);
        assert.equal(context.noIndex, true);
        assert.equal(context.noDeps, true);
        return { session: "fixture", requirements: ["fixture==1"], offline: true };
      },
      async dispatch() { assert.fail("unexpected package dispatch"); },
      finish() { events.push("finish"); },
      async dispose() {},
    },
    createExecutor: () => ({
      async run(start) {
        events.push("run");
        assert.equal(start.installOnly, true);
        assert.equal(start.packages?.session, "fixture");
        start.onReady();
        return 0;
      },
      terminate() { events.push("terminate"); },
    }),
  }));
  try {
    const result = await shell.exec("python3 -m pip install --no-index --no-deps fixture==1");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(events, ["prepare", "run", "terminate", "finish"]);
  } finally { await shell.dispose(); }
});

test("default Python has standard-library modules but no bundled pip", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(pythonCommands());
  try {
    const missing = await shell.exec("python3 -m pip list");
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "");
    assert.ok(missing.stderr.endsWith(": No module named pip\n"), missing.stderr);
    const json = await shell.exec("python3 -m json.tool", { stdin: '{"answer":42}' });
    assert.equal(json.exitCode, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, '{\n    "answer": 42\n}\n');
  } finally { await shell.dispose(); }
});
