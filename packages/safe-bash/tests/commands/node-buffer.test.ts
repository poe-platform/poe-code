import assert from "node:assert/strict";
import test from "node:test";
import { Budget, declareHostOperation, makeFsModule, run } from "@poe-code/safe-js";
import { safeJsCommands } from "../../src/commands/safejs/index.js";
import { nodeCommands } from "../../src/commands/node/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";

const runtime = { run, makeFsModule, declareHostOperation, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) };

function quote(source: string): string {
  return "'" + source.replaceAll("'", "'\\''") + "'";
}

test("node provides Buffer string and byte conversions through the real SafeJS runtime", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nodeCommands({ runtime }));
  try {
    for (const [source, expected] of [
      ['console.log(Buffer.from("abc").toString("hex"))', "616263\n"],
      ['console.log(Buffer.from("hé😀").toString("base64"))', "aMOp8J+YgA==\n"],
      ['console.log(Buffer.from("aMOp8J-YgA", "base64url").toString())', "hé😀\n"],
      ['console.log(Buffer.from([0, 255, 256, -1]).toString("hex"))', "00ff00ff\n"],
      ['console.log(Buffer.from("61zz62", "hex").toString())', "a\n"],
      ['console.log(Buffer.byteLength("hé😀"), Buffer.isEncoding("UTF-8"), Buffer.isEncoding("bad"))', "7 true false\n"],
      ['const b = Buffer.from("abc"); console.log(b instanceof Uint8Array, Buffer.isBuffer(b), Buffer.isBuffer(new Uint8Array(1))); b[0] = 100; console.log(b.toString());', "true true false\ndbc\n"],
      ['const b = Buffer.from("abc"); const view = b.slice(1); view[0] = 100; console.log(b.toString(), view.toString(), Buffer.isBuffer(view));', "adc dc true\n"],
      ['const a = new Uint8Array([97, 98]); const copy = Buffer.from(a); const view = Buffer.from(a.buffer, 1, 1); a[1] = 99; console.log(copy.toString(), view.toString());', "ab c\n"],
      ['console.log(Buffer.alloc(3, "ab").toString(), Buffer.concat([Buffer.from("a"), Buffer.from("b")], 3).toString("hex"))', "aba 616200\n"],
      ['console.log(Buffer.concat([], 3).length, Buffer.concat([Buffer.alloc(0), Buffer.from("a")]).toString())', "0 a\n"],
      ['const b = Buffer.from("abcabc"); console.log(b.indexOf(Buffer.from("bc")), b.lastIndexOf("bc"), b.includes(new Uint8Array([99, 97])));', "1 4 true\n"],
      ['console.log(Buffer.alloc(3, "").toString("hex"), Buffer.from("abc").toString("utf8", -1, 2), Buffer.from("abc").equals(Buffer.from("abc")))', "000000 ab true\n"],
      ['const b = Buffer.from("abc"); console.log(b.copy(b, 1, 0, 2), b.toString(), Buffer.allocUnsafe(2).toString("hex"));', "2 aab 0000\n"],
    ]) {
      const result = await shell.exec("node -e " + quote(source!));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected, source);
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});

test("node bounds Buffer allocations and rejects invalid inputs without native capabilities", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nodeCommands({ runtime, limits: { arrayLength: 64, stringLength: 2048 } }));
  try {
    for (const source of ['Buffer.alloc(65)', 'Buffer.from("a".repeat(65))', 'Buffer.alloc(64).toString("hex").repeat(17)']) {
      assert.equal((await shell.exec("node -e " + quote(source))).exitCode, 124, source);
    }
    for (const source of ['Buffer.from(3)', 'Buffer.from("a", "bad")', 'Buffer.alloc(-1)', 'Buffer.alloc("3")', 'Buffer.concat([Buffer.from("a")], 1.5)', 'Buffer.from("abc").constructor.constructor("return process")().binding("fs")']) {
      assert.equal((await shell.exec("node -e " + quote(source))).exitCode, 1, source);
    }
    assert.equal((await shell.exec("node -p 'Buffer.from(\"abc\").toString()'")).stdout, "abc\n");
  } finally { await shell.dispose(); }
});

test("guest Buffer decodes Unicode hex and base64 with and without host Buffer", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  const source = 'console.log(Buffer.from("İf", "hex").toString("hex"), Buffer.from("fŁ", "hex").toString("hex"), Buffer.from("YŁ==", "base64").toString("hex"), Buffer.from("Y😀Q==", "base64").length)';
  for (const absent of [false, true]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nodeCommands({ runtime }));
    try {
      if (absent) Reflect.deleteProperty(globalThis, "Buffer");
      const result = await shell.exec("node -e " + quote(source));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "0f fa 60 0\n");
      assert.equal(result.stderr, "");
      if (absent) assert.equal(typeof globalThis.Buffer, "undefined");
    } finally {
      Object.defineProperty(globalThis, "Buffer", descriptor);
      await shell.dispose();
    }
  }
});

test("SafeJS preserves Unicode files and guest Buffer conversions without a host Buffer", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(safeJsCommands({ runtime }));
  try {
    Reflect.deleteProperty(globalThis, "Buffer");
    const source = 'const fs = require("node:fs"); const text = fs.readFileSync("/input", "utf8"); fs.writeFileSync("/bytes", text, "utf8"); process.stdout.write(Buffer.from(fs.readFileSync("/bytes", "utf8")).toString("hex"));';
    const input = new TextEncoder().encode("é😀");
    await writeFuseFile(fs, "/input", input);
    const result = await shell.exec("node -e " + quote(source));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "c3a9f09f9880");
    assert.deepEqual(await readFuseFile(fs, "/bytes"), input);
    assert.equal(typeof globalThis.Buffer, "undefined");
  } finally {
    Object.defineProperty(globalThis, "Buffer", descriptor);
    await shell.dispose();
  }
});
