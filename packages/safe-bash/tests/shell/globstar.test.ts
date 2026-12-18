import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { FsError, type FsOptions } from "../../src/contracts/index.js";
import type { FuseDirectoryEntry } from "@poe-code/safe-fs";
import { ShellLimitError } from "../../src/shell/index.js";

function probingFileSystem(probe: (method: string, path: string, options?: FsOptions) => void) {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  const getpath = core.getpath!, lookup = core.lookup, opendir = core.opendir, access = core.access!;
  const paths = new Map([[core.root, "/"]]);
  const pathOf = async (ino: Parameters<typeof getpath>[0]) => paths.get(ino) ?? new TextDecoder().decode((await getpath(ino)).bytes());
  core.lookup = async (parent, name, options) => {
    const path = `${(await pathOf(parent)).replace(/\/$/u, "")}/${new TextDecoder().decode(name)}`;
    if (options?.signal) probe("lookup", path, options);
    const entry = await lookup(parent, name, options);
    paths.set(entry.ino, path);
    return entry;
  };
  core.opendir = async (ino, options) => {
    if (options?.signal) probe("opendir", await pathOf(ino), options);
    return opendir(ino, options);
  };
  core.access = async (ino, mask, options) => {
    if (options?.signal) probe("access", await pathOf(ino), options);
    return access(ino, mask, options);
  };
  return fs;
}

