import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { agentCommands } from "../../src/plugins/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const script of [
  "printf 'a b\\n' | xargs -I {} | od -c",
  "printf 'x\\ny\\n' | xargs -I{} | wc -l",
]) test(`xargs replacement without a command runs empty echo: ${script}`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const result = await shell.exec(script);
    assert.equal(result.stdout, script.endsWith("od -c") ? "0000000  \\n\n0000001\n" : "2\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    for (const option of ["-I {}", "-I{}"]) {
      const direct = await shell.exec(`xargs ${option}`, { stdin: "a b\nx\n" });
      assert.equal(direct.stdout, "\n\n");
      assert.equal(direct.exitCode, 0);
    }
  } finally { await shell.dispose(); }
});

for (const fixture of [
  { option: "", stdin: "a\n'bad", stdout: "[a]" },
  { option: "", stdin: 'a\n"bad', stdout: "[a]" },
  { option: "", stdin: "a b'bad\nignored", stdout: "[a]" },
  { option: "", stdin: 'a b"bad\nignored', stdout: "[a]" },
  { option: "", stdin: "'bad", stdout: "" },
  { option: "-r", stdin: '"bad', stdout: "" },
  { option: "-L1", stdin: "a\n'bad", stdout: "[a]" },
  { option: "-L2", stdin: "a\n'bad", stdout: "" },
  { option: "-L1", stdin: 'a b\nc "bad', stdout: "[a][b]" },
  { option: "-L2", stdin: 'a b\nc "bad', stdout: "" },
  { option: "-x", stdin: 'a "bad', stdout: "" },
  { option: "-x -n4", stdin: 'a "bad', stdout: "" },
  { option: "-L1 -n4", stdin: 'a "bad', stdout: "[a]" },
  { option: "-n4 -L1", stdin: 'a "bad', stdout: "" },
  { option: "-n2", stdin: "a b c 'bad", stdout: "[a][b][c]" },
  { option: "-I{}", stdin: "a\nb 'bad", stdout: "[a]", argument: "{}" },
  { option: "-I{}", stdin: "a 'bad", stdout: "", argument: "{}" },
]) test(`xargs handles batches before an unmatched quote: ${JSON.stringify(fixture)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode(fixture.stdin));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const command = `xargs ${fixture.option} printf '[%s]' ${fixture.argument ?? ""}`;
    for (const script of [command, `${command} < /input`, `cat /input | ${command}`, `xargs -a /input ${fixture.option} printf '[%s]' ${fixture.argument ?? ""}`]) {
      const result = await shell.exec(script, { stdin: fixture.stdin });
      assert.equal(result.stdout, fixture.stdout, script);
      assert.equal(result.exitCode, 1, script);
      assert.equal(result.stderr, "xargs: unmatched quote in input\n", script);
    }
    const substitution = await shell.exec(`result=$(${command} < /input); status=$?; printf '%s:%s' "$status" "$result"`);
    assert.equal(substitution.stdout, `1:${fixture.stdout}`);
    assert.equal(substitution.stderr, "xargs: unmatched quote in input\n");
  } finally { await shell.dispose(); }
});

test("xargs preserves child failure status when flushing before an unmatched quote", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const result = await shell.exec("xargs false", { stdin: "a\n'bad" });
    assert.equal(result.exitCode, 123);
    assert.equal(result.stderr, "xargs: unmatched quote in input\n");
  } finally { await shell.dispose(); }
});

for (const option of ["--arg-file=input", "--arg-file input", "-a input", "-ainput"]) test(`xargs argument file ${option}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("a b\n"));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec(`xargs ${option} printf '<%s>\\n'`, { stdin: "ignored" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<a>\n<b>\n");
  } finally { await shell.dispose(); }
});

for (const fixture of [
  { option: "--max-lines=1", stdin: "a b\nc d\n", stdout: "[a][b]\n[c][d]\n" },
  { option: "-L 1", stdin: "\na b\n\nc d\n", stdout: "[a][b]\n[c][d]\n" },
  { option: "-L1", stdin: "a \nb\nc d\n", stdout: "[a][b]\n[c][d]\n" },
  { option: "-L1", stdin: "'a b' c\nd e\n", stdout: "[a b][c]\n[d][e]\n" },
  { option: "-L1", stdin: "a\t\nb\nc d\n", stdout: "[a][b]\n[c][d]\n" },
  { option: "-L2", stdin: "a\nb\nc\nd", stdout: "[a][b]\n[c][d]\n" },
  { option: "-0 -L2", stdin: "a\0b\0c\0d\0", stdout: "[a][b]\n[c][d]\n" },
]) test(`xargs line batches ${JSON.stringify(fixture)}`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const result = await shell.exec(`xargs ${fixture.option} printf '[%s][%s]\\n'`, { stdin: fixture.stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, fixture.stdout);
  } finally { await shell.dispose(); }
});

for (const args of ["-L0", "-L-1", "--max-lines=", "--max-lines=1.5", "--max-lines=9007199254740992", "--arg-file"]) test(`xargs rejects invalid option ${args}`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try { assert.equal((await shell.exec(`xargs ${args}`)).exitCode, 2); }
  finally { await shell.dispose(); }
});

test("xargs argument file leaves stdin available to the child", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array());
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("xargs -ainput cat", { stdin: "child input" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "child input");
  } finally { await shell.dispose(); }
});

test("xargs missing argument file reports a read failure", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const result = await shell.exec("xargs -amissing");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("missing"));
  } finally { await shell.dispose(); }
});

test("xargs refuses to split a line that exceeds its command size bound", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const result = await shell.exec("xargs -L1 -s12 echo", { stdin: "aaaa bbbb\n" });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
  } finally { await shell.dispose(); }
});

for (const fixture of [
  { options: "-I {} -n 1", input: "a\\nb\\n", expected: "item=a\nitem=b\n", utility: "echo item={}" },
  { options: "-n 1 -I {}", input: "a\\nb\\n", expected: "item=a\nitem=b\n", utility: "echo item={}" },
  { options: "-i", input: "a\\nb\\n", expected: "item=a\nitem=b\n", utility: "echo item={}" },
  { options: "--replace", input: "a\\nb\\n", expected: "item=a\nitem=b\n", utility: "echo item={}" },
  { options: "--replace=%", input: "a\\nb\\n", expected: "item=a\nitem=b\n", utility: "echo item=%" },
  { options: "-l1", input: "a b\\nc d\\n", expected: "a b\nc d\n", utility: "echo" },
  { options: "-l", input: "a b\\nc d\\n", expected: "a b\nc d\n", utility: "echo" },
  { options: "--max-lines", input: "a b\\nc d\\n", expected: "a b\nc d\n", utility: "echo" },
  { options: "-E END --eof", input: "a\\nEND\\nb\\n", expected: "a END b\n", utility: "echo" },
]) test(`xargs pipeline optional and combined options: ${fixture.options}`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const result = await shell.exec(`printf '${fixture.input}' | xargs ${fixture.options} ${fixture.utility}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, fixture.expected);
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
