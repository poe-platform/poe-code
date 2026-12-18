import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

test("fields from one dynamic word share a directory listing", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  for (let index = 0; index < 500; index++) {
    await writeFuseFile(fs, `/data${index}`, new Uint8Array());
  }
  const probes = (["opendir", "readdir", "releasedir"] as const).map(method => context.mock.method(fs, method));
  const patterns = Array.from({ length: 100 }, (_, index) => `absent${index}*`);
  let listingCalls: number[] | undefined;
  for (const expression of [`{${patterns.join(",")}}`, "$patterns"]) {
    for (const probe of probes) probe.mock.resetCalls();
    const result = await shell.exec(`patterns='${patterns.join(" ")}'; set -- ${expression}; say "$# $1 \${100}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "100 absent0* absent99*\n");
    const calls = probes.map(probe => probe.mock.callCount());
    assert.equal(calls[0], 1);
    assert.equal(calls[2], 1);
    if (listingCalls) assert.deepEqual(calls, listingCalls);
    else listingCalls = calls;
  }
});

test("dynamic glob fields retain field order and duplicate matches", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const name of ["b.txt", "a.txt", "c.csv"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  const opens = context.mock.method(fs, "opendir");
  const result = await shell.exec("patterns='*.txt *.csv *.txt missing*'; args $patterns");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["a.txt", "b.txt", "c.csv", "a.txt", "b.txt", "missing*"]);
  assert.equal(opens.mock.callCount(), 1);
});

test("dynamic glob listings expire before later substitutions, commands and executions", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/f0", new Uint8Array());
  const result = await shell.exec('patterns="f* f*"; args $patterns $(>f1)$patterns; >f2; args $patterns');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["f0","f0","f0","f1","f0","f1"]["f0","f1","f2","f0","f1","f2"]');
  await writeFuseFile(fs, "/f3", new Uint8Array());
  const later = await shell.exec("patterns='f* f*'; args $patterns");
  assert.equal(later.exitCode, 0);
  assert.equal(later.stderr, "");
  assert.equal(later.stdout, '["f0","f1","f2","f3","f0","f1","f2","f3"]');
});

test("dynamic glob sharing keeps the directory cache bounded", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  for (let index = 0; index < 900; index++) await writeFuseFile(fs, `/job${index}.txt`, new Uint8Array());
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const result = await shell.exec("shopt -s nullglob; patterns='*.ext0 *.ext1'; args $patterns");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[]");
  assert.equal(opens.mock.callCount(), 2);
  assert.equal(closes.mock.callCount(), 2);
});

test("dynamic glob listings are discarded after failglob", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/f0", new Uint8Array());
  const failed = await shell.exec("shopt -s failglob; patterns='f0* f1*'; args $patterns");
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.ok(failed.stderr.includes("no match: f1*"), failed.stderr);
  await writeFuseFile(fs, "/f1", new Uint8Array());
  const later = await shell.exec("shopt -s failglob; patterns='f0* f1*'; args $patterns");
  assert.equal(later.exitCode, 0);
  assert.equal(later.stderr, "");
  assert.equal(later.stdout, '["f0","f1"]');
});
