import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry, writeText } from "../../src/contracts/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { Shell as NodeShell, agentCommands } from "../../src/node.js";
import { fixture } from "./helpers.js";
import { textProgramCommands } from "../../src/commands/text-programs/index.js";
import { ShellInput } from "../../src/shell/input.js";
import { signalSink } from "../../src/shell/runtime.js";

test("pipeline closes its writer when input cleanup settles asynchronously", async t => {
  const close = ShellInput.prototype.close;
  t.mock.method(ShellInput.prototype, "close", async function (this: ShellInput) {
    await close.call(this);
  });
  const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("uniq | uniq -c", {
    stdin: "a\na\nb\n", signal: AbortSignal.timeout(1000),
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "      1 a\n      1 b\n");
  assert.equal(result.stderr, "");
});

for (const [command, stdin, expected] of [
  ["sort | uniq", "b\na\na\n", "a\nb\n"],
  ["uniq | uniq -c", "a\na\nb\n", "      1 a\n      1 b\n"],
  ["sort | wc -l", "hello\nworld\n", "2\n"],
  ["uniq | wc -l", "hello\nworld\n", "2\n"],
  ["uniq | uniq -i | uniq -c", "a\na\nA\nb\nb\nB\n", "      1 a\n      1 b\n"],
] as const) {
  test(`explicit stdin closes every stage of ${command}`, async t => {
    const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(command, { stdin, signal: AbortSignal.timeout(1000) });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

for (const [description, files] of [
  ["nested directories", { "/dir/nested/a.ts": "x\n", "/dir/b.ts": "y\n" }],
  ["unsorted entries", { "/dir/z.ts": "x\n", "/dir/a.ts": "y\n" }],
] as const) {
  test(`find pipelines retain asynchronous stage contexts with ${description}`, async t => {
    const shell = new Shell({ fs: (await fixture(files)) }).use(standardCommands());
    t.after(() => shell.dispose());
    for (const source of [
      'find /dir -name "*.ts" | wc -l',
      'find /dir -name "*.ts" | sort | wc -l',
      'printf ignored | find /dir -name "*.ts" | wc -l',
    ]) {
      const result = await shell.exec(source, { signal: AbortSignal.timeout(1000) });
      assert.equal(result.stdout, "2\n", source);
      assert.equal(result.stderr, "", source);
      assert.equal(result.exitCode, 0, source);
    }
  });
}

for (const [prefix, status] of [["", 0], ["set -o pipefail; ", 1], ["! ", 1], ["set -o pipefail; ! ", 0]] as const) {
  test(`find pipeline failure preserves diagnostics and downstream stages: ${prefix || "default"}`, async t => {
    const shell = new Shell({ fs: (await fixture()) }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`${prefix}find /missing -name "*.ts" | sort | wc -l`, {
      signal: AbortSignal.timeout(1000),
    });
    assert.equal(result.stdout, "0\n");
    assert.ok(result.stderr.includes("/missing"));
    assert.equal(result.exitCode, status);
  });
}

test("standard tools compose in a filtering, transforming, sorting and tee pipeline", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  const result = await shell.exec("printf '%s\\n' keep:pear skip:bad keep:apple keep:pear keep:kiwi | grep '^keep:' | cut -d : -f 2 | tr 'a-z' 'A-Z' | sort | uniq | tee result.txt | wc -l");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/result.txt")), "APPLE\nKIWI\nPEAR\n");
});

test("filesystem tools combine with find -print0 and xargs without reparsing filenames", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  const result = await shell.exec("mkdir -p data; printf 'alpha\\nbeta\\n' >'data/a;literal.txt'; cp 'data/a;literal.txt' 'data/b file.txt'; find data -type f -name '*.txt' -print0 | xargs -0 -n 1 cat | sort | uniq -c");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "      2 alpha\n      2 beta\n");
  assert.equal(result.stderr, "");
});

test("xargs and env invoke registered commands while retaining literal argv and isolated environment", async () => {
  const fs = await fixture();
  const visited: string[] = [];
  const commands = new CommandRegistry([{ name: "report", async execute(context) {
    await writeText(context.stdout, `${context.env.VALUE}|${context.args[0]}\n`);
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs: fs, commands, cwd: "/work", env: { VALUE: "parent" } }).use(standardCommands());
  shell.use(async (context, next) => { visited.push(context.command); return next(); });
  const result = await shell.exec("printf 'literal;*\\n' | xargs -I '{}' env VALUE=child report '{}'; printf '%s\\n' \"$VALUE\"");
  assert.equal(result.stdout, "child|literal;*\nparent\n");
  assert.equal(result.exitCode, 0);
  assert(visited.includes("env"));
  assert(visited.includes("report"));
  for (const source of ["hidden() { printf unexpected; }; env hidden", "hidden() { printf unexpected; }; printf argument | xargs hidden"]) {
    const refused = await shell.exec(source);
    assert.notEqual(refused.exitCode, 0);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /hidden: command not found/u);
  }
  await shell.dispose();
});

test("find -exec passes command option-looking arguments literally through the shell hook", async () => {
  const fs = await fixture({ "some file": "x" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  const result = await shell.exec("find . -type f -exec printf '%s|%s\\n' -maxdepth '{}' ';'");
  assert.equal(result.stdout, "-maxdepth|./some file\n");
  assert.equal(result.exitCode, 0);
});

test("pipeline bytes stay binary and sequential commands do not replay stdin", async () => {
  const fs = await fixture({ first: "file\n" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  const binary = await shell.exec("printf '%b' '\\000\\0377\\n' | tee bytes | head -c 2");
  assert.deepEqual(binary.stdoutBytes, Uint8Array.of(0, 255));
  assert.equal(binary.exitCode, 0);
  const shared = await shell.exec("cat <first; cat; cat", { stdin: "parent\n" });
  assert.equal(shared.stdout, "file\nparent\n");
});

test("recursive tool invocation shares shell command limits", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  await assert.rejects(shell.exec("printf 'one two three' | xargs -n 1 echo", { limits: { maxCommands: 3 } }), error => error instanceof ShellLimitError);
});

for (const [program, stdout] of [["-n p", "manifest row\n"], ["'s/manifest/record/g'", "record row\n"]])
for (const finite of [false, true]) test(`public agentCommands close sed ${program} after head with ${finite ? "finite" : "default"} limits`, async t => {
  const fs = await fixture({ input: "manifest row\n".repeat(20000) });
  const shell = new NodeShell({ fs, cwd: "/work" })
    .use(agentCommands(finite ? { text: { maxSteps: 1000000, maxBufferBytes: 1048576 } } : {}));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`sed ${program} input | head -n 1`, finite ? {
    limits: { maxOutputBytes: 1048576, maxDescriptorReadBytes: 1048576,
      maxPipelineBytes: 1048576, maxCommands: 10, maxCpuMs: 10000, maxWallClockMs: 10000 },
  } : {});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

test("sed pipeline output remains owned across buffer flushes before the consumer reads", async t => {
  const input = "alpha beta\n".repeat(7000);
  const fs = await fixture({ input });
  let complete!: () => void;
  const completed = new Promise<void>(resolve => { complete = resolve; });
  const commands = new CommandRegistry([{ name: "delayed", async execute(context) {
    await completed;
    for await (const chunk of context.stdin) await context.stdout.write(chunk);
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs: fs, commands, cwd: "/work", limits: { pipeHighWaterMark: 128 * 1024 } })
    .use(standardCommands()).use(textProgramCommands());
  t.after(() => shell.dispose());
  shell.use(async (context, next) => {
    if (context.command !== "sed") return next();
    try { return await next(); } finally { complete(); }
  });
  const result = await shell.exec("sed 's/a/A/g' input | delayed");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, input.replaceAll("a", "A"));
});

test("signal wrappers preserve pipe classification, writes and cancellation", async () => {
  const chunks: Uint8Array[] = [];
  const sink = { isPipeStage: true, async write(chunk: Uint8Array) { chunks.push(chunk); } };
  const controller = new AbortController();
  const wrapped = signalSink(signalSink(sink, new AbortController().signal), controller.signal);
  assert.equal((wrapped as { isPipeStage?: boolean }).isPipeStage, true);
  const bytes = new Uint8Array([0, 128, 255]);
  await wrapped.write(bytes);
  assert.deepEqual(chunks, [bytes]);
  const reason = new Error("cancelled pipe writer");
  controller.abort(reason);
  await assert.rejects(wrapped.write(bytes), error => error === reason);
  assert.equal(chunks.length, 1);
  const ordinary = signalSink({ async write() {} }, new AbortController().signal);
  assert.equal((ordinary as { isPipeStage?: boolean }).isPipeStage, undefined);
});
