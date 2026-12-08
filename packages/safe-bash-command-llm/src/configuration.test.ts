import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createLlmConfiguration } from "./configuration.js";

test("configuration uses canonical caller storage, preserves unrelated aliases and resolves chains", async () => {
  const fs = new MemoryFileSystem();
  const signal = new AbortController().signal;
  const configuration = createLlmConfiguration({ fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal });
  await configuration.setAlias("tiny", "fixture-chat");
  await configuration.setAlias("nested", "tiny");
  assert.equal(await configuration.resolveAlias("nested"), "fixture-chat");
  assert.deepEqual(await configuration.aliases(), { tiny: "fixture-chat", nested: "fixture-chat" });
  assert.equal(new TextDecoder().decode(await fs.readFile("/settings/aliases.json")), '{\n    "tiny": "fixture-chat",\n    "nested": "fixture-chat"\n}\n');
  await configuration.removeAlias("nested");
  assert.deepEqual(await configuration.aliases(), { tiny: "fixture-chat" });
  await assert.rejects(configuration.removeAlias("missing"), /No such alias: missing/);
});

test("configuration persists defaults and model option strings without touching other models", async () => {
  const fs = new MemoryFileSystem();
  const signal = new AbortController().signal;
  const configuration = createLlmConfiguration({ fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal });
  await configuration.setDefaultModel("fixture-chat");
  assert.equal(await configuration.defaultModel(), "fixture-chat");
  assert.equal(new TextDecoder().decode(await fs.readFile("/settings/default_model.txt")), "fixture-chat");
  await configuration.setModelOption("fixture-chat", "temperature", "0.5");
  await configuration.setModelOption("other", "seed", "12");
  assert.deepEqual(await configuration.modelOptions("fixture-chat"), { temperature: "0.5" });
  await configuration.clearModelOption("fixture-chat", "temperature");
  assert.deepEqual(await configuration.modelOptions("fixture-chat"), {});
  assert.deepEqual(await configuration.modelOptions("other"), { seed: "12" });
});

test("concurrent configurations sharing caller storage preserve both updates", async () => {
  const fs = new MemoryFileSystem();
  const context = { fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal };
  const first = createLlmConfiguration(context), second = createLlmConfiguration(context);
  await Promise.all([first.setAlias("one", "model-one"), second.setAlias("two", "model-two")]);
  assert.deepEqual(await first.aliases(), { one: "model-one", two: "model-two" });
  await Promise.all([first.setModelOption("chat", "temperature", "0.5"), second.setModelOption("chat", "seed", "7")]);
  assert.deepEqual(await first.modelOptions("chat"), { temperature: "0.5", seed: "7" });
});

test("malformed state and cycles fail without rewriting caller state", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/settings");
  const configuration = createLlmConfiguration({ fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal });
  const malformed = new TextEncoder().encode('{"wrong": 1}');
  await fs.writeFile("/settings/aliases.json", malformed);
  await assert.rejects(configuration.setAlias("new", "model"), /Invalid aliases.json/);
  assert.deepEqual(await fs.readFile("/settings/aliases.json"), malformed);
  await fs.writeFile("/settings/aliases.json", new TextEncoder().encode('{"one":"two","two":"one"}'));
  await assert.rejects(configuration.resolveAlias("one"), /Alias cycle/);
});

test("configuration treats prototype names as owned data and propagates cancellation", async () => {
  const fs = new MemoryFileSystem(), controller = new AbortController();
  const configuration = createLlmConfiguration({ fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: controller.signal });
  await configuration.setAlias("__proto__", "fixture-chat");
  assert.equal(await configuration.resolveAlias("__proto__"), "fixture-chat");
  const reason = new Error("cancelled");
  controller.abort(reason);
  await assert.rejects(configuration.setAlias("cancelled", "model"), error => error === reason);
  const stored = JSON.parse(new TextDecoder().decode(await fs.readFile("/settings/aliases.json"))) as Record<string, string>;
  assert.deepEqual(Object.keys(stored), ["__proto__"]);
});

