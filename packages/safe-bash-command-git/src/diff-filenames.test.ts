import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Recorded native Git 2.56.1 output; no native subprocesses in these tests.
const cases = [
  { name: "space name.txt", queries: [
    {"args": ["diff"], "stdout": "diff --git a/space name.txt b/space name.txt\nindex 3367afd..3e75765 100644\n--- a/space name.txt\t\n+++ b/space name.txt\t\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["-c", "core.quotePath=false", "diff"], "stdout": "diff --git a/space name.txt b/space name.txt\nindex 3367afd..3e75765 100644\n--- a/space name.txt\t\n+++ b/space name.txt\t\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["diff", "--name-only"], "stdout": "space name.txt\n"},
    {"args": ["diff", "--name-status"], "stdout": "M\tspace name.txt\n"},
    {"args": ["diff", "--numstat"], "stdout": "1\t1\tspace name.txt\n"},
  ] },
  { name: "tab\tname.txt", queries: [
    {"args": ["diff"], "stdout": "diff --git \"a/tab\\tname.txt\" \"b/tab\\tname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/tab\\tname.txt\"\n+++ \"b/tab\\tname.txt\"\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["-c", "core.quotePath=false", "diff"], "stdout": "diff --git \"a/tab\\tname.txt\" \"b/tab\\tname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/tab\\tname.txt\"\n+++ \"b/tab\\tname.txt\"\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["diff", "--name-only"], "stdout": "\"tab\\tname.txt\"\n"},
    {"args": ["diff", "--name-status"], "stdout": "M\t\"tab\\tname.txt\"\n"},
    {"args": ["diff", "--numstat"], "stdout": "1\t1\t\"tab\\tname.txt\"\n"},
  ] },
  { name: "line\nname.txt", queries: [
    {"args": ["diff"], "stdout": "diff --git \"a/line\\nname.txt\" \"b/line\\nname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/line\\nname.txt\"\n+++ \"b/line\\nname.txt\"\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["-c", "core.quotePath=false", "diff"], "stdout": "diff --git \"a/line\\nname.txt\" \"b/line\\nname.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/line\\nname.txt\"\n+++ \"b/line\\nname.txt\"\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["diff", "--name-only"], "stdout": "\"line\\nname.txt\"\n"},
    {"args": ["diff", "--name-status"], "stdout": "M\t\"line\\nname.txt\"\n"},
    {"args": ["diff", "--numstat"], "stdout": "1\t1\t\"line\\nname.txt\"\n"},
  ] },
  { name: "café.txt", queries: [
    {"args": ["diff"], "stdout": "diff --git \"a/caf\\303\\251.txt\" \"b/caf\\303\\251.txt\"\nindex 3367afd..3e75765 100644\n--- \"a/caf\\303\\251.txt\"\n+++ \"b/caf\\303\\251.txt\"\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["-c", "core.quotePath=false", "diff"], "stdout": "diff --git a/café.txt b/café.txt\nindex 3367afd..3e75765 100644\n--- a/café.txt\n+++ b/café.txt\n@@ -1 +1 @@\n-old\n+new\n"},
    {"args": ["diff", "--name-only"], "stdout": "\"caf\\303\\251.txt\"\n"},
    {"args": ["diff", "--name-status"], "stdout": "M\t\"caf\\303\\251.txt\"\n"},
    {"args": ["diff", "--numstat"], "stdout": "1\t1\t\"caf\\303\\251.txt\"\n"},
  ] },
];

for (const { name, queries } of cases) {
  test(`diff quotes filename ${JSON.stringify(name)} through the published engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        return result.stdout;
      };
      await ok(['init', '-b', 'main']);
      await writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode('old\n'));
      await ok(['add', '.']);
      await ok(['commit', '-m', 'base']);
      await writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode('new\n'));
      for (const { args, stdout } of queries) {
        await ok(['config', 'core.quotePath', 'true']);
        assert.equal(await ok(args), stdout, args.join(' '));
      }
    } finally {
      await fs.destroy();
    }
  });
}