test("unquoted URL glob retains its original argument when colon pathname probes are invalid", async () => {
  const probes: string[] = [];
  const fs = probingFileSystem((method, path) => {
    if (["lookup", "opendir"].includes(method) && path.includes(":")) {
      probes.push(`${method}:${path}`);
      throw new FsError("EINVAL", { path, syscall: method });
    }
  });
  const { shell } = setup({ fs: fs });
  const url = "https://browser-test.example/page?size=2";
  try {
    const result = await shell.exec(`args ${url}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify([url]));
    assert.deepEqual(probes, ["lookup:/https:"]);
    probes.length = 0;
    const quoted = await shell.exec(`args '${url}' "${url}" /missing-*`);
    assert.equal(quoted.exitCode, 0);
    assert.equal(quoted.stderr, "");
    assert.equal(quoted.stdout, JSON.stringify([url, url, "/missing-*"]));
    assert.deepEqual(probes, []);
  } finally { await shell.dispose(); }
});

const invalidProbeCases = [
  { name: "ordinary directory read", pattern: "bad:/*", method: "opendir" },
  { name: "ordinary literal suffix lstat", pattern: "bad?/leaf1", method: "lookup" },
  { name: "ordinary literal directory stat", pattern: "bad?/./", method: "lookup" },
  { name: "recursive root stat", pattern: "bad:/**", method: "lookup" },
  { name: "recursive directory walk", pattern: "**/leaf?", method: "opendir" },
  { name: "recursive wildcard segment", pattern: "**/bad:/*", method: "opendir" },
  { name: "recursive final lstat", pattern: "**/bad?", method: "lookup" },
  { name: "recursive final directory stat", pattern: "**/bad?/", method: "lookup" },
] as const;

for (const { name, pattern, method: rejectedMethod } of invalidProbeCases) {
  for (const code of ["EINVAL", "ENOENT", "ENOTDIR", "EACCES", "EIO", "EPERM"] as const) {
    test(`${name} treats only unmatched pathname errors as nonmatches: ${code}`, async () => {
      let probes = 0;
      const fs = probingFileSystem((method, path, options) => {
        if (method === rejectedMethod && path === "/work/bad:") {
          assert(options?.signal);
          probes++;
          throw new FsError(code, { path, syscall: method, message: "probe rejected" });
        }
      });
      await mkdirFusePath(fs, "/work/bad:", { recursive: true });
      await writeFuseFile(fs, "/work/bad:/leaf1", new Uint8Array());
      const { shell } = setup({ fs: fs, cwd: "/work" });
      try {
        const result = await shell.exec(`shopt -s globstar; args ${pattern}`);
        assert(probes > 0);
        if (code === "EIO" || code === "EPERM") {
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert(result.stderr.includes("probe rejected"), result.stderr);
        } else {
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, JSON.stringify([pattern]));
        }
      } finally { await shell.dispose(); }
    });
  }

  for (const reason of [new FsError("EINVAL", { message: "cancelled glob" }), false]) {
    test(`${name} does not swallow cancellation with ${typeof reason} reason`, async () => {
      const controller = new AbortController();
      let probes = 0;
      const fs = probingFileSystem((method, path, options) => {
        if (method === rejectedMethod && path === "/work/bad:") {
          assert(options?.signal);
          probes++;
          controller.abort(reason);
          throw new FsError("EINVAL", { path, syscall: method });
        }
      });
      await mkdirFusePath(fs, "/work/bad:", { recursive: true });
      await writeFuseFile(fs, "/work/bad:/leaf1", new Uint8Array());
      const { shell } = setup({ fs: fs, cwd: "/work" });
      let commands = 0;
      shell.use(async (context, next) => { if (context.command === "args") commands++; return next(); });
      try {
        await assert.rejects(shell.exec(`shopt -s globstar; args ${pattern}`, { signal: controller.signal }), error => Object.is(error, reason));
        assert(probes > 0);
        assert.equal(commands, 0);
      } finally { await shell.dispose(); }
    });
  }
}

test("unmatched expansion does not relax actual file access restrictions", async () => {
  const rejected: string[] = [];
  const fs = probingFileSystem((method, path) => {
    if (["lookup", "opendir"].includes(method) && path.includes(":")) {
      rejected.push(method);
      throw new FsError("EINVAL", { path, syscall: method, message: "restricted pathname" });
    }
  });
  await writeFuseFile(fs, "/bad:", new TextEncoder().encode("private"));
  const { shell } = setup({ fs: fs });
  try {
    const result = await shell.exec("pass < 'bad:'");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert(result.stderr.includes("restricted pathname"), result.stderr);
    assert(rejected.length > 0);
    await assert.rejects(fs.lookup(fs.root, new TextEncoder().encode("bad:"), { signal: new AbortController().signal }), error => error instanceof FsError && error.code === "EINVAL");
  } finally { await shell.dispose(); }
});

const siblingProbeCases = [
  { name: "ordinary directory read", pattern: "*/leaf?", method: "opendir", sibling: "good/leaf1" },
  { name: "ordinary literal suffix lstat", pattern: "bad?/leaf1", method: "lookup", sibling: "bad1/leaf1" },
  { name: "ordinary literal directory stat", pattern: "bad?/./", method: "lookup", sibling: "bad1/./" },
  { name: "recursive root stat", pattern: "*/**/leaf?", method: "lookup", sibling: "good/leaf1" },
  { name: "recursive directory walk", pattern: "**/leaf?", method: "opendir", sibling: "good/leaf1" },
  { name: "recursive wildcard segment", pattern: "**/bad:/*", method: "opendir", sibling: "good/bad:/leaf1" },
  { name: "recursive final lstat", pattern: "**/bad?", method: "lookup", sibling: "good/bad1" },
  { name: "recursive final directory stat", pattern: "**/bad?/", method: "lookup", sibling: "good/bad1/" },
] as const;

for (const { name, pattern, method: rejectedMethod, sibling } of siblingProbeCases) {
  for (const reason of [new FsError("EINVAL"), Object.assign(new Error("invalid pathname"), { code: "EINVAL" }), { code: "EINVAL" }]) {
    test(`${name} retains matching siblings after ${reason.constructor.name} EINVAL`, async () => {
      let probes = 0;
      const fs = probingFileSystem((method, path) => {
        if (method === rejectedMethod && path === "/work/bad:") { probes++; throw reason; }
      });
      await mkdirFusePath(fs, "/work/bad:", { recursive: true });
      await writeFuseFile(fs, "/work/bad:/leaf1", new Uint8Array());
      if (sibling.endsWith("/")) await mkdirFusePath(fs, `/work/${sibling}`, { recursive: true });
      else {
        await mkdirFusePath(fs, `/work/${sibling.slice(0, sibling.lastIndexOf("/") + 1)}`, { recursive: true });
        await writeFuseFile(fs, `/work/${sibling}`, new Uint8Array());
      }
      const { shell } = setup({ fs: fs, cwd: "/work" });
      try {
        const result = await shell.exec(`shopt -s globstar; args ${pattern}`);
        assert(probes > 0);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, JSON.stringify([sibling]));
      } finally { await shell.dispose(); }
    });
  }
}

for (const { name, pattern, method: rejectedMethod } of invalidProbeCases) {
  for (const reason of [new Error("provider failure"), { code: "EIO" }, Object.assign(new Error("provider failure"), { code: "EPERM" })]) {
    test(`${name} preserves plain and own-code provider failures: ${"code" in reason ? reason.code : "no code"}`, async () => {
      const seen: unknown[] = [];
      let probes = 0;
      let commands = 0;
      const fs = probingFileSystem((method, path) => {
        if (method === rejectedMethod && path === "/work/bad:") { probes++; throw reason; }
      });
      await mkdirFusePath(fs, "/work/bad:", { recursive: true });
      await writeFuseFile(fs, "/work/bad:/leaf1", new Uint8Array());
      const { shell } = setup({ fs: fs, cwd: "/work", onInternalError(error) { seen.push(error); } });
      shell.use(async (context, next) => { if (context.command === "args") commands++; return next(); });
      try {
        const result = await shell.exec(`shopt -s globstar; args ${pattern}`);
        assert(probes > 0);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.notEqual(result.stderr, "");
        assert(seen.includes(reason));
        assert.equal(commands, 0);
      } finally { await shell.dispose(); }
    });
  }

  for (const reason of [0, null, { code: "EINVAL" }]) {
    test(`${name} preserves additional cancellation reason ${JSON.stringify(reason)}`, async () => {
      const controller = new AbortController();
      let probes = 0;
      let commands = 0;
      const fs = probingFileSystem((method, path, options) => {
        if (method === rejectedMethod && path === "/work/bad:") {
          assert(options?.signal);
          probes++;
          controller.abort(reason);
          throw { code: "EINVAL" };
        }
      });
      await mkdirFusePath(fs, "/work/bad:", { recursive: true });
      await writeFuseFile(fs, "/work/bad:/leaf1", new Uint8Array());
      const { shell } = setup({ fs: fs, cwd: "/work" });
      shell.use(async (context, next) => { if (context.command === "args") commands++; return next(); });
      try {
        await assert.rejects(shell.exec(`shopt -s globstar; args ${pattern}`, { signal: controller.signal }), error => Object.is(error, reason));
        assert(probes > 0);
        assert.equal(commands, 0);
      } finally { await shell.dispose(); }
    });
  }
}

test("URL-shaped arguments still glob when real pathname matches exist", async () => {
  const { shell, fs } = setup();
  await mkdirFusePath(fs, "/https:/browser-test.example", { recursive: true });
  await writeFuseFile(fs, "/https:/browser-test.example/pageXsize=2", new Uint8Array());
  const url = "https://browser-test.example/page?size=2";
  try {
    const result = await shell.exec(`args ${url} '${url}' "${url}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify(["https://browser-test.example/pageXsize=2", url, url]));
  } finally { await shell.dispose(); }
});

test("unmatched URL expansion preserves exact separators, query and fragment bytes", async () => {
  const probes: string[] = [];
  const fs = probingFileSystem((method, path) => {
    if (method === "lookup" && path.includes(":")) { probes.push(path); throw { code: "EINVAL" }; }
  });
  const { shell } = setup({ fs: fs });
  const urls = ["https://browser-test.example//page?size=2%20two#part", "https://browser-test.example/page[12]?size=2"];
  try {
    const result = await shell.exec(`args ${urls.join(" ")}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify(urls));
    assert.equal(probes.length, urls.length);
  } finally { await shell.dispose(); }
});

for (const pattern of ["bad?", "**/bad?"]) test(`glob expansion cannot bypass redirection checks: ${pattern}`, async () => {
  const accesses: string[] = [];
  const fs = probingFileSystem((method, path) => {
    if (method === "lookup" && path === "/work/bad:") throw new FsError("EINVAL", { path, syscall: method });
    if (method === "access" && path === `/work/${pattern}`) {
      accesses.push(path);
      throw new FsError("EINVAL", { path, syscall: method, message: "read access refused" });
    }
  });
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/bad:", new Uint8Array());
  await mkdirFusePath(fs, `/work/${pattern.includes("/") ? "**" : "."}`, { recursive: true });
  await writeFuseFile(fs, `/work/${pattern}`, new Uint8Array());
  const { shell } = setup({ fs: fs, cwd: "/work" });
  try {
    const result = await shell.exec(`shopt -s globstar; pass < ${pattern}`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    if (pattern === "bad?") {
      assert(result.stderr.includes("Ambiguous redirect"), result.stderr);
      assert.deepEqual(accesses, []);
    } else {
      assert(result.stderr.includes("read access refused"), result.stderr);
      assert.deepEqual(accesses, [`/work/${pattern}`]);
    }
  } finally { await shell.dispose(); }
});

async function fixture() {
  const result = setup({ cwd: "/tree" });
  for (const directory of ["/tree/a/b", "/tree/.hidden/deep"]) await mkdirFusePath(result.fs, directory, { recursive: true });
  for (const path of ["/tree/root.txt", "/tree/a/one.txt", "/tree/a/b/two.txt", "/tree/.hidden/deep/secret.txt"]) await writeFuseFile(result.fs, path, new Uint8Array());
  return result;
}

test("globstar includes zero, one and multiple directories only when enabled", async () => {
  const { shell } = await fixture();
  try {
    assert.equal((await shell.exec("args **/*.txt")).stdout, '["a/one.txt"]');
    const result = await shell.exec("shopt -s globstar; args **/*.txt");
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["a/b/two.txt","a/one.txt","root.txt"]');
  } finally { await shell.dispose(); }
});

for (const maxGlobstarEntries of [Infinity, 6]) test(`adjacent globstars share directory scans with entry limit ${maxGlobstarEntries}`, async () => {
  const { shell, fs } = await fixture();
  const counts = { opendir: 0, readdir: 0, releasedir: 0 };
  const { opendir, readdir, releasedir } = fs;
  fs.opendir = async (...args) => { counts.opendir++; return opendir(...args); };
  fs.readdir = async (...args) => { counts.readdir++; return readdir(...args); };
  fs.releasedir = async (...args) => { counts.releasedir++; return releasedir(...args); };
  try {
    for (const pattern of ["**/two.txt", "**/**/two.txt", "**/**/**/two.txt"]) {
      counts.opendir = counts.readdir = counts.releasedir = 0;
      const result = await shell.exec(`shopt -s globstar; args ${pattern}`, { limits: { maxGlobstarEntries } });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["a/b/two.txt"]');
      assert.deepEqual(counts, { opendir: 3, readdir: 3, releasedir: 3 });
    }
    assert.equal((await shell.exec("shopt -s globstar; args **/")).stdout, '["a/","a/b/"]');
    assert.equal((await shell.exec("shopt -s globstar; args a/**")).stdout, '["a/","a/b","a/b/two.txt","a/one.txt"]');
    await assert.rejects(shell.exec("shopt -s globstar; args **/**/two.txt", { limits: { maxGlobstarEntries: 5 } }), error => error instanceof FsError && error.code === "EFBIG");
  } finally { await shell.dispose(); }
});

test("globstar honors quoting, unmatched patterns, absolute paths and dotglob", async () => {
  const { shell } = await fixture();
  try {
    assert.equal((await shell.exec("shopt -s globstar; args '**/*.txt' no/**/*.txt")).stdout, '["**/*.txt","no/**/*.txt"]');
    assert.equal((await shell.exec("shopt -s globstar dotglob; args **/secret.txt")).stdout, '[".hidden/deep/secret.txt"]');
    assert.equal((await shell.exec("shopt -s globstar; args /tree/**/two.txt")).stdout, '["/tree/a/b/two.txt"]');
  } finally { await shell.dispose(); }
});

for (const prefix of ["'a*'", "a\\*"]) test(`globstar preserves a literal wildcard prefix: ${prefix}`, async () => {
  const { shell, fs } = await fixture();
  await mkdirFusePath(fs, "/tree/a*/b", { recursive: true });
  await writeFuseFile(fs, "/tree/a*/b/x", new Uint8Array());
  try {
    const result = await shell.exec(`shopt -s globstar; args ${prefix}/**`);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["a*/", "a*/b", "a*/b/x"]);
  } finally { await shell.dispose(); }
});

test("globstar lists symlinks without recursively following them", async () => {
  const { shell, fs } = await fixture();
  await symlinkFusePath(fs, "a", "/tree/alias");
  await symlinkFusePath(fs, "..", "/tree/a/loop");
  await symlinkFusePath(fs, "missing", "/tree/dangling");
  try {
    const result = await shell.exec("shopt -s globstar; args **");
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["a", "a/b", "a/b/two.txt", "a/loop", "a/one.txt", "alias", "dangling", "root.txt"]);
  } finally { await shell.dispose(); }
});

test("terminal globstar lookup cost is independent of the number of listed files", async context => {
  const depth = 8;
  const directory = "/work" + "/d".repeat(depth);
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, directory, { recursive: true });
  await symlinkFusePath(fs, "missing", `${directory}/dangling`);
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  let baseline: number | undefined;
  try {
    for (let width = 0; width <= 32; width += 16) {
      for (let index = Math.max(0, width - 16); index < width; index++) {
        await writeFuseFile(fs, `${directory}/${index}.csv`, new Uint8Array());
      }
      for (const probe of [lookup, forget, opendir, releasedir]) probe.mock.resetCalls();
      const result = await shell.exec("shopt -s globstar nullglob; args **");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      const names: string[] = JSON.parse(result.stdout);
      assert.equal(names.length, depth + width + 1);
      assert.ok(names.includes(`${directory.slice("/work/".length)}/dangling`));
      baseline ??= lookup.mock.callCount();
      assert.equal(lookup.mock.callCount(), baseline, `lookup count at width ${width}`);
      assert.equal(forget.mock.callCount(), lookup.mock.callCount());
      assert.equal(opendir.mock.callCount(), depth + 1);
      assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
    }
  } finally { await shell.dispose(); }
});

