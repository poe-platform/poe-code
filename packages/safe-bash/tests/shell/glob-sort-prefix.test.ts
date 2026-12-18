import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

test("glob sorting reads a shared directory prefix only linearly", async context => {
  const cwd = `/${"a".repeat(180)}/${"b".repeat(180)}`;
  const { fs, shell } = setup({ cwd });
  await mkdirFusePath(fs, cwd, { recursive: true });
  const names = Array.from({ length: 64 }, (_, index) => `file${index}`);
  const paths = new Set(names.map(name => `${cwd}/${name}`));
  for (const path of paths) await writeFuseFile(fs, path, new Uint8Array());
  let visits = 0;
  const codePointAt = String.prototype.codePointAt;
  context.mock.method(String.prototype, "codePointAt", function(this: string, offset: number) {
    if (offset < cwd.length && paths.has(this)) visits++;
    return codePointAt.call(this, offset);
  });
  try {
    for (const prefix of ["", `${cwd}/`]) {
      visits = 0;
      const result = await shell.exec(`args ${prefix}*`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), names.toSorted().map(name => `${prefix}${name}`));
      context.diagnostic(`${prefix ? "absolute" : "relative"} expansion: ${visits} shared-prefix reads`);
      assert.ok(visits <= 4 * names.length * cwd.length, `${visits} shared-prefix reads exceed linear allowance`);
    }
  } finally { await shell.dispose(); }
});

for (const [pattern, names] of [
  ["*", ["x", "xé", "x\ue000", "x\u{10000}", "x\u{10001}", "x😀"]],
  ["*", ["\u{10000}", "\u{10001}", "\u{103ff}"]],
  ["*/*", ["a/😀", "a/😁", "b/é", "\ue000/z", "\u{10000}/a"]],
  ["**/*", ["x", "x/é", "x/😀", "x/😁"]],
] as const) {
  test(`glob prefix skipping preserves Unicode, size ties and reverse order: ${names.join(", ")}`, async () => {
    const cwd = "/shared/😀";
    const { fs, shell } = setup({ cwd, env: { LC_ALL: "C" } });
    await mkdirFusePath(fs, cwd, { recursive: true });
    const sizes = new Map<string, number>();
    for (const [index, name] of names.entries()) {
      const path = `${cwd}/${name}`;
      if (names.some(other => other.startsWith(`${name}/`))) {
        await mkdirFusePath(fs, path, { recursive: true });
      } else {
        await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")), { recursive: true });
        const size = index % 2;
        await writeFuseFile(fs, path, new Uint8Array(size));
        sizes.set(name, size);
      }
    }
    try {
      for (const sort of ["name", "-name", ...(pattern === "**/*" ? [] : ["size", "-size"])]) {
        const expected = [...names].sort((left, right) =>
          (sort.includes("size") ? sizes.get(left)! - sizes.get(right)! : 0)
          || Buffer.compare(Buffer.from(left), Buffer.from(right)));
        if (sort.startsWith("-")) expected.reverse();
        for (const prefix of ["", `${cwd}/`]) {
          const result = await shell.exec(`shopt -s globstar; GLOBSORT=${sort}; args ${prefix}${pattern}`);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.deepEqual(JSON.parse(result.stdout), expected.map(name => `${prefix}${name}`));
        }
      }
    } finally { await shell.dispose(); }
  });
}

test("glob prefix scanning preserves cancellation before command effects", async context => {
  const cwd = "/shared/😀";
  const { fs, shell } = setup({ cwd });
  await mkdirFusePath(fs, cwd, { recursive: true });
  for (const name of ["a", "b", "c"]) await writeFuseFile(fs, `${cwd}/${name}`, new Uint8Array());
  const controller = new AbortController();
  const reason = new Error("cancel prefix scan");
  let calls = 0;
  shell.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
  const codePointAt = String.prototype.codePointAt;
  context.mock.method(String.prototype, "codePointAt", function(this: string, offset: number) {
    const point = codePointAt.call(this, offset);
    if (this === `${cwd}/a` && offset === 1) controller.abort(reason);
    return point;
  });
  try {
    await assert.rejects(shell.exec(`observe ${cwd}/*`, { signal: controller.signal }), error => error === reason);
    assert.equal(calls, 0);
  } finally { await shell.dispose(); }
});
