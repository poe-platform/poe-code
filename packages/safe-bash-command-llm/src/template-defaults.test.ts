import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLlmCommand } from "./command.js";
import { createLlmTemplateStore, evaluateLlmTemplate } from "./templates.js";
import { createLlmInputBudget } from "./input-budget.js";
import type { LlmInputSource, LlmRequest, LlmSourceRequest } from "./types.js";
import fixtures from "./fixtures/template-defaults-0.27.1.json" with { type: "json" };

for (const source of [false, true]) for (const fixture of fixtures.cases) test(`recorded YAML default ${fixture.name}, source=${source}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/template.yaml", new TextEncoder().encode(fixture.yaml));
  let stdout = "", stderr = "", live = 0;
  const calls: string[] = [];
  const read = async (value: string | LlmInputSource): Promise<string> => {
    if (typeof value === "string") return value;
    let text = "";
    for await (const bytes of value.bytes) text += new TextDecoder().decode(bytes);
    return text;
  };
  const complete = async function* (request: LlmRequest | LlmSourceRequest) {
    calls.push(await read(request.prompt));
    yield "OK";
  };
  const command = createLlmCommand({ defaultModel: "fixture", providers: [{
    name: "fixture", models: [{ id: "fixture", inputSources: source }], complete,
    ...(source ? { completeSources: complete } : {}),
  }] });
  const result = await command.execute({
    command: "llm", args: ["-t", "/template.yaml", "--no-log", ...fixture.args],
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr, calls, live },
    { exitCode: 0, stdout: "OK\n", stderr: "", calls: [fixture.prompt], live: 0 });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/template.yaml")), fixture.yaml);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["template.yaml"]);
});

// Python string.Template uses str() for values and repr() for container members.
const yaml = `prompt: '$enabled | $disabled | $empty | $items | $mapping | $text | $input'
system: '$mapping'
defaults:
  enabled: true
  disabled: false
  empty: null
  items: [true, null, 3, hello]
  mapping: {flag: false, nested: [null, world]}
  text: unchanged
`;

for (const override of [false, true]) test(`YAML template defaults use Python strings with parameter override ${override}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/template.yaml", new TextEncoder().encode(yaml));
  let calls = 0, stdout = "", stderr = "";
  const command = createLlmCommand({
    defaultModel: "fixture",
    providers: [{ name: "fixture", models: [{ id: "fixture" }], async *complete(request) {
      calls++;
      assert.equal(request.system, "{'flag': False, 'nested': [None, 'world']}");
      yield request.prompt;
    } }],
  });
  const result = await command.execute({
    command: "llm", args: ["-t", "/template.yaml", "--no-log", ...(override ? ["-p", "enabled", "false"] : []), "question"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, `${override ? "false" : "True"} | False | None | [True, None, 3, 'hello'] | {'flag': False, 'nested': [None, 'world']} | unchanged | question\n`);
  assert.equal(stderr, "");
  assert.equal(calls, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/template.yaml")), yaml);
});

test("Python container expansion obeys the template materialization budget", () => {
  const budget = createLlmInputBudget({ maxBufferedInputBytes: 32 });
  assert.throws(() => evaluateLlmTemplate({
    name: "bounded", prompt: "$items$items$items", defaults: { items: [null, true] },
  }, "", {}, budget.admitText), { code: "EFBIG" });
  assert.ok(budget.totalBytes <= 32);
});

for (const remote of [false, true]) test(`YAML aliases retain types in prompt and system, remote=${remote}`, async () => {
  const text = `prompt: '$value $input'
system: '$value'
defaults:
  original: &original [1.0, -0.0, {'2': second, '1': first}]
  value: *original
`;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/template.yaml", new TextEncoder().encode(text));
  const store = createLlmTemplateStore({ fs, cwd: "/", env: {}, signal: new AbortController().signal,
    fetch: async () => new Response(text),
  }, { maxRemoteBytes: 1024 });
  const value = await store.load(remote ? "https://fixture.test/template" : "/template.yaml");
  const expected = "[1.0, -0.0, {'2': 'second', '1': 'first'}]";
  assert.deepEqual(evaluateLlmTemplate(value, "question", {}), { prompt: expected + " question", system: expected });
  assert.deepEqual(evaluateLlmTemplate(value, "question", { value: "override" }), { prompt: "override question", system: "override" });
  const budget = createLlmInputBudget({ maxBufferedInputBytes: 16 });
  assert.throws(() => evaluateLlmTemplate(value, "", {}, budget.admitText), { code: "EFBIG" });
  assert.ok(budget.totalBytes <= 16);
});

test("YAML default aliases retain cycle and expansion guards", async () => {
  const store = (text: string) => createLlmTemplateStore({
    fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
    fetch: async () => new Response(text),
  }, { maxRemoteBytes: 4096 });
  const value = await store("prompt: $value\ndefaults:\n  value: &cycle [*cycle]\n").load("https://fixture.test/template");
  assert.throws(() => evaluateLlmTemplate(value, "", {}), /Invalid template default/);
  await assert.rejects(() => store(`prompt: $value\ndefaults:\n  original: &original [1.0]\n  value: [${Array(101).fill("*original").join(", ")}]\n`).load("https://fixture.test/template"), /alias count/i);
});
