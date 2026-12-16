import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, toByteSource } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { defaultNodeCommand } from "./commands/node/default-runtime.js";
import { createNodeCommand } from "./commands/node/index.js";
import { createNodeCommand as createBrowserNodeCommand } from "./commands/node/browser.js";

test("the default Node runtime reads and mutates the supplied native filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input", new TextEncoder().encode("before"));
  let stdout = "", stderr = "";
  const result = await defaultNodeCommand.execute({
    command: "node", args: ["-e", 'const fs = require("fs"); fs.writeFileSync("output", fs.readFileSync("input", "utf8") + ":guest"); console.log(fs.readFileSync("output", "utf8"));'],
    fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "before:guest\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "before:guest");
  await fs.destroy();
});

test('public Node factories select NG and accept consumer libraries with ordinary imports', async () => {
  const libraries = [{ example: async () => ({ source: 'module.exports = { answer: 42 };', names: ['answer'] }) }];
  for (const factory of [createNodeCommand, createBrowserNodeCommand]) {
    const command = factory({ libraries });
    let stdout = '', stderr = '';
    const result = await command.execute({
      command: 'node', args: ['--input-type=module', '-e', `import { answer } from 'example';
        const buffer = new ArrayBuffer(8); buffer.transfer();
        console.log(answer, buffer.byteLength, typeof process.binding);`],
      fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, '42 0 undefined\n');
  }
});

test('default help identifies NG and no libraries are implicitly enabled', async () => {
  for (const [args, expected] of [
    [['--help'], 'QuickJS-NG'],
    [['-e', `try { require('pdf-lib'); } catch(e) { console.log(e.code); }`], 'MODULE_NOT_FOUND'],
  ] as const) {
    let stdout = '', stderr = '';
    const result = await defaultNodeCommand.execute({
      command: 'node', args, fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(stdout.includes(expected), stdout);
  }
});

for (const filename of ["mark_artifact_operation_started.mjs", "ordinary.mjs"]) {
  test(`the default Node adapter reports a missing ${filename}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createNodeCommand().execute({
        command: "node",
        args: [filename, "--operation-kind", "create", "--expected-output-count", "1", "--output-format", "pdf"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "");
      assert.ok(stderr.includes("ENOENT"), stderr);
    } finally {
      await fs.destroy();
    }
  });

  test(`the default Node adapter executes ${filename} with artifact arguments`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      await writeFuseFile(fs, "/" + filename, new TextEncoder().encode(`
        import { writeFileSync } from 'node:fs';
        writeFileSync('/result', process.argv.slice(2).join(' '));
        console.log('executed');
        console.error('diagnostic');
        process.exitCode = 7;
      `));
      const result = await defaultNodeCommand.execute({
        command: "node",
        args: [filename, "--operation-kind", "edit", "--expected-output-count", "100", "--output-format", "XLSX"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 7, stderr);
      assert.equal(stdout, "executed\n");
      assert.equal(stderr, "diagnostic\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")),
        "--operation-kind edit --expected-output-count 100 --output-format XLSX");
    } finally {
      await fs.destroy();
    }
  });
}
