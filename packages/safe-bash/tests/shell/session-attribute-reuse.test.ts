import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const size of [10, 512]) {
  test(`idle session turns do not rebuild ${size} declaration attributes`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const session = shell.createSession();
    assert.equal((await session.exec(`declare -i item{1..${size}}`)).exitCode, 0);
    let visits = 0;
    const entries = Object.entries;
    const mapEntries = Map.prototype.entries;
    const iterator = Map.prototype[Symbol.iterator];
    const set = Map.prototype.set;
    Object.entries = (object: object) => {
      const result = entries(object);
      if ("item1" in object && object.item1 === "i") visits += result.length;
      return result;
    };
    Map.prototype.entries = function (this: Map<string, string>) {
      const result = mapEntries.call(this);
      if (this.get("item1") === "i") {
        const next = result.next.bind(result);
        result.next = () => {
          const entry = next();
          if (!entry.done) visits++;
          return entry;
        };
      }
      return result;
    };
    Map.prototype[Symbol.iterator] = function (this: Map<string, string>) {
      if (this.get("item1") === "i") visits += this.size;
      return iterator.call(this);
    };
    Map.prototype.set = function (key, value) {
      if (typeof key === "string" && key.startsWith("item") && value === "i") visits++;
      return set.call(this, key, value);
    };
    try {
      for (let turn = 0; turn < 3; turn++) {
        const result = await session.exec(":");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
      }
    } finally {
      Object.entries = entries;
      Map.prototype.entries = mapEntries;
      Map.prototype[Symbol.iterator] = iterator;
      Map.prototype.set = set;
    }
    assert.equal(visits, 0, "unchanged turns must not walk or rebuild the attribute table");
    assert.equal((await session.exec('say "${item1-unset}"; item1=3+4; say "$item1"')).stdout, "unset\n7\n");
  });
}

test("attribute mutations isolate unread snapshots, subshells and local shadows", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("declare -i item removed shadow; values=(one two)")).state!;
  const changed = await session.exec('declare +i item; unset removed; f() { local shadow=3+4; say "$shadow"; }; f; (declare +i shadow; shadow=3+4; say "$shadow"); item=3+4; removed=3+4; shadow=3+4; say "$item:$removed:$shadow"');
  assert.equal(changed.exitCode, 0, changed.stderr);
  assert.equal(changed.stdout, "3+4\n3+4\n3+4:3+4:7\n");
  assert.equal((await session.exec('item=5+6; removed=5+6; shadow=5+6; say "$item:$removed:$shadow"')).stdout, "5+6:5+6:11\n");
  const restored = shell.createSession(saved);
  assert.equal((await restored.exec('say "${item-unset}"; item=3+4; removed=3+4; shadow=3+4; say "$item:$removed:$shadow"')).stdout, "unset\n7:7:7\n");
  assert.equal(saved.variableAttributes!.item, "i");
  assert.equal(saved.variableAttributes!.removed, "i");
  assert.equal(saved.variableAttributes!.shadow, "i");
  assert.equal((await shell.exec('item=3+4; say "$item"')).stdout, "3+4\n");
  assert.equal((await restored.exec('item=5+6; say "$item"')).stdout, "11\n");
});

test("public attribute snapshots support edits, replacements, callbacks and serialization", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("declare -i item")).state!;
  await session.exec(":");
  Object.assign(saved.variableAttributes!, { item: "u" });
  assert.equal((await session.exec('item=3+4; say "$item"')).stdout, "7\n");
  assert.equal((await session.exec('item=abc; say "$item"', { state: saved })).stdout, "ABC\n");
  await session.exec(":", {
    onState(state) { Object.assign(state.variableAttributes!, { item: "l" }); },
  });
  assert.equal((await session.exec('item=ABC; say "$item"')).stdout, "abc\n");
  Object.assign(session.state!, { variableAttributes: { item: "i" } });
  assert.equal((await session.exec('item=3+4; say "$item"')).stdout, "7\n");
  Object.defineProperty(session.state!, "variableAttributes", { value: { item: "u" } });
  assert.equal((await session.exec('item=abc; say "$item"')).stdout, "ABC\n");
  const frozen = Object.freeze(session.state!);
  assert.equal(frozen.variableAttributes!.item, "u");
  const portable = JSON.parse(JSON.stringify(frozen));
  assert.equal((await session.exec('item=xyz; say "$item"', { state: portable })).stdout, "XYZ\n");
});

for (const source of ["declare +i OPTIND", "unset OPTIND"]) {
  test(`shared attribute snapshots preserve ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const session = shell.createSession();
    const saved = (await session.exec(source)).state!;
    await session.exec(":");
    assert.equal((await session.exec('OPTIND=3+4; say "$OPTIND"')).stdout, "3+4\n");
    assert.equal((await session.exec('OPTIND=5+6; say "$OPTIND"', { state: saved })).stdout, "5+6\n");
    assert.equal(saved.variableAttributes!.OPTIND, undefined);
  });
}