test("globstar literal suffixes still require existing paths", async () => {
  const { fs, shell } = await fixture();
  await symlinkFusePath(fs, "missing", "/tree/a/leaf");
  try {
    const result = await shell.exec("shopt -s globstar nullglob; args **/leaf **/missing **/leaf/");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["a/leaf"]');
  } finally { await shell.dispose(); }
});

test("globstar option is cloned for subshells and reset between invocations", async () => {
  const { shell } = await fixture();
  try {
    const result = await shell.exec("shopt -s globstar; (shopt -u globstar); shopt -q globstar; args **/two.txt");
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["a/b/two.txt"]');
    assert.equal((await shell.exec("shopt -q globstar")).exitCode, 1);
    assert.equal((await shell.exec("shopt -p globstar")).stdout, "shopt -u globstar\n");
  } finally { await shell.dispose(); }
});

const oracleCases: readonly [string, string[]][] = [
  ["**/*.txt", ["a/b/deep/three.txt", "a/b/two.txt", "a/one.txt", "root.txt"]],
  ["./**/*.txt", ["./a/b/deep/three.txt", "./a/b/two.txt", "./a/link/two.txt", "./a/one.txt", "./alias/one.txt", "./root.txt"]],
  ["a/**/*.txt", ["a/b/deep/three.txt", "a/b/two.txt", "a/link/two.txt", "a/one.txt"]],
  ["alias/**/*.txt", ["alias/b/deep/three.txt", "alias/b/two.txt", "alias/link/two.txt", "alias/one.txt"]],
  ["./**/deep/*.txt", ["./a/b/deep/three.txt", "./a/link/deep/three.txt"]],
  ["./**/**/three.txt", ["./a/b/deep/three.txt"]],
  ["./**/**/two.txt", ["./a/b/two.txt", "./a/link/two.txt"]],
  ["**/link/**/*.txt", ["a/link/deep/three.txt", "a/link/two.txt"]],
  ["**/**", ["a", "a/b", "a/b/deep", "a/b/deep/three.txt", "a/b/two.txt", "a/link", "a/one.txt", "alias", "dangling", "empty", "root.txt"]],
  ["**/**/", ["a/", "a/b/", "a/b/deep/", "a/link/", "alias/", "empty/"]],
  ["a/**/**", ["a", "a/b", "a/b/deep", "a/b/deep/three.txt", "a/b/two.txt", "a/link", "a/one.txt"]],
  ["a/**/**/", ["a/", "a/b/", "a/b/deep/", "a/link/"]],
  ["empty/**", ["empty/"]],
  ["empty/**/**", ["empty"]],
  ["empty/**/", ["empty/"]],
  ["dangling/**", ["dangling/**"]],
  ["dangling/**/", ["dangling/**/"]],
  ["**/", ["a/", "a/b/", "a/b/deep/", "a/link/", "alias/", "empty/"]],
];
for (const [pattern, expected] of oracleCases) test(`GNU Bash 5.2.37 globstar oracle: ${pattern}`, async () => {
  const { shell, fs } = await fixture();
  await mkdirFusePath(fs, "/tree/a/b/deep");
  await mkdirFusePath(fs, "/tree/empty");
  await writeFuseFile(fs, "/tree/a/b/deep/three.txt", new Uint8Array());
  await symlinkFusePath(fs, "b", "/tree/a/link");
  await symlinkFusePath(fs, "a", "/tree/alias");
  await symlinkFusePath(fs, "missing", "/tree/dangling");
  try {
    const result = await shell.exec(`shopt -s globstar; args ${pattern}`);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  } finally { await shell.dispose(); }
});

