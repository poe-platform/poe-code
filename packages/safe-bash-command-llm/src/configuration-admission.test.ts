import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLlmConfiguration } from "./configuration.js";

for (const value of ["x".repeat(32), "é".repeat(5), "🙂".repeat(3), "\ud800".repeat(3)]) {
  test(`configuration rejects oversized defaults before encoding: ${JSON.stringify(value)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, 8);
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const publish = fs.publish = t.mock.fn(fs.publish!);
    await assert.rejects(configuration.setDefaultModel(value), { code: "EFBIG" });
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 0);
    await assert.rejects(statFusePath(fs, "/settings"), { code: "ENOENT" });
  });
}

for (const operation of ["alias", "key", "option"] as const) {
  for (const oversizedName of [false, true]) {
    test(`configuration admits ${operation} ${oversizedName ? "names" : "values"} before JSON serialization`, async t => {
      const fs = createMemoryFuseFileSystem();
      const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, 128);
      const name = oversizedName ? "\u0000".repeat(256) : "small";
      const value = oversizedName ? "small" : "🙂".repeat(256);
      const stringify = t.mock.method(JSON, "stringify");
      const encode = t.mock.method(TextEncoder.prototype, "encode");
      const publish = fs.publish = t.mock.fn(fs.publish!);
      const mutation = operation === "alias" ? configuration.setAlias(name, value)
        : operation === "key" ? configuration.setKey(name, value)
        : configuration.setModelOption("model", name, value);
      await assert.rejects(mutation, { code: "EFBIG" });
      assert.equal(stringify.mock.callCount(), 0);
      assert.ok(encode.mock.calls.every(call => call.result!.byteLength <= 128));
      assert.equal(publish.mock.callCount(), 0);
      await assert.rejects(statFusePath(fs, "/settings"), { code: "ENOENT" });
    });
  }
}

test("configuration admits exact UTF-8, escaping, indentation and newline sizes", async () => {
  const value = '"\\\b\t\n\f\r\u0000é☃🙂\ud800x\udc00';
  const name = '"é🙂';
  const cases = [
    { file: "default_model.txt", text: value, set: (c: ReturnType<typeof createLlmConfiguration>) => c.setDefaultModel(value) },
    { file: "aliases.json", text: JSON.stringify({ [name]: value }, null, 4) + "\n", set: (c: ReturnType<typeof createLlmConfiguration>) => c.setAlias(name, value) },
    { file: "model_options.json", text: JSON.stringify({ [name]: { [name]: value } }, null, 2), set: (c: ReturnType<typeof createLlmConfiguration>) => c.setModelOption(name, name, value) },
    { file: "keys.json", text: JSON.stringify({ "// Note": "This file stores secret API credentials. Do not share!", [name]: value }, null, 2) + "\n", set: (c: ReturnType<typeof createLlmConfiguration>) => c.setKey(name, value) },
  ];
  for (const entry of cases) {
    const expected = new TextEncoder().encode(entry.text);
    for (const limit of [expected.length - 1, expected.length, Infinity]) {
      const fs = createMemoryFuseFileSystem();
      const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, limit);
      if (limit < expected.length) {
        await assert.rejects(entry.set(configuration), { code: "EFBIG" });
        await assert.rejects(statFusePath(fs, "/settings"), { code: "ENOENT" });
      } else {
        await entry.set(configuration);
        assert.deepEqual(await readFuseFile(fs, `/settings/${entry.file}`), expected);
        if (entry.file === "aliases.json") {
          assert.deepEqual(await configuration.aliases(), { [name]: value });
          await configuration.removeAlias(name);
          assert.deepEqual(await configuration.aliases(), {});
        } else if (entry.file === "keys.json") assert.equal(await configuration.getKey(name), value);
        else if (entry.file === "model_options.json") {
          assert.deepEqual(await configuration.modelOptions(name), { [name]: value });
          await configuration.clearModelOption(name, name);
          assert.deepEqual(await configuration.allModelOptions(), {});
        }
      }
    }
  }
});

test("zero bytes admits an empty default and rejects JSON framing", async () => {
  const fs = createMemoryFuseFileSystem();
  const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, 0);
  await configuration.setDefaultModel("");
  assert.equal(await configuration.defaultModel(), "");
  await assert.rejects(configuration.setAlias("", ""), { code: "EFBIG" });
});

for (const operation of ["removeAlias", "clearModelOption"] as const) {
  test(`configuration admits formatting growth before ${operation} serialization`, async t => {
    const fs = createMemoryFuseFileSystem();
    const file = operation === "removeAlias" ? "aliases.json" : "model_options.json";
    const text = operation === "removeAlias" ? '{"a":"x","b":"y","c":"z"}' : '{"a":{"b":"x","c":"y","d":"z"}}';
    const original = new TextEncoder().encode(text);
    await mkdirFusePath(fs, "/settings");
    await writeFuseFile(fs, `/settings/${file}`, original);
    const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, original.byteLength);
    const stringify = t.mock.method(JSON, "stringify");
    const publish = fs.publish = t.mock.fn(fs.publish!);
    await assert.rejects(operation === "removeAlias" ? configuration.removeAlias("a") : configuration.clearModelOption("a", "b"), { code: "EFBIG" });
    assert.equal(stringify.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 0);
    assert.deepEqual(await readFuseFile(fs, `/settings/${file}`), original);
  });
}

test("bounded configuration publication rejects concurrent replacements", async () => {
  const fs = createMemoryFuseFileSystem();
  const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, 128);
  await configuration.setAlias("old", "model");
  const publish = fs.publish!.bind(fs);
  fs.publish = async (...args) => {
    fs.publish = publish;
    await writeFuseFile(fs, "/settings/aliases.json", new TextEncoder().encode('{"concurrent":"model"}'));
    return publish(...args);
  };
  await assert.rejects(configuration.setAlias("new", "model"), { code: "EAGAIN" });
  assert.deepEqual(await configuration.aliases(), { concurrent: "model" });
});
