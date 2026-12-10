import { test } from "node:test";
import assert from "node:assert/strict";
import * as own from "../dist/index.js";
import * as original from "../../poe-agent/dist/index.js";
import { createNativeFs } from "./native-memory.mjs";
const session = {
  version: 1,
  threadId: "t🌍",
  model: "m",
  cwd: "/x",
  createdAt: "a",
  updatedAt: "b",
  messages: [
    {
      role: "tool",
      content: [
        { type: "image", mimeType: "image/png", data: "AA==" },
        { type: "error", code: "bad", message: "error\udc00", retriable: false }
      ]
    }
  ]
};
test("session storage preserves extensions, hook effects and filesystem ordering", async () => {
  for (const implementation of [original, own]) {
    const backing = await createNativeFs();
    const calls = [];
    const fs = {
      ...backing,
      async mkdir(...args) { calls.push("mkdir"); return backing.mkdir(...args); },
      async write(...args) { calls.push("write"); return backing.write(...args); },
      async read(...args) { calls.push("read"); return backing.read(...args); }
    },
      store = implementation.createAgentSessionStore({ homeDir: "/home", fs });
    await store.save({ ...session, extension: JSON.parse('{"__proto__":{"safe":true}}') });
    assert.equal(calls[0], "mkdir");
    assert.equal(calls.at(-1), "write");
    assert.ok(calls.lastIndexOf("mkdir") < calls.indexOf("write"));
    const value = await store.load(session.threadId);
    assert.deepEqual(value.messages, session.messages);
    assert.equal(Object.hasOwn(value.extension, "__proto__"), true);
    assert.equal(calls.at(-1), "read");
    const cyclic = { ...session };
    cyclic.self = cyclic;
    const writes = calls.filter(kind => kind === "write").length;
    await assert.rejects(store.save(cyclic));
    assert.equal(calls.filter(kind => kind === "write").length, writes);
    for (const reason of [undefined, null, false, 0, "", 0n]) {
      const failing = implementation.createAgentSessionStore({
        homeDir: "/home",
        fs: {
          ...backing,
          async read() {
            throw reason;
          }
        }
      });
      await assert.rejects(failing.load(session.threadId), (value) => Object.is(value, reason));
    }
  }
});
test("malformed session diagnostics match the host JSON error contract", async () => {
  for (const source of ["not json", "{", "[1,]"]) {
    const errors = [];
    for (const implementation of [original, own]) {
      const fs = await createNativeFs({ "/home/.poe-code/sessions/t.json": source });
      try {
        await implementation.createAgentSessionStore({ homeDir: "/home", fs }).load("t");
      } catch (error) {
        errors.push(error.message);
      }
    }
    assert.equal(errors[1], errors[0]);
  }
});
test("deep session values use native parsing without a host fallback", async () => {
  let extension = null;
  for (let level = 0; level < 140; level++) extension = [extension];
  const source = JSON.stringify({ ...session, extension }),
    fs = await createNativeFs({ "/home/.poe-code/sessions/t.json": source }),
    store = own.createAgentSessionStore({ homeDir: "/home", fs });
  const parse = JSON.parse;
  let attempts = 0;
  JSON.parse = () => {
    attempts++;
    throw Error("unrestricted parse must not run");
  };
  try {
    assert.deepEqual(await store.load("t"), { ...session, extension });
    assert.equal(attempts, 0);
  } finally {
    JSON.parse = parse;
  }
});

test("session paths reject unpaired surrogates before content writes", async () => {
  for (const implementation of [original, own]) {
    const backing = await createNativeFs();
    let writes = 0;
    const fs = { ...backing, async write(...args) { writes++; return backing.write(...args); } };
    const store = implementation.createAgentSessionStore({ homeDir: "/home", fs });
    await assert.rejects(store.save({ ...session, threadId: "t\ud800" }), { code: "EINVAL" });
    assert.equal(writes, 0);
  }
});