test("globstar bounds directory admission before reading oversized provider entries", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.readdir = async (_ino, _dh, _offset, maximum, options) => {
    assert.ok(maximum <= 100_000);
    assert(options?.signal);
    const entries = new Array<FuseDirectoryEntry>(maximum + 1);
    Object.defineProperty(entries, 0, { get() { assert.fail("oversized entries must not be read"); } });
    return { entries, eof: true };
  };
  await mkdirFusePath(fs, "/work");
  const { shell } = setup({ fs: fs, cwd: "/work", limits: { maxGlobstarEntries: 100_000 } });
  try {
    const result = await shell.exec("shopt -s globstar; args **");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /input\/output error/iu);
  }
  finally { await shell.dispose(); }
});

test("a provider's directory admission refusal terminates traversal with its original error", async () => {
  const reason = new FsError("EFBIG", { syscall: "readdir", message: "directory entry limit exceeded" });
  const fs = createMemoryFuseFileSystem();
  fs.readdir = async (_ino, _dh, _offset, maximum) => {
    assert.ok(maximum <= 100_000);
    throw reason;
  };
  await mkdirFusePath(fs, "/work");
  const { shell } = setup({ fs: fs, cwd: "/work", limits: { maxGlobstarEntries: 100_000 } });
  let effects = 0;
  shell.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
  try {
    await assert.rejects(shell.exec("shopt -s globstar; args **; effect"), error => error === reason);
    assert.equal(effects, 0);
  } finally { await shell.dispose(); }
});

