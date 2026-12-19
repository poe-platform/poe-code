import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/index.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("ordinary glob byte scans grow with appended segments", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  for (let index = 0; index < 12; index++) {
    await mkdirFusePath(fs, `/work/d${String(index).padStart(3, "0")}`, { recursive: true });
  }
  const component = "component-123456789";
  let path = "/work/d000";
  for (let depth = 1; depth <= 16; depth++) {
    path += `/${component}`;
    await mkdirFusePath(fs, path);
    if (depth === 8 || depth === 16) await writeFuseFile(fs, `${path}/manifest`, new Uint8Array());
  }
  let scanning = false;
  let visits = 0;
  const glob = Runtime.prototype.glob;
  context.mock.method(Runtime.prototype, "glob", async function(this: Runtime, ...args: Parameters<Runtime["glob"]>) {
    scanning = true;
    try { return await glob.apply(this, args); }
    finally { scanning = false; }
  });
  const charCodeAt = String.prototype.charCodeAt;
  context.mock.method(String.prototype, "charCodeAt", function(this: string, offset: number) {
    if (scanning && (this.startsWith("d") || this === component || this === "manifest")) visits++;
    return charCodeAt.call(this, offset);
  });
  const lookup = context.mock.method(fs, "lookup");
  const readdir = context.mock.method(fs, "readdir");
  const scans: number[] = [];
  for (const depth of [8, 16]) {
    visits = 0;
    lookup.mock.resetCalls();
    readdir.mock.resetCalls();
    const suffix = `${component}/`.repeat(depth) + "manifest";
    const result = await shell.exec(`shopt -s nullglob; args d*/${suffix}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify([`d000/${suffix}`]));
    context.diagnostic(`depth ${depth}: ${visits} character reads, ${lookup.mock.callCount()} lookups, ${readdir.mock.callCount()} directory reads`);
    assert.equal(lookup.mock.callCount(), 38 + depth);
    assert.equal(readdir.mock.callCount(), 1);
    scans.push(visits);
  }
  assert.ok(scans[1]! <= 3 * scans[0]!, `doubling suffix depth rescanned paths: ${scans}`);
  assert.ok(scans[1]! <= 4 * (12 * 4 + 16 * component.length + 8), `byte scans exceeded appended data: ${scans[1]}`);
});

for (const [pattern, expected] of [
  ["d*/é\\*/😀", "dé/é*/😀"],
  ["d*//é\\*///😀", "dé/é*/😀"],
  ["//work///d*/é\\*/😀", "//work///dé/é*/😀"],
  ["d*/é*/?", "dé/é*/😀"],
  ["d*/é\\*/./../é\\*/😀", "dé/é*/./../é*/😀"],
] as const) {
  test(`ordinary glob preserves path spelling and Unicode bytes: ${pattern}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work/dé/é*", { recursive: true });
    await writeFuseFile(fs, "/work/dé/é*/😀", new Uint8Array());
    const result = await shell.exec(`args ${pattern}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [expected]);
  });
}

for (const suffix of ["é\\*/😀", "é\\*/missing"]) {
  for (const extra of [0, 1]) {
    test(`ordinary glob enforces intermediate aggregate bytes: ${suffix}, ${extra} excess byte`, async context => {
      const paths = Array.from({ length: 64 }, (_, index) => `d${index % 2 ? "é" : "😀"}${String(index).padStart(60, "x")}`);
      const renderedSuffix = suffix.endsWith("missing") ? "é*/missing" : "é*/😀";
      const bytes = paths.reduce((sum, path) => sum + Buffer.byteLength(`${path}/${renderedSuffix}`), 0);
      const { fs, shell } = setup({ cwd: "/work", limits: { maxExpansionBytes: bytes - extra } });
      context.after(() => shell.dispose());
      for (const path of paths) {
        await mkdirFusePath(fs, `/work/${path}/é*`, { recursive: true });
        await writeFuseFile(fs, `/work/${path}/é*/😀`, new Uint8Array());
      }
      if (extra) {
        await assert.rejects(shell.exec(`: d*/${suffix}`), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
      } else {
        const result = await shell.exec(`: d*/${suffix}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
    });
  }
}
