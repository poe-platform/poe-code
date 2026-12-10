import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { MemoryStore } from "../src/fs/memory/store.js";

// Build short, valid names with the same full hash in the former directory index.
function hash(name: string, seed = 5381): number {
  for (let i = 0; i < name.length; i++) {
    seed = (((seed & 0x1fffff) * 33) ^ name.charCodeAt(i)) & 0x3fffffff;
  }
  return seed;
}

function collidingNames(rounds: number): string[] {
  const characters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let names = [""];
  let seed = 5381;
  for (let round = 0; round < rounds; round++) {
    const seen = new Map<number, string>();
    let pair: [string, string] | undefined;
    outer: for (const a of characters) {
      for (const b of characters) {
        const suffix = a + b;
        const value = hash(suffix, seed);
        const previous = seen.get(value);
        if (previous !== undefined) {
          pair = [previous, suffix];
          seed = value;
          break outer;
        }
        seen.set(value, suffix);
      }
    }
    assert.ok(pair);
    const [left, right] = pair;
    names = names.flatMap(name => [name + left, name + right]);
  }
  assert.equal(new Set(names).size, 2 ** rounds);
  assert.equal(new Set(names.map(name => hash(name))).size, 1);
  return names;
}

test("equal-hash filenames do not cause quadratic directory lookup scans", async () => {
  const store = new MemoryStore();
  const fs = store.createFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const names = collidingNames(10).map(name => new TextEncoder().encode(name));
  for (const name of names) {
    const file = await fs.create!(fs.root, name, { flag: "wx" });
    await fs.release(file.ino, file.fh);
    await fs.forget(file.ino, 1);
  }

  const entries = store["root"].entries;
  const keys = entries._keys;
  const values = entries._vals;
  let reads = 0;
  const counter = {
    get(target: unknown[], key: string | symbol, receiver: unknown) {
      if (typeof key === "string" && Number.isSafeInteger(Number(key))) reads++;
      return Reflect.get(target, key, receiver);
    },
  };
  entries._keys = new Proxy<typeof keys>(keys, counter);
  entries._vals = new Proxy<typeof values>(values, counter);
  try {
    for (const name of names) {
      const file = await fs.lookup(fs.root, name);
      assert.equal(file.attr.type, "file");
      await fs.forget(file.ino, 1);
    }
  } finally {
    entries._keys = keys;
    entries._vals = values;
  }
  assert.ok(reads <= 16 * names.length, `${reads} directory slot reads for ${names.length} lookups`);
});
