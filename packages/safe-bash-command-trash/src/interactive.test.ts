import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTrashCommand, type TrashLimits } from "./index.js";

async function run(args: string[], input: string | CommandContext["stdin"], options: {
  limits?: Partial<TrashLimits>;
  controller?: AbortController;
  prompt?: () => void;
  name?: string;
} = {}) {
  let stdout = "", stderr = "";
  const puts: string[] = [];
  const result = await createTrashCommand({ limits: options.limits ?? {}, backend: {
    async put(path) { puts.push(path); },
    async list() { assert.fail("unexpected list"); },
    async restore() { assert.fail("unexpected restore"); },
  } }, options.name).execute({
    command: options.name ?? "trash-put", args, cwd: "/work", env: {}, fs: {} as CommandContext["fs"],
    stdin: typeof input === "string" ? toByteSource(input) : input,
    signal: (options.controller ?? new AbortController()).signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); options.prompt?.(); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, puts };
}

// Recorded trash-cli 0.24.5.26 behavior: yes moves the file; no succeeds without a put.
for (const flag of ["-i", "--interactive"]) {
  for (const answer of ["y\n", "n\n", "", "\n"]) test(`${flag} confirms each disposal: ${JSON.stringify(answer)}`, async () => {
    const result = await run([flag, "a"], answer);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "trash-put: trash 'a'? ");
    assert.deepEqual(result.puts, answer === "y\n" ? ["/work/a"] : []);
  });
}

test("interactive input keeps answers in the same chunk and across chunks", async () => {
  let prompts = 0;
  async function* input() {
    assert.equal(prompts, 1);
    yield new TextEncoder().encode("n\ny");
    assert.equal(prompts, 2);
    yield new TextEncoder().encode("es\r\ny\n");
  }
  const result = await run(["-i", "a", "b", "c", "d"], input(), { prompt() { prompts++; } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.puts, ["/work/b", "/work/c"]);
  assert.equal(prompts, 4);
});

test("interactive validates every option and operand before reading, prompting, or putting", async () => {
  const input = { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { assert.fail("unexpected input read"); } }; } };
  for (const args of [["-i", "a", "--bad"], ["-i"], ["-i", "a", ""], ["-i", "a", "b"]]) {
    const result = await run(args, input, { limits: { maxItems: 1 } });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.deepEqual(result.puts, []);
  }
});

test("interactive bounds prompts and answers before mutation", async () => {
  const prompt = await run(["-i", "a"], "y\n", { limits: { maxOutputBytes: 1 } });
  assert.equal(prompt.exitCode, 1);
  assert.deepEqual(prompt.puts, []);
  assert.equal(prompt.stdout, "");
  const answer = await run(["-i", "a"], "y".repeat(41), { limits: { maxOutputBytes: 40 } });
  assert.equal(answer.exitCode, 1);
  assert.ok(answer.stderr.includes("input limit"));
  assert.deepEqual(answer.puts, []);
  const cumulative = await run(["-i", "a", "b"], "n\ny\n", { limits: { maxOutputBytes: 30 } });
  assert.equal(cumulative.exitCode, 1);
  assert.deepEqual(cumulative.puts, []);
});

test("interactive cancels after prompting and closes the input iterator", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let closed = false;
  async function* input() {
    try { yield new TextEncoder().encode("y\n"); controller.abort(reason); yield new Uint8Array(); }
    finally { closed = true; }
  }
  await assert.rejects(run(["-i", "a", "b"], input(), { controller }), error => error === reason);
  assert.equal(closed, true);
  const afterPrompt = new AbortController();
  await assert.rejects(run(["-i", "a"], "y\n", {
    controller: afterPrompt, prompt() { afterPrompt.abort(reason); },
  }), error => error === reason);
});

test("trash alias supports grouped interactive options and -- paths", async () => {
  const result = await run(["-fi", "--", "-a"], "y\n", { name: "trash" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "trash: trash '-a'? ");
  assert.deepEqual(result.puts, ["/work/-a"]);
});
