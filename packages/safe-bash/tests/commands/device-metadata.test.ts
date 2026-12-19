import { mkdirFusePath, symlinkFusePath, type FuseInode, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { predicateCommands } from "../../src/commands/predicates.js";
import { findCommands } from "../../src/commands/find.js";
import { createStatCommand } from "../../src/commands/metadata/stat.js";

const characterMetadata = {
  type: "character", size: 987654n, mode: 0o020666,
  atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n, dev: 999n,
} satisfies Partial<FuseStat>;

async function fixture(metadata: Partial<FuseStat> = { ...characterMetadata, rdevMajor: 12n, rdevMinor: 34n }): Promise<Shell> {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/character", new Uint8Array());
  await writeFuseFile(memory, "/regular", new TextEncoder().encode("data"), { mode: 0o644 });
  await mkdirFusePath(memory, "/directory");
  await symlinkFusePath(memory, "/character", "/link");
  await symlinkFusePath(memory, "/absent", "/dangling");
  const core = memory;
  const devices = new Set<FuseInode>();
  const fs = new Proxy(core, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof core.lookup>) => {
      const entry = await target.lookup(...args);
      if (new TextDecoder().decode(args[1]) !== "character") return entry;
      devices.add(entry.ino);
      return { ...entry, attr: { ...entry.attr, ...metadata } };
    };
    if (key === "getattr") return async (...args: Parameters<typeof core.getattr>) => {
      const attr = await target.getattr(...args);
      return devices.has(args[0]) ? { ...attr, ...metadata } : attr;
    };
    if (key === "readdir") return async (...args: Parameters<typeof core.readdir>) => {
      const page = await target.readdir(...args);
      return { ...page, entries: page.entries.map(entry => new TextDecoder().decode(entry.name) === "character"
        ? { ...entry, type: "character" } : entry) };
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs });
  for (const command of [
    ...filesystemCommands(), ...predicateCommands(), createStatCommand(),
    ...findCommands(async () => { throw new Error("Unexpected find execution"); }),
  ]) shell.register(command);
  return shell;
}

for (const expression of ["test -c", "[ -c", "[[ -c"]) {
  test(`${expression} observes native character metadata and follows symlinks`, async context => {
    const shell = await fixture();
    context.after(() => shell.dispose());
    const suffix = expression === "[ -c" ? " ]" : expression === "[[ -c" ? " ]]" : "";
    for (const [path, expected] of [["/character", 0], ["/link", 0], ["/regular", 1], ["/directory", 1], ["/absent", 1], ["/dangling", 1]] as const) {
      const result = await shell.exec(`${expression} ${path}${suffix}`);
      assert.equal(result.exitCode, expected, `${path}: ${result.stderr}`);
      assert.equal(result.stderr, "");
    }
    for (const predicate of ["-f", "-d"]) {
      const result = await shell.exec(`${expression.replace("-c", predicate)} /character${suffix}`);
      assert.equal(result.exitCode, 1, result.stderr);
    }
  });
}

test("stat describes character devices without fabricating regular-file metadata", async context => {
  const shell = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec("stat -c '%F|%A|%f|%s|%d' /character; stat -c %F /link; stat -L -c %F /link");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "character special file|crw-rw-rw-|21b6|987654|999\nsymbolic link\ncharacter special file\n");
});

for (const [label, numbers, expected] of [
  ["known", { rdevMajor: 12n, rdevMinor: 34n }, "12, 34"],
  ["zero", { rdevMajor: 0n, rdevMinor: 0n }, "0, 0"],
  ["absent", {}, "?, ?"],
  ["partial", { rdevMajor: 12n }, "12, ?"],
  ["minor only", { rdevMinor: 34n }, "?, 34"],
  ["maximum", { rdevMajor: 9007199254740993n, rdevMinor: 9007199254740993n }, "9007199254740993, 9007199254740993"],
] as const) {
  test(`ls long format uses ${label} device numbers instead of size or filesystem identity`, async context => {
    const shell = await fixture({ ...characterMetadata, ...numbers });
    context.after(() => shell.dispose());
    const result = await shell.exec("ls -l /character; ls -lL /link");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `crw-rw-rw- 1 0 0 ${expected} Jan  1  1970 /character\ncrw-rw-rw- 1 0 0 ${expected} Jan  1  1970 /link\n`);
    const regular = await shell.exec("ls -l /regular");
    assert.equal(regular.exitCode, 0, regular.stderr);
    assert.ok(regular.stdout.startsWith("-rw-r--r-- 1 0 0 4 "));
  });
}

for (const invalid of [-1n]) {
  for (const field of ["rdevMajor", "rdevMinor"] as const) {
    test(`ls rejects invalid ${field} ${invalid}`, async context => {
      const shell = await fixture({ ...characterMetadata, [field]: invalid });
      context.after(() => shell.dispose());
      const result = await shell.exec("ls -l /character");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("invalid device number"), result.stderr);
    });
  }
}

test("find -type c distinguishes entries and follows links only when requested", async context => {
  const shell = await fixture();
  context.after(() => shell.dispose());
  for (const [source, expected] of [
    ["find / -type c", "/character\n/dev/fd/0\n/dev/fd/1\n/dev/fd/2\n/dev/null\n/dev/random\n/dev/stderr\n/dev/stdin\n/dev/stdout\n/dev/urandom\n/dev/zero\n"],
    ["find -L /character /link /regular -type c", "/character\n/link\n"],
    ["find /character -type f", ""],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});