test("hidden nonmatches consume invocation-wide entry admission without consuming emitted fields", async () => {
  const fs = createMemoryFuseFileSystem();
  let admitted = 0;
  fs.readdir = async (_ino, _dh, offset, maximum) => {
    const count = Math.min(maximum, 50_000 - Number(offset));
    admitted += count;
    return { entries: Array.from({ length: count }, (_, index) => ({ name: new TextEncoder().encode(".hidden"), type: "file" as const, nextOffset: offset + BigInt(index + 1) })), eof: Number(offset) + count === 50_000 };
  };
  await mkdirFusePath(fs, "/work");
  const { shell } = setup({ fs: fs, cwd: "/work", limits: { maxExpansionFields: 20, maxGlobstarEntries: 100_000 } });
  try {
    await assert.rejects(shell.exec("shopt -s globstar; args **; args **; args **"), error => error instanceof FsError && error.code === "EFBIG");
    assert.ok(admitted > 100_000);
    admitted = 0;
    assert.equal((await shell.exec("shopt -s globstar; args **")).stdout, '["**"]');
    assert.equal(admitted, 50_000);
  } finally { await shell.dispose(); }
});

test("recursive directory depth is independently bounded", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/" + Array.from({ length: 130 }, () => "d").join("/"), { recursive: true });
  const { shell } = setup({ fs: fs, limits: { maxPathComponents: 1000, maxGlobstarDepth: 128 } });
  try { await assert.rejects(shell.exec("shopt -s globstar; args **/missing"), error => error instanceof FsError && error.message.includes("depth limit")); }
  finally { await shell.dispose(); }
});

