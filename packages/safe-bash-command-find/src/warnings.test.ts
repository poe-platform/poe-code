import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { compileFindExpression } from "./expression.js";
import { createFindCommand } from "./index.js";

async function run(args: string[], options: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  try {
    await writeFuseFile(fs, "/a", new Uint8Array());
    const result = await createFindCommand().execute({
      command: "find", args: ["/a", ...args], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      ...options,
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.equal(live, 0, "expression memory is released");
    await fs.destroy();
  }
}

// GNU findutils 4.9.0, Warning Messages: controls are positional, always true,
// and do not suppress serious diagnostics such as malformed format directives.
for (const flag of ["-warn", "-nowarn"]) {
  test(`${flag} is true and retains explicit and implicit printing`, async () => {
    for (const action of [[], ["-print"]]) {
      assert.deepEqual(await run([flag, ...action]), { exitCode: 0, stdout: "/a\n", stderr: "" });
    }
    assert.deepEqual(await run(["!", flag]), { exitCode: 0, stdout: "", stderr: "" });
  });
}

for (const predicate of ["-name", "-iname"]) {
  test(`${predicate} slash warning observes left-to-right controls`, async () => {
    const result = await run(["-warn", predicate, "a/b", "-nowarn", predicate, "c/d", "-warn", predicate, "e/f", "-nowarn"]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.split("\n").filter(Boolean).length, 2);
    assert.match(result.stderr, /warning:.*basenames.*-path/);
    assert.equal((await run([predicate, "a/b", "-warn"])).stderr, "", "enabling is not retroactive");
    assert.equal((await run(["-warn", predicate, "/"])).stderr, "", "the root basename can be a slash");
  });
}

test("late global options warn at their position and keep traversal semantics", async () => {
  const result = await run(["-warn", "-name", "a", "-depth", "-nowarn", "-maxdepth", "0", "-warn", "-mindepth", "0", "-print"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/a\n");
  assert.equal(result.stderr.split("\n").filter(Boolean).length, 2);
  assert.match(result.stderr, /warning:.*-depth.*-name.*not positional/);
  assert.match(result.stderr, /warning:.*-mindepth.*-name.*not positional/);
  assert.doesNotMatch(result.stderr, /-maxdepth/);
  assert.equal((await run(["-warn", "-depth", "-name", "a", "-regextype", "emacs", "-nowarn"])).stderr, "");
});

for (const terminal of [false, true]) for (const posix of [undefined, "", "1"]) {
  test(`warning default uses stdin terminal=${terminal}, POSIXLY_CORRECT=${String(posix)}`, async () => {
    const options: Partial<CommandContext> = {
      env: posix === undefined ? {} : { POSIXLY_CORRECT: posix },
      shellPredicates: {
        variable: () => false, reference: () => false, option: () => false,
        terminal(fd) { assert.equal(fd, 0); return terminal; },
      },
    };
    const result = await run(["-name", "a/b", "-depth"], options);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr.split("\n").filter(Boolean).length, terminal && posix === undefined ? 2 : 0);
    assert.match((await run(["-warn", "-name", "a/b"], options)).stderr, /warning:/);
    assert.equal((await run(["-nowarn", "-name", "a/b"], options)).stderr, "");
  });
}

test("nowarn leaves format warnings and syntax failures intact", async () => {
  const result = await run(["-nowarn", "-printf", "%q\\q"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "%q\\q");
  assert.equal(result.stderr, "find: warning: unrecognized format directive `%q'\nfind: warning: unrecognized escape `\\q'\n");
  assert.notEqual((await run(["-nowarn", "-maxdepth", "bad"])).exitCode, 0);
});

for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`advisories await stderr before traversal and release memory on ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    t.mock.method(fs, "lookup", async () => { assert.fail("compilation must not traverse"); });
    const controller = new AbortController();
    const reason = new Error(outcome);
    let live = 0, writes = 0;
    const compilation = compileFindExpression({
      command: "find", args: ["/a", "-warn", "-name", "x/".repeat(10000), "-depth"],
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() { assert.fail("no actions while compiling"); } },
      stderr: { async write(bytes) {
        assert.ok(live > bytes.length);
        assert.ok(bytes.length <= 16384);
        writes++;
        await new Promise<void>(resolve => setImmediate(resolve));
        if (outcome === "failure") throw reason;
        if (outcome === "cancel") controller.abort(reason);
      } },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    }, async () => { assert.fail("no child execution"); }, createByteDirectoryReader());
    if (outcome === "success") {
      await using ignoredExpression = await compilation;
      assert.equal(writes, 2);
    } else {
      await assert.rejects(compilation, error => error === reason);
      assert.equal(writes, 1);
    }
    assert.equal(live, 0);
  });
}
