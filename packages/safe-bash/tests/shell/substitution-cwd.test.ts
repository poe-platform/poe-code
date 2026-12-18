import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const body of [
  'x=$(say value)',
  'x=`say value`',
  'x=$(x=$(say value); say "$x")',
  'read -r x < <(say value)',
]) test(`literal substitution reuses the parent directory: ${body}`, async () => {
  const cwd = "/a/b/c/d";
  const { fs, shell } = setup({ cwd });
  await mkdirFusePath(fs, cwd, { recursive: true });
  let acquired = 0;
  let forgotten = 0;
  const { lookup, forget } = fs;
  fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
  fs.forget = async (...args) => { await forget(...args); forgotten += args[1]; };
  try {
    const result = await shell.exec(`for i in {1..64}; do ${body} || exit 1; done; say "$i $x"`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "64 value\n", ""]);
    assert.equal(acquired, 4, "substitutions must not walk the cwd again");
    assert.equal(forgotten, acquired);
  } finally { await shell.dispose(); }
});

for (const [source, stdout] of [
  ['x=$(cd child; pwd; cd /; pwd; exit 7); say "$?:$x"; pwd', "7:/work/child\n/\n/work\n"],
  ['{ read x; read y; } < <(cd child; pwd; cd /; pwd); say "$x:$y"; pwd', "/work/child:/\n/work\n"],
  ['x=$(relocate; pwd -P); say "$x"; pwd -P', "/moved\n/moved\n"],
  ['read x < <(relocate; pwd -P); say "$x"; pwd -P', "/moved\n/moved\n"],
  ['x=$(cd missing 2>/dev/null); say "$?"; pwd', "1\n/work\n"],
  ['read x < <(cd missing 2>/dev/null); say "$?"; pwd', "1\n/work\n"],
  ['f(){ exec 3< <(pause; pwd -P); }; f; cd /; relocate; resume; read -u 3 x; exec 3<&-; say "$x"; pwd', "/moved\n/\n"],
  ['read x < <(while :; do say value; done); say "$x"; pwd', "value\n/work\n"],
] as const) test(`substitution directory references survive child and parent changes: ${source}`, async () => {
  const { fs, shell } = setup({ cwd: "/work", limits: { pipeHighWaterMark: 1 } });
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  const references = new Map<Parameters<typeof fs.forget>[0], number>();
  const { lookup, forget, getpath } = fs;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
    return entry;
  };
  fs.forget = async (...args) => {
    const remaining = (references.get(args[0]) ?? 0) - args[1];
    assert.ok(remaining >= 0, "a directory lookup must not be released twice");
    references.set(args[0], remaining);
    await forget(...args);
  };
  fs.getpath = async (...args) => {
    assert.ok(args[0] === fs.root || (references.get(args[0]) ?? 0) > 0, "getpath requires a live directory reference");
    return getpath!(...args);
  };
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  shell.commands.register({ name: "pause", async execute() { await paused; return { exitCode: 0 }; } });
  shell.commands.register({ name: "resume", execute() { resume(); return { exitCode: 0 }; } });
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    assert.ok([...references.values()].every(count => count === 0), "execution must retire every lookup");
  } finally { resume(); await shell.dispose(); }
});
