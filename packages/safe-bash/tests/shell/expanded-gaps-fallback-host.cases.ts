import { readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, ShellLimitError, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
for (const [name, bytes, mode, status] of [
  ["nonexecutable", Buffer.from("printf bad"), 0o644, 126],
  ["binary", Buffer.from([0, 255]), 0o755, 126],
  ["invalid-utf8", Buffer.from([255]), 0o755, 126],
] as const) test(`fallback safety ${name}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/script", bytes, { mode });
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try { const result = await shell.exec("/script"); assert.equal(result.exitCode, status); assert.equal(result.stdout, ""); }
  finally { await shell.dispose(); }
});
test("fallback preserves completed file effects before later syntax errors", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/script", Buffer.from("printf bad > /effect\nif"), { mode: 0o755 });
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("/script");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /syntax error/u);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/effect")), "bad");
  }
  finally { await shell.dispose(); }
});
test("fallback symlinks preserve argv and parent cursor", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/script", Buffer.from("cat"), { mode: 0o755 }); await symlinkFusePath(fs, "/script", "/link");
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try { const result = await shell.exec("read -r prefix; /link", { stdin: Uint8Array.from([97, 10, 0, 255]) }); assert.deepEqual(result.stdoutBytes, Uint8Array.from([0, 255])); }
  finally { await shell.dispose(); }
});
test("fallback shares recursive depth budget", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/script", Buffer.from("/script"), { mode: 0o755 });
  const shell = new Shell({ fs: fs });
  try { await assert.rejects(shell.exec("/script", { limits: { maxSubstitutionDepth: 3 } }), error => error instanceof ShellLimitError && error.limit === "maxSubstitutionDepth"); }
  finally { await shell.dispose(); }
});
