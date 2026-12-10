import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell, cloudflareWorkerLimits } from "../../src/shell/index.js";
import { htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { convert } from "./html-to-markdown/helpers.js";
import { Budget } from "safe-bash-command-html-to-markdown/budget";
import { Parser } from "safe-bash-command-html-to-markdown/parser";
import { settings } from "safe-bash-command-html-to-markdown/options";
import { toByteSource } from "safe-bash-contracts";

for (const route of ["stdin", "file", "pipeline", "substitution"] as const) {
  test(`HTML ${route} enforces the Shell input ceiling at its exact byte boundary`, async t => {
    const html = "<p>é</p>", bytes = new TextEncoder().encode(html);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.html", bytes);
    for (const maxInputBytes of [bytes.length, bytes.length - 1]) {
      const shell = new Shell({ fs: fs, limits: { maxInputBytes } }).use(agentCommands());
      t.after(() => shell.dispose());
      const command = route === "stdin" ? "html-to-markdown"
        : route === "file" ? "html-to-markdown /input.html"
        : route === "pipeline" ? `printf '%s' '${html}' | html-to-markdown`
        : 'value=$(html-to-markdown /input.html) && printf "%s" "$value"';
      const execution = shell.exec(command, route === "stdin" ? { stdin: toByteSource(bytes) } : {});
      if (maxInputBytes === bytes.length) {
        const result = await execution;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, route === "substitution" ? "é" : "é\n");
        assert.equal(result.stderr, "");
      } else {
        await assert.rejects(execution, { name: "ShellLimitError", message: "Shell limit exceeded: maxInputBytes" });
      }
    }
  });
}

for (const plugin of [htmlToMarkdownCommands, agentCommands]) {
  test(`Worker ${plugin.name} bounds large zero-output trees despite a small output cap`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/empty.html", Buffer.from("<p></p>".repeat(120_000)));
    const shell = new Shell({ fs: fs, limits: { ...cloudflareWorkerLimits, maxOutputBytes: 1024 } }).use(plugin());
    t.after(() => shell.dispose());
    const result = await shell.exec("html-to-markdown /empty.html");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /nodes limit exceeded/);
  });
}

test("node accounting rejects before retaining the next element or text node", async () => {
  const { context } = await convert("");
  for (const extra of ["<p>", "text"]) {
    const budget = new Budget(context, settings({ limits: { maxNodes: 2 } }));
    const parser = new Parser(budget);
    await parser.feed("<p></p><p></p>");
    await assert.rejects(async () => { await parser.feed(extra); await parser.finish(); }, /nodes limit exceeded/);
    assert.equal(parser.root.children.length, 2);
    assert.equal(budget.nodes, 2);
  }
});

test("Worker ceilings cannot be raised by registration and ordinary HTML still converts", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", Buffer.from("<div>".repeat(65)));
  const shell = new Shell({ fs: fs, limits: cloudflareWorkerLimits }).use(htmlToMarkdownCommands({ limits: { maxDepth: Infinity } }));
  t.after(() => shell.dispose());
  const rejected = await shell.exec("html-to-markdown /input.html");
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /depth limit exceeded/);
  await writeFuseFile(fs, "/input.html", Buffer.from("<h1>Hello</h1><p>World</p>"));
  assert.equal((await shell.exec("html-to-markdown /input.html")).stdout, "# Hello\n\nWorld\n");
});

test("invocation profiles preserve tighter registration ceilings", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", Buffer.from("<p></p>".repeat(3)));
  const shell = new Shell({ fs: fs, limits: cloudflareWorkerLimits }).use(htmlToMarkdownCommands({ limits: { maxNodes: 2 } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("html-to-markdown /input.html", { limits: { commandLimits: { htmlToMarkdown: { maxTokens: 100 } } } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /nodes limit exceeded/);
});

test("Worker token ceiling bounds zero-output comments", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", Buffer.from("<!--x-->".repeat(30_001)));
  const shell = new Shell({ fs: fs, limits: cloudflareWorkerLimits }).use(htmlToMarkdownCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("html-to-markdown /input.html");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /tokens limit exceeded/);
});
