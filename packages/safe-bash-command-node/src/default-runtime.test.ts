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
