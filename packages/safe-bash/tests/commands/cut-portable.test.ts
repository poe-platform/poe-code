import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import { wasmVmFixture } from "../helpers/wasm-vm.js";

type BrowserShell = typeof import("../../src/index.js");
let browser: BrowserShell;

before(async () => {
  const wasm = wasmVmFixture();
  const filesystem = await build({
    entryPoints: ["@poe-code/safe-fs/core"],
    bundle: true, write: false, platform: "browser", conditions: [ "worker", "browser"],
    format: "cjs", target: "es2022", plugins: [wasm.plugin],
  });
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL("../../src/core.browser.ts", import.meta.url))],
    bundle: true, platform: "browser", conditions: [ "worker", "browser"],
    format: "cjs", write: false, plugins: [wasm.plugin],
    external: ["@poe-code/safe-fs", "@poe-code/safe-fs/*", "@poe-platform/safe-fs", "@poe-platform/safe-fs/*"],
  });
  const sandbox = createContext({
    wasmModules: wasm.wasmModules,
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream, atob, btoa,
    AbortController, AbortSignal, URL, URLSearchParams, setTimeout, clearTimeout, queueMicrotask, performance, crypto: globalThis.crypto, structuredClone,
  });
  assert.equal(runInContext("typeof Buffer", sandbox), "undefined");
  sandbox.canonical = runInContext(`(function(){ const module = { exports: {} }; ${filesystem.outputFiles![0]!.text}; return module.exports; })()`, sandbox);
  browser = runInContext(`(function(module, require){ ${compiled.outputFiles![0]!.text}; return module.exports; })({ exports: {} }, name => { if (!name.startsWith("@poe-code/safe-fs") && !name.startsWith("@poe-platform/safe-fs")) throw new Error(name); return canonical; })`, sandbox) as BrowserShell;
  assert.equal(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof require", sandbox), "undefined:undefined:undefined");
  assert.equal(browser.FsError, sandbox.canonical.FsError);
  assert.equal(browser.createMemoryFuseFileSystem, sandbox.canonical.createMemoryFuseFileSystem);
});

const cases = [
  { name: "overlapping reordered byte ranges", args: "-b 5-,2-3,1-2,2 --output-delimiter='|'", input: "abcdef\n", output: "abc|ef\n" },
  { name: "adjacent byte ranges retain their output delimiters", args: "-b 1,2,3-4 --output-delimiter='|'", input: "abcdef\n", output: "a|b|cd\n" },
  { name: "Unicode character ranges", args: "-c 2-3", input: "a😀éz\n", output: "😀é\n" },
  { name: "Unicode decoder chunk boundary", args: "-c 4096-4097", input: "a".repeat(4095) + "😀éz\n", output: "😀é\n" },
  { name: "multibyte field separator chunk boundary", args: "-d 😀 -f 2,3", input: "a".repeat(4095) + "😀é😀z\n", output: "é😀z\n" },
  { name: "complement with NUL records", args: "-z -b 2-3 --complement", input: "abcd\0efgh", output: "ad\0eh\0" },
  { name: "explicit comma delimiter", args: "-d , -f 2", input: "one,two,three\nfour,five,six\n", output: "two\nfive\n" },
  { name: "default tab delimiter", args: "-f 2", input: "one\ttwo\tthree\nfour\tfive\tsix\n", output: "two\nfive\n" },
  { name: "multiple comma fields", args: "-d , -f 1,3", input: "one,two,three,four\n", output: "one,three\n" },
  { name: "multiple tab fields", args: "-f 1,3", input: "one\ttwo\tthree\tfour\n", output: "one\tthree\n" },
  { name: "empty comma fields", args: "-d , -f 1-4", input: ",two,,\n,,,\n", output: ",two,,\n,,,\n" },
  { name: "empty tab fields", args: "-f 1-4", input: "\ttwo\t\t\n\t\t\t\n", output: "\ttwo\t\t\n\t\t\t\n" },
  { name: "empty selected fields and custom joiner", args: "-d , -f 1,3,4 --output-delimiter='|'", input: ",two,,\n", output: "||\n" },
  { name: "multibyte delimiter", args: "-d é -f 2,3", input: "oneétwoéthree\n", output: "twoéthree\n" },
  { name: "undelimited records", args: "-d , -f 2", input: "plain\n\none,two", output: "plain\n\ntwo\n" },
  { name: "only delimited records", args: "-s -d , -f 2", input: "plain\n\none,two\n", output: "two\n" },
];

for (const source of ["stdin", "file"] as const) {
  for (const specimen of cases) {
    test(`portable cut: ${specimen.name} from ${source}`, async () => {
      const fs = browser.createMemoryFuseFileSystem();
      const shell = new browser.Shell({ fs: fs }).use(browser.agentCommands());
      try {
        const bytes = new TextEncoder().encode(specimen.input);
        if (source === "file") await writeFuseFile(fs, "/input", bytes);
        const result = await shell.exec(`cut ${specimen.args}${source === "file" ? " /input" : ""}`, source === "stdin" ? { stdin: bytes } : {});
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, specimen.output);
      } finally { await shell.dispose(); }
    });
  }
}

test("portable cut: explicit delimiter in a browser shell pipeline", async () => {
  const errors: unknown[] = [];
  const shell = new browser.Shell({ fs: (browser.createMemoryFuseFileSystem()), onInternalError: error => { errors.push(error); } }).use(browser.agentCommands());
  try {
    const result = await shell.exec("printf 'one,two,three\\n' | cut -d , -f 2");
    assert.deepEqual(errors, []);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "two\n");
  } finally { await shell.dispose(); }
});
