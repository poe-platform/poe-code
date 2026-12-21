import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ValueScope } from "../../src/shell/value-state.js";
import { setup } from "./helpers.js";

for (const exclusions of [32, 128]) {
  test(`GLOBIGNORE extension checks stay bounded with ${exclusions} exclusions`, async context => {
    const { fs, shell } = setup({ env: { LC_ALL: "C" } });
    const names = Array.from({ length: 64 }, (_, index) => `row${index}${index % 2 ? ".csv" : `.part${index % 8}`}`);
    for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const patterns = Array.from({ length: exclusions }, (_, index) => `*.part${exclusions - index - 1}`);
    const builds = new Map(patterns.map(pattern => [pattern, 0]));
    const from = Array.from;
    context.mock.method(Array, "from", function (...args: Parameters<typeof Array.from>) {
      const input = args[0];
      if (typeof input === "string" && builds.has(input)) builds.set(input, builds.get(input)! + 1);
      return Reflect.apply(from, Array, args);
    });
    let visits = 0;
    const codePointAt = String.prototype.codePointAt;
    context.mock.method(String.prototype, "codePointAt", function (this: string, offset: number) {
      if (offset === 0 && String(this).startsWith("row")) visits++;
      return codePointAt.call(this, offset);
    });
    try {
      const baseline = await shell.exec("GLOBIGNORE=missing; args row*");
      assert.equal(baseline.exitCode, 0, baseline.stderr);
      assert.deepEqual(JSON.parse(baseline.stdout), names.toSorted());
      const baselineVisits = visits;
      visits = 0;
      const result = await shell.exec(`GLOBIGNORE='${patterns.join(":")}'; args row*`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), names.filter(name => name.endsWith(".csv")).toSorted());
      assert.deepEqual([...builds], patterns.map(pattern => [pattern, 1]));
      // Each wildcard call scans the candidate's first code point. Subtract
      // directory expansion and bound the work independently of exclusions.
      assert.ok(visits - baselineVisits <= 3 * names.length, `${visits - baselineVisits} extra candidate scans`);
    } finally { await shell.dispose(); }
  });
}

for (const [options, ignore, glob, expected] of [
  ["", "*.log:literal:*.tar.gz:*.t\\?t:*.[ch]:*.log", "*", [".keep.csv", "dir", "file.LOG", "keep.csv", "noext", "old.bak", "trailing."]],
  ["shopt -s extglob;", "*.log:*.@(bak|csv)", "*", ["dir", "file.LOG", "literal", "multi.tar.gz", "noext", "source.c", "trailing.", "weird.t?t"]],
  ["shopt -s nocaseglob;", "*.LOG", "*", [".keep.csv", "dir", "keep.csv", "literal", "multi.tar.gz", "noext", "old.bak", "source.c", "trailing.", "weird.t?t"]],
  ["", "*.log", "dir/*", ["dir/keep.csv", "dir/run.log"]],
  ["", "*.log:dir/*.log", "dir/*", ["dir/keep.csv"]],
  ["", "*.log", "./*.*", ["./.drop.log", "./.keep.csv", "./.log", "./file.LOG", "./keep.csv", "./multi.tar.gz", "./old.bak", "./run.log", "./source.c", "./trailing.", "./weird.t?t"]],
  ["GLOBSORT=-name;", "*.log", "*.csv", ["keep.csv", ".keep.csv"]],
  ["shopt -s nullglob;", "*.log", "*.log", []],
  ["shopt -s nullglob;", "*.", "*.", []],
] as const) {
  test(`extension exclusions preserve mixed matching: ${options} ${ignore} ${glob}`, async () => {
    const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    await mkdirFusePath(fs, "/work");
    for (const name of [".drop.log", ".keep.csv", ".log", "file.LOG", "keep.csv", "literal", "multi.tar.gz", "noext", "old.bak", "run.log", "source.c", "trailing.", "weird.t?t"]) {
      await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    }
    await mkdirFusePath(fs, "/work/dir");
    for (const name of ["keep.csv", "run.log"]) await writeFuseFile(fs, `/work/dir/${name}`, new Uint8Array());
    try {
      const result = await shell.exec(`${options} GLOBIGNORE='${ignore}'; args ${glob}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
    } finally { await shell.dispose(); }
  });
}

for (const locale of ["C", "C.UTF-8"]) {
  test(`extension selection uses the matcher's text representation in ${locale}`, async () => {
    const { fs, shell } = setup({ env: { LC_ALL: locale } });
    for (const name of ["a.é", "b.é", "a.É", "b.É"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    try {
      const result = await shell.exec("GLOBIGNORE='*.é'; args {b,a}.*; GLOBIGNORE='*.É'; args {b,a}.*");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["b.É","a.É"]["b.é","a.é"]');
    } finally { await shell.dispose(); }
  });
}

for (const finish of ["success", "prepare-cancel", "filter-cancel", "limit"] as const) {
  test(`extension index releases its accounted storage on ${finish}`, async context => {
    const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/row.csv", new Uint8Array());
    const pattern = "*.extension";
    const scopes = new Map<ValueScope, boolean>();
    const reserve = ValueScope.prototype.reserve;
    const close = ValueScope.prototype.close;
    const controller = new AbortController();
    const reason = { cancelled: finish };
    context.mock.method(ValueScope.prototype, "reserve", function (this: ValueScope, ...args: Parameters<ValueScope["reserve"]>) {
      if (args[0] === 128 + pattern.length * 64) {
        scopes.set(this, false);
        if (finish === "prepare-cancel") controller.abort(reason);
      }
      return reserve.apply(this, args);
    });
    context.mock.method(ValueScope.prototype, "close", function (this: ValueScope) {
      close.call(this);
      if (scopes.has(this)) scopes.set(this, true);
    });
    const codePointAt = String.prototype.codePointAt;
    context.mock.method(String.prototype, "codePointAt", function (this: string, offset: number) {
      if (finish === "filter-cancel" && scopes.size && this === "row.csv") controller.abort(reason);
      return codePointAt.call(this, offset);
    });
    try {
      const patterns = [pattern, ...Array.from({ length: 24 }, (_, index) => `*.part${index}`)].join(":");
      const pending = shell.exec(`GLOBIGNORE='${patterns}'; args r{ow,ow}.*`, {
        signal: controller.signal,
        ...(finish === "limit" ? { limits: { maxExpansionBytes: 4096 } } : {}),
      });
      if (finish === "prepare-cancel" || finish === "filter-cancel") await assert.rejects(pending, error => error === reason);
      else if (finish === "limit") await assert.rejects(pending, { limit: "maxExpansionBytes" });
      else {
        const result = await pending;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, '["row.csv","row.csv"]');
      }
      assert.equal(scopes.size, 1);
      assert.deepEqual([...scopes.values()], [true]);
    } finally { await shell.dispose(); }
  });
}
