import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run, wrapped } from "./test-helpers.js";

// The memory provider only accepts UTF-8; encode its storage keys while exposing
// the byte-name contract of providers such as the real filesystem.
function byteNameFileSystem() {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  return wrapped(memory, {
    lookup(parent, name, options) { return memory.lookup(parent, key(name), options); },
    mkdir(parent, name, mode, options) { return memory.mkdir!(parent, key(name), mode, options); },
    create(parent, name, options) { return memory.create!(parent, key(name), options); },
    async readdir(...args) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  });
}

for (const [label, names] of [
  ["backslashes and UTF-8", [Buffer.from("a\\b"), Buffer.from("é"), Buffer.from("\ufeffname")]],
  ["distinct non-UTF-8 and replacement-character names", [Buffer.from([0xfe]), Buffer.from([0xff]), Buffer.from("�")]],
] as const) {
  test(`du traverses ${label} without losing the parent total`, async () => {
    const fs = byteNameFileSystem();
    await mkdirFusePath(fs, "/tree");
    const paths = names.map(name => new BytePath(Buffer.concat([Buffer.from("/tree/"), name])));
    for (const [index, path] of paths.entries()) await writeFuseFile(fs, path, new Uint8Array(index + 1));
    const stdout: Uint8Array[] = [];
    try {
      const result = await run(["-abc", "tree"], {}, { fs, stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const total = names.length * (names.length + 1) / 2;
      const expected = [...names].sort(Buffer.compare).map(name => Buffer.concat([
        Buffer.from(`${names.indexOf(name) + 1}\ttree/`), name, Buffer.from("\n"),
      ]));
      expected.push(Buffer.from(`${total}\ttree\n${total}\ttotal\n`));
      assert.deepEqual(Buffer.concat(stdout), Buffer.concat(expected));
      for (const [index, path] of paths.entries()) assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(index + 1));
    } finally { await fs.destroy(); }
  });
}

for (const batching of [false, true]) {
  test(`du descends into raw-byte directories with batch metadata ${batching}`, async () => {
    const backing = byteNameFileSystem();
    const directory = Buffer.from([47, 100, 47, 255]);
    const file = Buffer.concat([directory, Buffer.from("/a\\b")]);
    await mkdirFusePath(backing, new BytePath(directory), { recursive: true });
    await writeFuseFile(backing, new BytePath(file), new Uint8Array(3));
    const fs = batching ? wrapped(backing, { async statChildren(parent, names, options) {
      return Promise.all(names.map(async name => {
        const entry = await backing.lookup(parent, name, options);
        await backing.forget(entry.ino, 1);
        return entry.attr;
      }));
    } }) : backing;
    const stdout: Uint8Array[] = [];
    try {
      const result = await run(["-ab0", "/d"], {}, { fs, stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.concat(stdout), Buffer.concat([
        Buffer.from("3\t"), file, Buffer.from("\0"),
        Buffer.from("3\t"), directory, Buffer.from("\0"), Buffer.from("3\t/d\0"),
      ]));
    } finally { await backing.destroy(); }
  });
}

for (const [name, pattern, expected] of [
  [Buffer.from("é"), "?", "0\ttree\n"],
  [Buffer.from([0xff]), "�", "1\ttree\n"],
  [Buffer.from([0xff]), "?", "0\ttree\n"],
] as const) {
  test(`du exclusion ${pattern} preserves filename identity ${name.toString("hex")}`, async () => {
    const fs = byteNameFileSystem();
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/tree/"), name])), new Uint8Array(1));
    try {
      assert.deepEqual(await run(["-bs", `--exclude=${pattern}`, "tree"], {}, { fs, env: { LC_ALL: "C.UTF-8" } }), { exitCode: 0, stdout: expected, stderr: "" });
    } finally { await fs.destroy(); }
  });
}

test("du enforces raw path and exact output byte budgets", async () => {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d");
  await writeFuseFile(fs, new BytePath(Buffer.from([47, 100, 47, 255])), new Uint8Array(1));
  try {
    const stdout: Uint8Array[] = [];
    const success = await run(["-ab", "/d"], { limits: { maxPathBytes: 4, maxOutputBytes: 12 } },
      { fs, stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
    assert.equal(success.exitCode, 0, success.stderr);
    assert.equal(Buffer.concat(stdout).length, 12);
    const limited = await run(["-abc", "/d"], { limits: { maxPathBytes: 3 } }, { fs });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /path\/name limit exceeded/u);
    const output = await run(["-ab", "/d"], { limits: { maxOutputBytes: 11 } }, { fs });
    assert.equal(output.exitCode, 1);
    assert.ok(!output.stdout.includes("\t/d\n"));
  } finally { await fs.destroy(); }
});
