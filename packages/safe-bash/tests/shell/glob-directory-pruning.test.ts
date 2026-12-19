import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const pattern of ["f*/*", "f*/leaf", "f*/", "f*//./*", "f*/**/*"]) {
  test(`glob skips known files before descending in ${pattern}`, async () => {
    const cwd = "/a/b/c/d";
    const { fs, shell } = setup({ cwd });
    await mkdirFusePath(fs, cwd, { recursive: true });
    for (let index = 0; index < 100; index++) {
      await writeFuseFile(fs, `${cwd}/f${index}`, new Uint8Array());
    }
    const counts = { lookup: 0, forget: 0, opendir: 0, releasedir: 0, readdir: 0 };
    const { lookup, forget, opendir, releasedir, readdir } = fs;
    fs.lookup = async (...args) => { counts.lookup++; return lookup(...args); };
    fs.forget = async (...args) => { counts.forget++; return forget(...args); };
    fs.opendir = async (...args) => { counts.opendir++; return opendir(...args); };
    fs.releasedir = async (...args) => { counts.releasedir++; return releasedir(...args); };
    fs.readdir = async (...args) => { counts.readdir++; return readdir(...args); };
    try {
      const result = await shell.exec(`shopt -s globstar; say ${pattern}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `${pattern}\n`);
      assert.equal(counts.opendir, 1);
      assert.equal(counts.readdir, 1);
      assert.equal(counts.releasedir, 1);
      assert.equal(counts.lookup, 8);
    } finally { await shell.dispose(); }
    assert.equal(counts.forget, counts.lookup);
  });
}

for (const unknownType of [false, true]) {
  test(unknownType ? "glob preserves errors for unsupported directory-entry types" : "glob resolves directories and symlinks", async () => {
    const { fs, shell } = setup({ cwd: "/work" });
    await mkdirFusePath(fs, "/work/fdir", { recursive: true });
    await writeFuseFile(fs, "/work/fdir/leaf", new Uint8Array());
    await writeFuseFile(fs, "/work/ffile", new Uint8Array());
    await symlinkFusePath(fs, "fdir", "/work/flink");
    await symlinkFusePath(fs, "ffile", "/work/ffilelink");
    await symlinkFusePath(fs, "missing", "/work/fbroken");
    if (unknownType) {
      const readdir = fs.readdir;
      fs.readdir = async (...args) => {
        const page = await readdir(...args);
        return { ...page, entries: page.entries.map(entry => {
          const unknown = { ...entry };
          Reflect.deleteProperty(unknown, "type");
          return unknown;
        }) };
      };
    }
    try {
      for (const pattern of ["f*/*", "f*/leaf", "f*/", "**/"]) {
        const result = await shell.exec(`shopt -s globstar; args ${pattern}`);
        if (unknownType) {
          // SafeFS currently rejects missing types before glob receives the entries.
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "shell: line 1: EIO: input/output error\n");
          continue;
        }
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, (pattern === "f*/" || pattern === "**/") ? '["fdir/","flink/"]' : '["fdir/leaf","flink/leaf"]');
        assert.equal(result.exitCode, 0);
      }
      if (unknownType) return;
      const terminal = await shell.exec("args f*");
      assert.equal(terminal.stdout, '["fbroken","fdir","ffile","ffilelink","flink"]');
      assert.equal(terminal.stderr, "");
      assert.equal(terminal.exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

for (const [pattern, expected] of [
  ["reports/*/*.csv", ["reports/ready/data.csv"]],
  ["reports/*/data.csv", ["reports/ready/data.csv"]],
  ["reports/*/", ["reports/ready/"]],
  ["reports/**/*.csv", ["reports/ready/data.csv"]],
  ["reports/**/data.csv", ["reports/ready/data.csv"]],
  ["reports/**/", ["reports/", "reports/ready/"]],
  ["reports/*", ["reports/ready", "reports/stale"]],
  ["reports/**", ["reports/", "reports/ready", "reports/ready/data.csv", "reports/stale"]],
] as const) {
  test(`glob preserves valid siblings of a symlink loop in ${pattern}`, async () => {
    const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    await mkdirFusePath(fs, "/work/reports/ready", { recursive: true });
    await writeFuseFile(fs, "/work/reports/ready/data.csv", new Uint8Array());
    await symlinkFusePath(fs, "stale", "/work/reports/stale");
    try {
      const result = await shell.exec(`shopt -s globstar; args ${pattern}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(JSON.parse(result.stdout), expected);
    } finally { await shell.dispose(); }
  });
}

test("explicit redirection through a symlink loop still reports an error", async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/reports", { recursive: true });
  await symlinkFusePath(fs, "stale", "/work/reports/stale");
  try {
    const result = await shell.exec("pass < reports/stale");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "shell: line 1: reports/stale: Too many levels of symbolic links\n");
  } finally { await shell.dispose(); }
});

for (const suffix of ["**/", "**/*/"]) {
  test(`directory-only ${suffix} adds no lookups for known files`, async context => {
    const base = "/d".repeat(16);
    const { fs, shell } = setup({ cwd: "/" });
    await mkdirFusePath(fs, `${base}/sub`, { recursive: true });
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const lookups: number[] = [];
    try {
      for (const files of [0, 256]) {
        for (let index = 0; index < files; index++) {
          await writeFuseFile(fs, `${base}/part${index}`, new Uint8Array());
        }
        lookup.mock.resetCalls();
        forget.mock.resetCalls();
        const result = await shell.exec(`shopt -s globstar; args ${base}/${suffix}`, {
          limits: { maxGlobstarEntries: files + 1 },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), suffix === "**/" ? [`${base}/`, `${base}/sub/`] : [`${base}/sub/`]);
        lookups.push(lookup.mock.callCount());
        assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
      }
      context.diagnostic(`lookups before/after adding 256 files: ${lookups.join(" / ")}`);
      assert.equal(lookups[1], lookups[0], "known regular files must not add per-file lookups");
      await assert.rejects(shell.exec(`shopt -s globstar; args ${base}/${suffix}`, {
        limits: { maxGlobstarEntries: 256 },
      }), error => error instanceof FsError && error.code === "EFBIG");
    } finally { await shell.dispose(); }
  });
}
