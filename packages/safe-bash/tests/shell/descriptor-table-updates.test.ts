import assert from "node:assert/strict";
import { test } from "node:test";
import { DescriptorTable } from "../../src/shell/descriptor-table.js";
import { setup } from "./helpers.js";

for (const command of [": 3>&1", "exec 3>&1"]) for (const subshell of [false, true]) {
  test(`${command} in ${subshell ? "a subshell" : "the current shell"} does not traverse unrelated closed descriptors per iteration`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const original = Map.prototype[Symbol.iterator];
    const tableIterator = DescriptorTable.prototype[Symbol.iterator];
    let entries = 0;
    DescriptorTable.prototype[Symbol.iterator] = function () {
      if (this.size >= 220 && this.get(10)?.closed) entries += this.size;
      return tableIterator.call(this);
    };
    Map.prototype[Symbol.iterator] = function () {
      if (this.size >= 220 && this.get(10)?.closed) entries += this.size;
      return original.call(this);
    };
    try {
      const closures = Array.from({ length: 220 }, (_, index) => `${index + 10}>&-`).join(" ");
      const loop = `for i in {1..40}; do ${command}; done`;
      const result = await shell.exec(`exec ${closures}; ${subshell ? `(${loop})` : loop}; say ok`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "ok\n");
      assert.equal(result.stderr, "");
      // Initial inheritance and final cleanup may visit the table; each loop must not.
      assert.ok(entries < 220 * 10, `visited ${entries} unrelated descriptor entries`);
    } finally {
      Map.prototype[Symbol.iterator] = original;
      DescriptorTable.prototype[Symbol.iterator] = tableIterator;
    }
  });
}

for (const command of [": 3>&1", "exec 3>&1"]) {
  test(`${command} preserves inherited open descriptors and temporary scope restoration`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const closures = Array.from({ length: 220 }, (_, index) => `${index + 10}>&-`).join(" ");
    const result = await shell.exec(`exec ${closures} 4>&1 5>&2; for i in {1..3}; do ${command}; done;
      { say temporary >&4; exec 4>&2; say changed >&4; } 4>&1;
      say restored >&4; say error >&5; : 6>&10; say closed:$?`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "temporary\nrestored\nclosed:1\n");
    assert.equal(result.stderr, "changed\nerror\nshell: line 3: 10: Bad file descriptor\n");
  });
}

test("descriptor snapshots isolate changes to inherited, replaced and deleted slots", () => {
  const parent = new DescriptorTable(new Map([[0, {}], [3, {}], [17, {}], [255, {}]]));
  const inherited = parent.get(255);
  const original = parent.get(3);
  const version = parent.version;
  const child = new DescriptorTable(parent);
  parent.set(3, { closed: true });
  parent.set(17, { closed: true });
  child.delete(17);
  child.set(0, { closed: true });
  const grandchild = new DescriptorTable(child);
  child.set(255, { closed: true });
  grandchild.set(3, { closed: true });

  assert.equal(child.get(3), original);
  assert.equal(parent.get(3)?.closed, true);
  assert.equal(child.has(17), false);
  assert.equal(parent.get(17)?.closed, true);
  assert.equal(parent.get(0)?.closed, undefined);
  assert.equal(grandchild.get(255), inherited);
  assert.equal(parent.get(255), inherited);
  assert.equal(child.size, 3);
  assert.deepEqual([...parent.updatedSince(version)].map(([number]) => number), [3, 17]);
});

test("descriptor updates retain duplicates until their final close and retire files in command order", async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  const events: string[] = [];
  const paths = new Map<Parameters<typeof fs.release>[0], string>();
  const create = fs.create!.bind(fs);
  t.mock.method(fs as Required<Pick<typeof fs, "create">>, "create", async (...args: Parameters<typeof create>) => {
    const entry = await create(...args);
    paths.set(entry.ino, new TextDecoder().decode(args[1]));
    return entry;
  });
  const release = fs.release.bind(fs);
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
    const path = paths.get(args[0]);
    if (path) events.push(`close:${path}`);
    await release(...args);
  });
  commands.register({ name: "mark", execute({ args }) { events.push(args[0]!); return { exitCode: 0 }; } });
  const result = await shell.exec(`exec 3>first 35>second; exec 4>&3; exec 3>&-;
    mark retained; exec 4>&-; mark retired; exec 35>&-; mark done`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(events, ["retained", "close:first", "retired", "close:second", "done"]);
});

test("descriptor enumeration preserves insertion order across page boundaries and forks", () => {
  const source = new DescriptorTable(new Map([[35, {}], [3, {}], [255, {}], [4, {}]]));
  const table = new DescriptorTable(source);
  table.set(3, { closed: true });
  table.delete(35);
  table.set(35, {});
  assert.deepEqual([...table.keys()], [3, 255, 4, 35]);
  assert.deepEqual([...source.keys()], [35, 3, 255, 4]);
  assert.deepEqual([...table].map(([number]) => number), [3, 255, 4, 35]);
  assert.deepEqual([...table.values()], [table.get(3), table.get(255), table.get(4), table.get(35)]);
  const visited: number[] = [];
  table.forEach((_descriptor, number) => visited.push(number));
  assert.deepEqual(visited, [3, 255, 4, 35]);
});