test("files at the admitted recursive directory depth do not add another directory level", async () => {
  const fs = createMemoryFuseFileSystem();
  const directory = "/work/" + Array.from({ length: 129 }, () => "d").join("/");
  await mkdirFusePath(fs, directory, { recursive: true });
  await writeFuseFile(fs, `${directory}/leaf`, new Uint8Array());
  const { shell } = setup({ fs: fs, cwd: "/work", limits: { maxPathComponents: 1000 } });
  try {
    const result = await shell.exec("shopt -s globstar; args **/leaf");
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [directory.slice("/work/".length) + "/leaf"]);
  } finally { await shell.dispose(); }
});

for (const limit of ["maxExpansionFields", "maxExpansionBytes", "maxFileSystemOperations"] as const) test(`recursive globs preserve ${limit}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (let index = 0; index < 40; index++) await mkdirFusePath(fs, `/dir${index}`);
  const { shell } = setup({ fs: fs, limits: { [limit]: limit === "maxExpansionBytes" ? 512 : 10 } });
  try { await assert.rejects(shell.exec("shopt -s globstar; args **"), error => error instanceof ShellLimitError && error.limit === limit); }
  finally { await shell.dispose(); }
});

for (const reason of [false, { cancelled: "globstar" }]) test(`globstar interrupts a pending directory read with original ${typeof reason} reason`, async () => {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const fs = createMemoryFuseFileSystem();
  fs.readdir = async (_ino, _dh, _offset, _maximum, options) => {
    assert(options?.signal);
    entered();
    await held;
    return { entries: [{ name: new TextEncoder().encode("late"), type: "file", nextOffset: 1n }], eof: true };
  };
  const { shell } = setup({ fs: fs });
  const controller = new AbortController();
  let effects = 0;
  shell.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
  const pending = shell.exec("shopt -s globstar; effect **", { signal: controller.signal });
  try {
    await started;
    controller.abort(reason);
    release();
    await assert.rejects(pending, error => error === reason);
    assert.equal((await shell.exec("status 0")).exitCode, 0);
    assert.equal(effects, 0);
  } finally { release(); await shell.dispose(); }
});

test("globstar yields while admitting a single long provider name", async () => {
  const controller = new AbortController();
  const reason = { cancelled: "name scan" };
  const name = "a".repeat(256 * 1024);
  const fs = createMemoryFuseFileSystem();
  fs.readdir = async () => {
    setTimeout(() => controller.abort(reason), 0);
    return { entries: [{ name: new TextEncoder().encode(name), type: "file", nextOffset: 1n }], eof: true };
  };
  await mkdirFusePath(fs, "/work");
  const { shell } = setup({ fs: fs, cwd: "/work" });
  try { await assert.rejects(shell.exec("shopt -s globstar; args **", { signal: controller.signal }), error => error === reason); }
  finally { await shell.dispose(); }
});

test("shopt lists and filters both supported options without mutating unnamed options", async () => {
  const { shell } = setup();
  try {
    assert.equal((await shell.exec("shopt -p dotglob globstar")).stdout, "shopt -u dotglob\nshopt -u globstar\n");
    assert.equal((await shell.exec("shopt -s globstar; shopt -sp; shopt -up; shopt -q globstar")).stdout, "shopt -s globskipdots\nshopt -s globstar\nshopt -s patsub_replacement\nshopt -s sourcepath\nshopt -u cdable_vars\nshopt -u checkhash\nshopt -u dotglob\nshopt -u expand_aliases\nshopt -u extglob\nshopt -u failglob\nshopt -u inherit_errexit\nshopt -u lastpipe\nshopt -u localvar_inherit\nshopt -u localvar_unset\nshopt -u nocaseglob\nshopt -u nocasematch\nshopt -u nullglob\nshopt -u shift_verbose\nshopt -u varredir_close\nshopt -u xpg_echo\nshopt -u extdebug\n");
    const result = await shell.exec("shopt -s globstar unknown dotglob; shopt -p dotglob globstar");
    assert.equal(result.stdout, "shopt -s dotglob\nshopt -s globstar\n");
    assert.match(result.stderr, /unknown: unsupported shell option name/u);
  } finally { await shell.dispose(); }
});
