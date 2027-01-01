import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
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

// Recorded GNU coreutils 9.10 results: distinct raw names must select distinct
// files, including when a literal replacement-character neighbor exists.
const operandFixtures = [
  ["642f78ff", "raw-ff", "3609642f78ff00"],
  ["642f78fe", "raw-fe!", "3709642f78fe00"],
  ["642f78efbfbd", "replacement", "313109642f78efbfbd00"],
  ["642f6173636969", "ascii", "3509642f617363696900"],
  ["642fc3a9", "utf8", "3409642fc3a900"],
] as const;

// GNU coreutils 9.10 NUL records. Compare multisets: provider enumeration order
// differs, while every filename byte, selected entry and total must agree.
const exclusionFixtures = [
  ["78ff", "NwlkL3j+ADExCWQveO+/vQA1CWQvYXNjaWkANAlkL8OpADI3CWQA"],
  ["78fe", "NglkL3j/ADExCWQveO+/vQA1CWQvYXNjaWkANAlkL8OpADI2CWQA"],
  ["78efbfbd", "NglkL3j/ADcJZC94/gA1CWQvYXNjaWkANAlkL8OpADIyCWQA"],
  ["6173636969", "NglkL3j/ADcJZC94/gAxMQlkL3jvv70ANAlkL8OpADI4CWQA"],
  ["c3a9", "NglkL3j/ADcJZC94/gAxMQlkL3jvv70ANQlkL2FzY2lpADI5CWQA"],
] as const;

for (const locale of ["C", "C.UTF-8"]) {
  test(`du preserves recorded exclusion bytes in ${locale}`, async t => {
    const fs = byteNameFileSystem();
    try {
      await mkdirFusePath(fs, "/d");
      for (const [hex, content] of operandFixtures) {
        const path = new BytePath(Buffer.concat([Buffer.from("/"), Buffer.from(hex, "hex")]));
        await writeFuseFile(fs, path, Buffer.from(content));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(content));
      }
      assert.equal((await statFusePath(fs, "/d")).size, 0n);
      for (const [hex, expected] of exclusionFixtures) {
        for (const source of ["attached", "separate", "file", "stdin", "unterminated", "file-whitespace", "stdin-whitespace", "file-nul", "stdin-nul"]) {
          await t.test(`${source}/${hex}`, async () => {
            const pattern = Buffer.from(hex, "hex");
            const input = Buffer.concat([pattern, Buffer.from(source.endsWith("-nul") ? "\0ignored\n" : source.endsWith("-whitespace") ? " \t\r\n" : source === "unterminated" ? "" : "\n")]);
            await writeFuseFile(fs, "/exclude", input);
            const flags = source === "attached"
              ? [shellValueFromBytes(Buffer.concat([Buffer.from("--exclude="), pattern]))]
              : source === "separate" ? ["--exclude", shellValueFromBytes(pattern)]
                : ["-X", source.startsWith("file") ? "exclude" : "-"];
            const values = createCommandArguments(["-0", "-ab", ...flags, "d"]);
            const stdout: Uint8Array[] = [];
            const stdin = { async *[Symbol.asyncIterator]() {
              assert.ok(source.startsWith("stdin") || source === "unterminated", "only -X - may read stdin");
              for (const byte of input) yield Uint8Array.of(byte);
            } };
            const result = await run(values.args, {}, { fs, stdin, argumentValues: values, env: { LC_ALL: locale },
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            assert.deepEqual(Buffer.concat(stdout).toString("latin1").split("\0").sort(),
              Buffer.from(expected, "base64").toString("latin1").split("\0").sort());
          });
        }
      }
    } finally { await fs.destroy(); }
  });

  test(`du preserves recorded files0 byte names in ${locale}`, async t => {
    const fs = byteNameFileSystem();
    try {
      await mkdirFusePath(fs, "/d");
      for (const [hex, content] of operandFixtures) {
        const path = new BytePath(Buffer.concat([Buffer.from("/"), Buffer.from(hex, "hex")]));
        await writeFuseFile(fs, path, Buffer.from(content));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(content));
      }
      // GNU coreutils 9.10 records, including ASCII, U+FFFD and UTF-8 controls.
      const cases = [
        ...operandFixtures.map(([hex, , expected]) => [hex + "00", expected]),
        ["642f617363696900642f78ff00642fc3a900", "3509642f6173636969003609642f78ff003409642fc3a900"],
        ["642f78ff", "3609642f78ff00"],
      ];
      for (const source of ["-", "list"]) {
        for (const [input, expected] of cases) {
          await t.test(`${source}/${input}`, async () => {
            const bytes = Buffer.from(input!, "hex"), stdout: Uint8Array[] = [];
            await writeFuseFile(fs, "/list", bytes);
            const stdin = { async *[Symbol.asyncIterator]() {
              assert.equal(source, "-", "file input must not read stdin");
              for (const byte of bytes) yield Uint8Array.of(byte);
            } };
            const result = await run(["-0", "-b", `--files0-from=${source}`], {}, {
              fs, stdin, env: { LC_ALL: locale },
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            });
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected!, "hex"));
          });
        }
      }
    } finally { await fs.destroy(); }
  });

  test(`du preserves recorded byte operand identity in ${locale}`, async t => {
    const fs = byteNameFileSystem();
    try {
      await mkdirFusePath(fs, "/d");
      for (const [hex, content] of operandFixtures) {
        const path = new BytePath(Buffer.concat([Buffer.from("/"), Buffer.from(hex, "hex")]));
        await writeFuseFile(fs, path, Buffer.from(content));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(content));
      }
      for (const [hex, , expected] of operandFixtures) {
        await t.test(hex, async () => {
          const values = createCommandArguments(["-0", "-b", shellValueFromBytes(Buffer.from(hex, "hex"))]);
          const stdout: Uint8Array[] = [];
          const result = await run(values.args, {}, { fs, argumentValues: values, env: { LC_ALL: locale },
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected, "hex"));
        });
      }
      await t.test("mixed options, absolute and relative operands", async () => {
        const values = createCommandArguments([shellValueFromBytes(Buffer.from("78ff", "hex")), "-0", "-B", "1", "--apparent-size",
          "--", shellValueFromBytes(Buffer.from("2f642f78fe", "hex")), "x�"]);
        const stdout: Uint8Array[] = [];
        const result = await run(values.args, {}, { fs, argumentValues: values, cwd: "/d/", env: { LC_ALL: locale },
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.concat(stdout), Buffer.from("360978ff0037092f642f78fe0031310978efbfbd00", "hex"));
      });
      await t.test("exact raw path and argument byte limits", async () => {
        const values = createCommandArguments(["-b0", shellValueFromBytes(Buffer.from("642f78ff", "hex"))]);
        const stdout: Uint8Array[] = [];
        const result = await run(values.args, { limits: { maxArgumentBytes: 7, maxPathBytes: 5, maxOutputBytes: 7 } },
          { fs, argumentValues: values, stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.concat(stdout), Buffer.from("3609642f78ff00", "hex"));
      });
    } finally { await fs.destroy(); }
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
