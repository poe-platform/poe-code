import assert from "node:assert/strict";
import test from "node:test";

test("registry import, base command registration and echo leave checksum WASM cold", async t => {
  const checksumModules = new Set<WebAssembly.Module>();
  let instances = 0;
  t.mock.method(WebAssembly, "Module", new Proxy(WebAssembly.Module, {
    construct(target, args) {
      const module = Reflect.construct(target, args) as WebAssembly.Module;
      if (WebAssembly.Module.exports(module).some(entry => entry.name === "checksum_create")) checksumModules.add(module);
      return module;
    },
  }));
  t.mock.method(WebAssembly, "Instance", new Proxy(WebAssembly.Instance, {
    construct(target, args) {
      if (checksumModules.has(args[0])) instances++;
      return Reflect.construct(target, args);
    },
  }));
  const {baseAgentCommands} = await import("../../src/registry-entry.js");
  assert.equal(checksumModules.size, 0, "registry import");
  const {Shell} = await import("../../src/shell/index.js");
  const {createMemoryFuseFileSystem} = await import("../../src/fs/memory/index.js");
  const shell = new Shell({fs: createMemoryFuseFileSystem()}).use(baseAgentCommands());
  t.after(() => shell.dispose());
  assert.equal(checksumModules.size, 0, "base command registration");
  const echo = await shell.exec("echo hello");
  assert.equal(echo.exitCode, 0);
  assert.equal(echo.stdout, "hello\n");
  assert.equal(echo.stderr, "");
  assert.equal(checksumModules.size, 0, "echo execution");
  assert.equal(instances, 0);
  const hash = await shell.exec("printf abc | sha256sum");
  assert.equal(hash.exitCode, 0);
  assert.equal(hash.stdout, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  -\n");
  assert.equal(hash.stderr, "");
  assert.equal(checksumModules.size, 1);
  assert.equal(instances, 1);
});
