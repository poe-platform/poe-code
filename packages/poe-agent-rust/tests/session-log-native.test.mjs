import { test } from "node:test";
import assert from "node:assert/strict";
import { createNativeFs } from "./native-memory.mjs";
import { writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import * as own from "../dist/session-log.js";
import * as original from "../../poe-agent/dist/runtime/session/session-store.js";
const entry = {
  kind: "user",
  id: "u\ud800",
  parentId: null,
  createdAt: "a",
  text: "hello\udc00",
  extension: JSON.parse('{"__proto__":{"safe":true}}')
};
test("memory history clones deeply, preserves serialization hooks and releases disposed records", async () => {
  for (const implementation of [original, own]) {
    const store = implementation.createMemorySessionStore("t");
    let calls = 0;
    await store.append({
      toJSON() {
        calls++;
        return entry;
      }
    });
    assert.equal(calls, 1);
    const values = await store.list();
    assert.deepEqual(values, [entry]);
    assert.equal(Object.hasOwn(values[0].extension, "__proto__"), true);
    values[0].extension.__proto__.safe = false;
    assert.deepEqual(await store.list(), [entry]);
    await store.dispose();
    assert.deepEqual(await store.list(), []);
    // The original permits re-use after disposal; do not add a terminal state.
    await store.append(entry);
    assert.deepEqual(await store.list(), [entry]);
    const cyclic = {};
    cyclic.self = cyclic;
    await assert.rejects(store.append(cyclic));
    assert.deepEqual(await store.list(), [entry]);
  }
});
test("JSONL write admission serializes effects, waits before replay and retains rejection causes", async () => {
  for (const implementation of [original, own]) {
    const backing = await createNativeFs();
    let release, entered;
    const calls = [],
      gate = new Promise(resolve => { release = resolve; }),
      writing = new Promise(resolve => { entered = resolve; });
    let writes = 0;
    const fs = {
      ...backing,
      async mkdir(...args) {
        calls.push("mkdir");
        return backing.mkdir(...args);
      },
      async append(...args) {
        calls.push(new TextDecoder().decode(args[2]));
        if (++writes === 1) {
          entered();
          await gate;
        }
        return backing.append(...args);
      },
      async read(...args) {
        calls.push("read");
        return backing.read(...args);
      }
    };
    const store = await implementation.createJsonlSessionStore("t", "/x", { fs });
    let hooks = 0;
    const first = store.append({
        toJSON() {
          hooks++;
          return entry;
        }
      }),
      second = store.append({ ...entry, id: "v" });
    const listing = store.list();
    await writing;
    assert.equal(hooks, 1);
    assert.equal(calls.length, 2);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(await listing, [entry, { ...entry, id: "v" }]);
    assert.equal(calls.at(-1), "read");
    for (const reason of [undefined, null, false, 0, "", 0n]) {
      let writes = 0;
      const bad = await implementation.createJsonlSessionStore("t", "/x", {
        fs: {
          ...backing,
          async append() {
            writes++;
            throw reason;
          },
          async read() {
            throw Error("must not read");
          }
        }
      });
      await assert.rejects(bad.append(entry), (error) => Object.is(error, reason));
      await assert.rejects(bad.append(entry), (error) => Object.is(error, reason));
      await assert.rejects(bad.list(), (error) => Object.is(error, reason));
      await assert.rejects(bad.dispose(), (error) => Object.is(error, reason));
      assert.equal(writes, 1);
    }
  }
});
test("JSONL replay preserves blank-line numbering and final-record validation", async () => {
  for (const implementation of [original, own]) {
    let text = `\ufeff  \n${JSON.stringify(entry)}\n  \n{bad\n`;
    const fs = await createNativeFs({ "/x/t.jsonl": text });
    const store = await implementation.createJsonlSessionStore("t", "/x", { fs });
    await assert.rejects(
      store.list(),
      (error) => error.message === "Unable to parse poe-agent session entry at /x/t.jsonl:4."
    );
    text = `${JSON.stringify(entry)}\n{bad`;
    await writeFuseFile(fs, "/x/t.jsonl", new TextEncoder().encode(text));
    assert.deepEqual(await store.list(), [entry]);
    text = `${JSON.stringify(entry)}\n{}`;
    await writeFuseFile(fs, "/x/t.jsonl", new TextEncoder().encode(text));
    await assert.rejects(
      store.list(),
      (error) => error.message === "Invalid poe-agent session entry in /x/t.jsonl."
    );
  }
});

test("deep JSONL final records and memory snapshots retain their values", async () => {
  let extension = null;
  for (let level = 0; level < 140; level++) extension = [extension];
  let source = JSON.stringify({ ...entry, extension });
  const fs = await createNativeFs({ "/x/t.jsonl": source });
  const store = await own.createJsonlSessionStore("t", "/x", { fs });
  assert.deepEqual(await store.list(), [{ ...entry, extension }]);
  source += "\n";
  await writeFuseFile(fs, "/x/t.jsonl", new TextEncoder().encode(source));
  assert.deepEqual(await store.list(), [{ ...entry, extension }]);
  const memory = own.createMemorySessionStore("t");
  await memory.append({ ...entry, extension });
  assert.deepEqual(await memory.list(), [{ ...entry, extension }]);
});
test("all entry kinds and malformed metadata replay agree with the original validator", async () => {
  const base = { id: "id", parentId: null, createdAt: "at" },
    kinds = [
      { kind: "user", text: "text" },
      { kind: "assistant", text: "text" },
      { kind: "tool_call", tool: "name", intentId: "i", args: { opaque: true } },
      { kind: "tool_result", intentId: "i", result: { opaque: true } },
      { kind: "compaction", summary: "s", droppedIds: [null], readFiles: [1], modifiedFiles: [{}] },
      { kind: "branch_summary", fromEntryId: "i", summary: "s" },
      { kind: "fork_marker", fromEntryId: "i" }
    ];
  const samples = [null, [], {}, false, 0, "entry"];
  for (const kind of kinds) {
    const valid = { ...base, ...kind };
    samples.push(valid);
    for (const key of Object.keys(valid)) {
      if (["args", "result"].includes(key)) continue;
      const missing = { ...valid };
      delete missing[key];
      samples.push(missing);
      for (const value of [null, {}, 0, false, [], "invalid"]) {
        samples.push({ ...valid, [key]: value });
      }
    }
  }
  for (const value of samples) {
    const errors = [],
      outputs = [];
    for (const implementation of [original, own]) {
      const fs = await createNativeFs({ "/x/t.jsonl": JSON.stringify(value) + "\n" });
      const store = await implementation.createJsonlSessionStore("t", "/x", { fs });
      try {
        outputs.push(await store.list());
        errors.push(undefined);
      } catch (error) {
        outputs.push(undefined);
        errors.push(error.message);
      }
    }
    assert.deepEqual(errors[1], errors[0]);
    assert.deepEqual(outputs[1], outputs[0]);
  }
});
