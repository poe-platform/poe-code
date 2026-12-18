import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const depth of [0, 16, 64]) {
  for (const stages of [1, 2, 4]) test(`${stages} path-independent pipeline stages resolve cwd once at depth ${depth}`, async () => {
    const cwd = "/d".repeat(depth) || "/";
    const { fs, shell } = setup({ cwd });
    if (depth) await mkdirFusePath(fs, cwd, { recursive: true });
    let acquired = 0;
    let forgotten = 0;
    const { lookup, forget } = fs;
    fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
    fs.forget = async (ino, count) => { await forget(ino, count); forgotten += count; };
    try {
      const pipeline = Array(stages).fill(":").join(" | ");
      const result = await shell.exec(`${pipeline}; for i in {1..8}; do ${pipeline} || exit 1; done; say "$i"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "8\n");
      assert.equal(acquired, depth, "stage count and repetitions must not add cwd walks");
    } finally { await shell.dispose(); }
    assert.equal(forgotten, acquired);
  });
}

for (const lastpipe of [false, true]) test(`streaming pipelines reuse cwd and preserve read isolation (lastpipe=${lastpipe})`, async () => {
  const cwd = "/a/b/c/d";
  const { fs, shell } = setup({ cwd });
  await mkdirFusePath(fs, cwd, { recursive: true });
  let acquired = 0;
  let forgotten = 0;
  const { lookup, forget } = fs;
  fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
  fs.forget = async (ino, count) => { await forget(ino, count); forgotten += count; };
  try {
    const result = await shell.exec(`${lastpipe ? "shopt -s lastpipe; " : ""}x=parent; for i in {1..8}; do say value | read -r x; done; say "$i $x"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `8 ${lastpipe ? "value" : "parent"}\n`);
    assert.equal(acquired, 4);
  } finally { await shell.dispose(); }
  assert.equal(forgotten, acquired);
});

for (const lastpipe of [false, true]) test(`pipeline stages track renamed cwd independently (lastpipe=${lastpipe})`, async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(`${lastpipe ? "shopt -s lastpipe; " : ""}{ cd child; relocate; pwd -P; } | { read -r path; say "$path"; pwd -P; }; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/moved/child\n/moved\n/moved\n");
  } finally { await shell.dispose(); }
});

test("lastpipe cd keeps a sibling's original cwd reference alive", async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/other");
  const references = new Map<Parameters<typeof fs.forget>[0], number>();
  const { lookup, forget, getpath } = fs;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
    return entry;
  };
  fs.forget = async (ino, count) => {
    const remaining = (references.get(ino) ?? 0) - count;
    assert.ok(remaining >= 0, "a stage cannot release another stage's reference");
    references.set(ino, remaining);
    await forget(ino, count);
  };
  fs.getpath = async (...args) => {
    assert.ok((references.get(args[0]) ?? 0) > 0, "getpath requires a retained cwd");
    return getpath!(...args);
  };
  let markChanged!: () => void;
  const changed = new Promise<void>(resolve => { markChanged = resolve; });
  shell.commands.register({ name: "wait-change", async execute() { await changed; return { exitCode: 0 }; } });
  shell.commands.register({ name: "changed", execute() { markChanged(); return { exitCode: 0 }; } });
  try {
    const result = await shell.exec("shopt -s lastpipe; { wait-change; pwd -P; } | { cd /other; changed; read -r path; say \"$path\"; }; pwd -P");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/work\n/other\n");
    assert.ok([...references.values()].every(count => count === 0));
  } finally { await shell.dispose(); }
});

test("cancelled pipeline directory changes release shared and stage-owned lookups", async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  let acquired = 0;
  let forgotten = 0;
  const { lookup, forget } = fs;
  fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
  fs.forget = async (ino, count) => { await forget(ino, count); forgotten += count; };
  const controller = new AbortController();
  const reason = new Error("cancel pipeline cwd");
  shell.commands.register({ name: "cancel", execute() { controller.abort(reason); return { exitCode: 0 }; } });
  try {
    await assert.rejects(shell.exec(": | { cd child; cancel; }", { signal: controller.signal }), error => error === reason);
    assert.equal(forgotten, acquired);
    const result = await shell.exec("pwd -P");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/work\n");
  } finally { await shell.dispose(); }
  assert.equal(forgotten, acquired);
});
