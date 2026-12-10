import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell, agentCommands } from "@poe-platform/safe-bash";
import {RustWasmBash} from "./index.js";

const commands = "cat du base32 base64 basename chmod cksum comm cp cut dirname env expand fold head join ln ls md5sum mkdir mktemp mv nl od paste readlink realpath rm rmdir seq sha1sum sha224sum sha256sum sha384sum sha512sum sort split stat tac tail tee touch tr unexpand uniq wc".split(" ");
for (const runtime of ["TypeScript", "Rust"]) {
  for (const command of commands) test(`${runtime} ${command} information does not access files or stdin`, {skip: !WebAssembly.Suspending}, async () => {
    const calls = [];
    const memory = createMemoryFuseFileSystem();
    const fs = new Proxy(memory, {get(target, key) {
      if (key === "capabilities") return {readOnly: true};
      const member = Reflect.get(target, key);
      if (typeof member === "function") return (...args) => {
        // The shell retains its initial working directory before dispatch.
        if ((key === "getattr" || key === "access" || key === "getpath") && args[0] === target.root) return member.apply(target, args);
        calls.push(String(key)); throw Error(`unexpected filesystem operation: ${String(key)}`);
      };
      return member;
    }});
    const shell = runtime === "TypeScript" ? new Shell({fs}).use(agentCommands()) : new RustWasmBash({cwd: "/", forceNative: true});
    try {
      for (const prefix of ["", "command ", "command -p -- ", "builtin command ", "command command ", "X=y command "]) for (const flag of ["--help", "--version"]) {
        const stdin = (async function* () {assert.fail("information read stdin"); yield new Uint8Array();})();
        const result = await shell.exec(`${prefix}${command} ${flag} -- /missing`, {fs, stdin});
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.match(result.stdout, flag === "--help" ? /^Usage: / : /safe-bash/);
        assert.deepEqual(calls, []);
      }
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  });
  test(`${runtime} information preserves option parsing and ordinary filesystem failures`, {skip: !WebAssembly.Suspending}, async () => {
    const memory = createMemoryFuseFileSystem(), calls = [];
    await writeFuseFile(memory, "/--help", new TextEncoder().encode("literal\n"));
    const fs = new Proxy(memory, {get(target, key) {
      if (key === "capabilities") return {readOnly: true};
      const member = Reflect.get(target, key);
      if (typeof member === "function") return (...args) => {
        if ((key === "getattr" || key === "access" || key === "getpath") && args[0] === target.root) return member.apply(target, args);
        calls.push(String(key)); throw Error("unavailable filesystem");
      };
      return member;
    }});
    const shell = runtime === "TypeScript" ? new Shell({fs}).use(agentCommands()) : new RustWasmBash({cwd: "/", forceNative: true});
    try {
      for (const prefix of ["", "command ", "builtin command "]) for (const source of ["head -n 2 --help /missing", "head --lines=2 --version /missing", "split -l 2 --help /missing", "du -a --version /missing", "head --help"]) {
        const stdin = (async function* () {assert.fail("information read stdin"); yield new Uint8Array();})();
        const result = await shell.exec(`${prefix}${source}`, {fs, stdin});
        assert.equal(result.exitCode, 0, `${source}: ${result.stderr}`);
        assert.deepEqual(calls, [], source);
      }
      for (const prefix of ["", "command "]) for (const source of ["head -n --help", "head --unknown --help", "cat --help=yes"]) {
        const result = await shell.exec(`${prefix}${source}`, {fs});
        assert.notEqual(result.exitCode, 0, source);
        assert.equal(result.stdout, "");
      }
      calls.length = 0;
      for (const prefix of ["", "command "]) for (const source of ["head -- --help", "cat /missing", "mkdir /new"]) {
        try { assert.notEqual((await shell.exec(`${prefix}${source}`, {fs})).exitCode, 0, source); }
        catch (error) { assert.match(String(error), /unavailable filesystem/); }
      }
      assert.ok(calls.length > 0, "ordinary operations must still access the filesystem");
      assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/--help")), "literal\n");
      assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)), ["--help"]);
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  });
}
