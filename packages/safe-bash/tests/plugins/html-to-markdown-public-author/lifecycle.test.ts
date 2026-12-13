import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell, agentCommands, createAgentCommands, createMemoryFuseFileSystem, createHtmlToMarkdownCommand, htmlToMarkdownCommands, networkCommands, type HttpRequest } from "../../../src/index.js";
import { byteChunks } from "../../commands/html-to-markdown/helpers.js";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function deadline<Value>(promise: Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("author observation deadline exceeded")), 3000); })]); }
  finally { clearTimeout(timer); }
}

for (const headers of [false, true]) test(`cooperative curl input closes before HTML's first write; required headers=${headers}`, async () => {
  const started = deferred<void>(); const caller = new AbortController();
  let request: HttpRequest | undefined, reads = 0, returns = 0, disposed = 0, active = 0;
  const authorized: string[] = [];
  const fs = createMemoryFuseFileSystem(); const shell = new Shell({ fs: fs }).use(agentCommands()).use(networkCommands({
    authorize: context => { authorized.push(context.url); return context.url === "https://page.test/document"; },
    transport: async incoming => {
      request = incoming;
      const pending = deferred<IteratorResult<Uint8Array>>();
      incoming.signal.addEventListener("abort", () => pending.resolve({ done: true, value: undefined }), { once: true });
      return { status: 200, statusText: "OK", headers: [["content-type", "text/html"]], body: { [Symbol.asyncIterator]() { return {
        async next() { reads++; active++; started.resolve(); try { return await pending.promise; } finally { active--; } },
        async return() { returns++; pending.resolve({ done: true, value: undefined }); return { done: true, value: undefined }; },
      }; } }, async dispose() { disposed++; pending.resolve({ done: true, value: undefined }); } };
    },
  }));
  const head = createAgentCommands().find(command => command.name === "head")!;
  await shell.exec(":");
  shell.register({ name: "head", async execute(context) { await started.promise; return head.execute(context); } }, { replace: true });
  try {
    const result = await deadline(shell.exec(`curl ${headers ? "-D /headers " : ""}https://page.test/document | html-to-markdown | head -n 0`, { signal: caller.signal }));
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    assert.deepEqual(authorized, ["https://page.test/document"]); assert.equal(reads, 1); assert.equal(active, 0);
    assert.equal(returns, 1); assert.equal(disposed, 1); assert.equal(request?.signal.aborted, !headers); assert.equal(caller.signal.aborted, false);
    if (headers) assert.match(Buffer.from(await readFuseFile(fs, "/headers")).toString(), /content-type: text\/html/iu);
  } finally { caller.abort(new Error("author fixture cleanup")); await shell.dispose(); }
});

test("fake-authorized curl to HTML conversion and required redirected output", async () => {
  const fs = createMemoryFuseFileSystem(), caller = new AbortController(); let disposed = 0;
  const shell = new Shell({ fs: fs }).use(agentCommands()).use(networkCommands({
    authorize: context => context.url === "https://page.test/document",
    transport: async () => ({ status: 200, statusText: "OK", headers: [], body: byteChunks("<h1>Keep</h1><p>body</p>"), async dispose() { disposed++; } }),
  }));
  try {
    const result = await deadline(shell.exec("curl https://page.test/document | html-to-markdown > /doc.md | head -n 0", { signal: caller.signal }));
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/doc.md")).toString(), "# Keep\n\nbody\n");
    assert.equal(disposed, 1); assert.equal(caller.signal.aborted, false);
  } finally { caller.abort(new Error("author fixture cleanup")); await shell.dispose(); }
});

test("standalone plugin and aggregate preserve limits, collision preflight and replacement", async () => {
  const fs = createMemoryFuseFileSystem(); const shell = new Shell({ fs: fs }).use(htmlToMarkdownCommands());
  try {
    shell.use(agentCommands());
    await assert.rejects(shell.exec(":"), /already registered/u);
    assert.equal(shell.commands.has("echo"), false);
  } finally { await shell.dispose(); }
  const replacing = new Shell({ fs: fs }).use(htmlToMarkdownCommands()).use(agentCommands({ replace: true, htmlToMarkdown: { limits: { maxInputBytes: 4 } } }));
  try {
    const result = await replacing.exec("html-to-markdown", { stdin: "too long" });
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /input limit exceeded/u);
    assert.equal(replacing.commands.has("curl"), false); assert.equal(replacing.commands.has("safejs"), false);
    assert.equal(replacing.commands.has("du"), true); assert.equal(replacing.commands.has("expr"), true);
    assert.equal(createHtmlToMarkdownCommand().name, "html-to-markdown");
  } finally { await replacing.dispose(); }
});
