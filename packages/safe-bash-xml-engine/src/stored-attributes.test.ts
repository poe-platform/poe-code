import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredAttributes } from "./stored-attributes.js";

for (const count of [0, 1, 2, 3, 17, 257]) test(`stored attribute ordering handles ${count} records with a single cache page`, async () => {
  const fs = createMemoryFileSystem(), signal = new AbortController().signal;
  const core = fs.fuse!;
  const storage = new PagedStorage({ fs: core, cwd: "/", env: {}, signal }, 1);
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const attributes = Array.from({ length: count }, (_, index) => ({
    name: "n" + index, localName: String((index * 73) % 31), namespace: "", value: String(index).repeat(80)
  }));
  const expected = [...attributes].sort((a, b) => a.localName.localeCompare(b.localName));
  const sorted = new StoredAttributes(storage, budget);
  try {
    for (const attribute of attributes) await sorted.append(attribute);
    await sorted.sort((a, b) => a.localName.localeCompare(b.localName));
    const actual = [];
    for await (const attribute of sorted) { await Promise.resolve(); actual.push(attribute); }
    assert.deepEqual(actual, expected);
    const replay = [];
    for await (const attribute of sorted) replay.push(attribute);
    assert.deepEqual(replay, expected);
  } finally { await storage.close(); }
  assert.deepEqual(await fs.readdir("/"), []);
});

for (const cancel of [false, true]) test(`stored attribute sorting preserves failure and cleanup (cancel=${cancel})`, async () => {
  const fs = createMemoryFileSystem(), controller = new AbortController(), failure = new Error("sort stopped");
  const core = fs.fuse!;
  let writes = 0, active = 0, inject = false;
  const injected = {
    ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
      const created = await core.createAnonymous!(...args);
      return created;
    },
    async write(...args: Parameters<NonNullable<typeof core.write>>) {
      assert.ok(args[3].length <= 16384);
      assert.equal(++active, 1);
      try {
        await Promise.resolve();
        writes++;
        if (inject) {
          if (cancel) controller.abort(failure);
          throw failure;
        }
        return await core.write!(...args);
      } finally {
        active--;
      }
    }
  };
  const storage = new PagedStorage({ fs: injected, cwd: "/", env: {}, signal: controller.signal }, 1);
  const sorted = new StoredAttributes(storage, new XmlBudget(resolveXmlQueryLimits(), controller.signal, async () => {}));
  try {
    for (let index = 200; index >= 0; index--) await sorted.append({ name: String(index), localName: String(index), namespace: "", value: "é😀".repeat(40) });
    assert.ok(writes > 0, "records must spill to caller storage before sorting");
    const before = writes; inject = true;
    await assert.rejects(sorted.sort((a, b) => a.name.localeCompare(b.name)), error => error === failure);
    assert.ok(writes > before, "sorting must update backed links");
  } finally { inject = false; await storage.close(); }
  assert.equal(active, 0); assert.deepEqual(await fs.readdir("/"), []);
});
