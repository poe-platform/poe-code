import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLlmCommand } from "./command.js";
import { createLlmInputBudget } from "./input-budget.js";
import { createLlmTemplateStore, evaluateLlmTemplate } from "./templates.js";
import type { LlmInputSource, LlmRequest, LlmSourceRequest } from "./types.js";

// Expected strings follow llm 0.27.1's yaml.safe_load and Python interpolation.
const cases = [
  {
    name: "inherited variables",
    body: "base: &base {tone: brief, width: 20}\n  <<: *base",
    expression: "$tone|$width",
    expected: "brief|20",
  },
  {
    name: "nested explicit override",
    body: "base: &base {tone: brief, width: 20}\n  value: {<<: *base, tone: detailed, format: bullets}",
    expression: "$value",
    expected: "{'tone': 'detailed', 'width': 20, 'format': 'bullets'}",
  },
  {
    name: "sequence variables and explicit override before merge",
    body: "first: &first {tone: brief, width: 20.0}\n  second: &second {tone: detailed, width: 40, format: bullets}\n  tone: explicit\n  <<: [*first, *second]",
    expression: "$tone|$width|$format",
    expected: "explicit|20.0|bullets",
  },
  {
    name: "nested sequence precedence, order, and float types",
    body: "first: &first {tone: brief, width: 20.0, '2': -0.0}\n  second: &second {format: bullets, tone: detailed, '1': 1.0}\n  value: {extra: last, <<: [*first, *second], tone: explicit}",
    expression: "$value",
    expected: "{'format': 'bullets', 'tone': 'explicit', '1': 1.0, 'width': 20.0, '2': -0.0, 'extra': 'last'}",
  },
  {
    name: "recursive merges and ordinary aliases",
    body: "base: &base {width: 20.0}\n  middle: &middle {<<: *base, tone: brief}\n  value: [{<<: *middle, tone: detailed}, *middle]",
    expression: "$value",
    expected: "[{'width': 20.0, 'tone': 'detailed'}, {'width': 20.0, 'tone': 'brief'}]",
  },
  {
    name: "quoted literal merge key",
    body: "base: &base {width: 20.0}\n  value: {'<<': *base, tone: brief}",
    expression: "$value",
    expected: "{'<<': {'width': 20.0}, 'tone': 'brief'}",
  },
];

for (const source of [false, true]) for (const remote of [false, true]) for (const fixture of cases) {
  test(`YAML ${fixture.name}, source=${source}, remote=${remote}`, async () => {
    const text = `prompt: '${fixture.expression} $input'\nsystem: '${fixture.expression}'\ndefaults:\n  ${fixture.body}\n`;
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/template.yaml", new TextEncoder().encode(text));
    const fetch: typeof globalThis.fetch = async () => new Response(text);
    const name = remote ? "https://fixture.test/template" : "/template.yaml";
    const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal, fetch };
    const value = await createLlmTemplateStore(context, { maxRemoteBytes: 4096 }).load(name);
    const expected = { prompt: fixture.expected + " question", system: fixture.expected };
    assert.deepEqual(evaluateLlmTemplate(value, "question", {}), expected);
    const budget = createLlmInputBudget({ maxBufferedInputBytes: 4 });
    assert.throws(() => evaluateLlmTemplate(value, "question", {}, budget.admitText), { code: "EFBIG" });

    let stdout = "", stderr = "", live = 0;
    const calls: { prompt: string; system: string }[] = [];
    const read = async (input: string | LlmInputSource | undefined): Promise<string> => {
      if (typeof input === "string") return input;
      let result = "";
      if (input) for await (const bytes of input.bytes) result += new TextDecoder().decode(bytes);
      return result;
    };
    const complete = async function* (request: LlmRequest | LlmSourceRequest) {
      calls.push({ prompt: await read(request.prompt), system: await read(request.system) });
      yield "OK";
    };
    const command = createLlmCommand({ defaultModel: "fixture", providers: [{
      name: "fixture", models: [{ id: "fixture", inputSources: source }],
      complete: source ? () => { throw new Error("Expected source provider"); } : complete,
      ...(source ? { completeSources: complete } : {}),
    }] });
    for (const override of [false, true]) {
      const params = override ? fixture.expression.split("|").flatMap(name => ["-p", name.slice(1), "override"]) : [];
      const result = await command.execute({
        ...context, command: "llm", args: ["-t", name, "--no-log", "question", ...params], stdin: toByteSource(""),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(live, 0);
    }
    const overridden = fixture.expression.split("|").map(() => "override").join("|");
    assert.deepEqual(calls, [expected, { prompt: overridden + " question", system: overridden }]);
    assert.equal(stdout, "OK\nOK\n");
    assert.equal(stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/template.yaml")), text);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["template.yaml"]);
  });
}
