import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const fixture of [
  { source: ": * >after", paths: ["a".repeat(17)], limit: 16 },
  { source: ": * >after", paths: ["aaaaa", "bbbbb", "ccccc"], limit: 14 },
  { source: ": * >after", paths: ["ééééé"], limit: 9 },
  { source: ": */ >after", paths: ["abcdefgh/file"], limit: 8 },
  { source: ": */* >after", paths: ["aaaa/bbbb", "aaaa/cccc"], limit: 17 },
  { source: ": $patterns >after", paths: ["aaaaaaaa", "bbbbbbbb"], limit: 15, env: { patterns: "a* b*" } },
  { source: ": */nonexistent >after", paths: ["abcdefghijklmnop/file"], limit: 14 },
]) {
  test(`glob expansion enforces byte budget before effects: ${JSON.stringify(fixture)}`, async () => {
    const { shell, fs } = setup({ limits: { maxExpansionBytes: fixture.limit }, ...(fixture.env ? { env: fixture.env } : {}) });
    for (const path of fixture.paths) {
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (path.includes("/")) await mkdirFusePath(fs, `/${parent}`, { recursive: true });
      await writeFuseFile(fs, `/${path}`, new Uint8Array());
    }
    await assert.rejects(shell.exec(fixture.source), (error) => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    await assert.rejects(statFusePath(fs, "/after"), { code: "ENOENT" });
  });
}

test("glob results preserve sorted arguments with token storage admitted", async () => {
  const { shell, fs } = setup({ limits: { maxExpansionBytes: 4096 } });
  await writeFuseFile(fs, "/aaaaaa", new Uint8Array());
  await writeFuseFile(fs, "/bbbbbb", new Uint8Array());
  try {
    const result = await shell.exec("args *");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["aaaaaa","bbbbbb","bin","dev","usr"]');
  } finally { await shell.dispose(); }
});

test("tiny glob token budgets refuse before enumeration and redirect effects", async context => {
  const { shell, fs } = setup({ limits: { maxExpansionBytes: 12 } });
  await writeFuseFile(fs, "/aaaaaa", new Uint8Array());
  await writeFuseFile(fs, "/bbbbbb", new Uint8Array());
  const enumeration = context.mock.method(fs, "opendir");
  try {
    await assert.rejects(shell.exec("args * >after"), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    assert.equal(enumeration.mock.callCount(), 0);
    await assert.rejects(statFusePath(fs, "/after"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});

for (const extra of [false, true]) {
  test(`glob enumeration ${extra ? "refuses one byte beyond" : "fills exactly"} the admitted byte budget`, async context => {
    const { shell, fs } = setup({ limits: { maxExpansionBytes: 4096 } });
    const names: string[] = [];
    for (let index = 0; index < 64; index++) names.push(String(index).padStart(index === 0 ? 64 - Buffer.byteLength("bindevusr") : 64, "x"));
    if (extra) names.push("z");
    assert.equal(names.reduce((bytes, name) => bytes + Buffer.byteLength(name), Buffer.byteLength("bindevusr")), extra ? 4097 : 4096);
    for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const enumeration = context.mock.method(fs, "opendir");
    const entries = context.mock.method(fs, "lookup");
    const creation = context.mock.method(fs, "create", {});
    let argumentsSeen: readonly string[] | undefined;
    shell.register({ name: "capture", execute(command) {
      argumentsSeen = [...command.args];
      return { exitCode: 0 };
    } });
    try {
      if (extra) {
        await assert.rejects(shell.exec(": * >after"), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
        assert.deepEqual(entries.mock.calls.map(call => new TextDecoder().decode(call.arguments[1])).filter(name => names.includes(name)), []);
        assert.equal(creation.mock.callCount(), 0);
        await assert.rejects(statFusePath(fs, "/after"), { code: "ENOENT" });
      } else {
        const result = await shell.exec("capture * >after");
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.deepEqual(argumentsSeen, ["bin", "dev", "usr", ...names].toSorted());
        // Terminal wildcard entries need no lookup; redirect acquisition validates its parent.
        assert.deepEqual(entries.mock.calls.map(call => new TextDecoder().decode(call.arguments[1])).filter(name => names.includes(name)), []);
        assert.equal(creation.mock.callCount(), 1);
        const created = await statFusePath(fs, "/after");
        assert.equal(created.size, 0n);
        assert.equal(created.mode! & 0o777, 0o644);
      }
      assert.equal(enumeration.mock.callCount(), 1);
    } finally { await shell.dispose(); }
  });
}