test("named model defaults share bounded canonical storage and clear atomically", async () => {
  const fs = new MemoryFileSystem();
  const signal = new AbortController().signal;
  const configuration = createLlmConfiguration({fs:fs.fuse!,cwd:"/",env:{LLM_USER_PATH:"/settings"},signal});
  await configuration.setDefaultModel(" chat \n");
  await configuration.setDefaultModel("embedding","default_embedding_model.txt");
  await configuration.setDefaultModel("custom","profile.txt");
  assert.equal(await configuration.defaultModel(),"chat");
  assert.equal(await configuration.defaultModel("default_embedding_model.txt"),"embedding");
  assert.equal(await configuration.defaultModel("profile.txt"),"custom");
  await configuration.setDefaultModel(null,"default_embedding_model.txt");
  assert.equal(await configuration.defaultModel("default_embedding_model.txt"),undefined);
  assert.equal(await configuration.defaultModel(),"chat");
  for (const name of ["keys.json","../private.txt","/private.txt"]) {
    await assert.rejects(configuration.defaultModel(name),/default filename/);
  }
});

test("clearing a default does not delete a concurrent replacement", async () => {
  const fs = new MemoryFileSystem();
  const configuration = createLlmConfiguration({fs:fs.fuse!,cwd:"/",env:{LLM_USER_PATH:"/settings"},signal:new AbortController().signal});
  await configuration.setDefaultModel("original");
  const core = fs.fuse!, remove = core.unlink!;
  core.unlink = async (parent, name, options) => {
    await fs.writeFile("/settings/default_model.txt",new TextEncoder().encode("replacement"));
    return remove(parent,name,options);
  };
  await assert.rejects(configuration.setDefaultModel(null), (error: unknown) => (error as {code?:string}).code === "EAGAIN");
  assert.equal(await configuration.defaultModel(),"replacement");
});

test("configuration has no implicit byte cap", async () => {
  const fs = new MemoryFileSystem();
  const configuration = createLlmConfiguration({ fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal });
  const value = "x".repeat(1_048_577);
  await configuration.setModelOption("fixture", "large", value);
  assert.deepEqual(await configuration.modelOptions("fixture"), { large: value });
});

test("configuration enforces explicit byte limits on reads and writes", async () => {
  const fs = new MemoryFileSystem();
  const context = { fs: fs.fuse!, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal };
  const unlimited = createLlmConfiguration(context, Infinity);
  await unlimited.setDefaultModel("fixture-chat");
  const bounded = createLlmConfiguration(context, 4);
  await assert.rejects(bounded.defaultModel(), { code: "EFBIG" });
  await assert.rejects(bounded.setDefaultModel("other-model"), { code: "EFBIG" });
  assert.equal(await unlimited.defaultModel(), "fixture-chat");
  for (const value of [-1, NaN, 1.5]) assert.throws(() => createLlmConfiguration(context, value), /Invalid llm configuration byte limit/);
});

for (const existing of [false, true]) test(`configuration rejects a moved parent during ${existing ? "replacement" : "creation"}`, async () => {
  const fs = new MemoryFileSystem(), core = fs.fuse!;
  await fs.mkdir("/settings");
  const original = new TextEncoder().encode("original");
  if (existing) await fs.writeFile("/settings/default_model.txt", original);
  const publish = core.publish!.bind(core);
  core.publish = async (...args) => {
    await fs.rename("/settings", "/moved");
    await fs.mkdir("/settings");
    return publish(...args);
  };
  const configuration = createLlmConfiguration({ fs: core, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal });
  await assert.rejects(configuration.setDefaultModel("replacement"), { code: "EAGAIN" });
  await assert.rejects(fs.stat("/settings/default_model.txt"), { code: "ENOENT" });
  if (existing) assert.deepEqual(await fs.readFile("/moved/default_model.txt"), original);
  else await assert.rejects(fs.stat("/moved/default_model.txt"), { code: "ENOENT" });
});
