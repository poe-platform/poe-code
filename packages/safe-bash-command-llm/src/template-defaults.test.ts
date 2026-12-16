import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLlmCommand } from "./command.js";
import { evaluateLlmTemplate } from "./templates.js";
import { createLlmInputBudget } from "./input-budget.js";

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
