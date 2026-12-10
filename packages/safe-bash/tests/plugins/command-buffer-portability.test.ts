import { mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { networkCommands } from "../../src/commands/network/public.js";
import { toByteSource } from "../../src/contracts/index.js";
import { Shell, createMemoryFuseFileSystem, agentCommands, createAgentCommands } from "../../src/index.js";

test("command families preserve results without the global Buffer", async () => {
  new Request("https://example.test");
  const scripts = [
    "jq -r .name /data.json", "diff -u /a /b", "stat -c %s /a", "mktemp -u /tmp/item.XXXXXX",
    "file /a", "column -t /a", "du --apparent-size /a", "expr 1 + 2", "nl /a", "seq 1 3",
    "tac /a", "sed 's/hello/hi/' /a", "awk '{print $1}' /a", "rg hello /a", "grep hello /a",
    "date -u -d 2020-01-01 +%Y", "printenv HOME", "split -l 1 /a /part", "tree /", "cut -c 1-3 /a",
    "tar -cf /out.tar /a && tar -tf /out.tar", "zip -q /out.zip /a && unzip -l /out.zip",
    "printf 'é\\n' | sort | uniq | wc -c", "printf 'a b\\na c\\n' | cut -d ' ' -f 2",
    "find / -type f", "printf abc | tr a-z A-Z", "printf abc | xargs echo",
    "printf 'é stop later\\n' | xargs -P 2 -E stop echo",
    "printf 'x,y\\n1,2\\n' | xan count", "printf '<p>Hello</p>' | html-to-markdown",
    "curl -sS -u é:pw https://example.test/data", "wget -q -O - https://example.test/data",
    "printf '%s' '--- /a\n+++ /a\n@@ -1,2 +1,2 @@\n-hello é\n+hi é\n world\n' | patch /a && cat /a",
    "printf '%s' '*** Begin Patch\n*** Add File: /added\n+added é\n*** End Patch\n' | apply_patch && cat /added",
  ];
  const execute = async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tmp", { recursive: true });
    for (const [path, text] of [["/a", "hello é\nworld\n"], ["/b", "hello é\nthere\n"], ["/data.json", '{"name":"é"}']]) {
      await writeFuseFile(fs, path!, new TextEncoder().encode(text!));
      await setattrFusePath(fs, path!, {atimeNs:BigInt(0)*1000000n,mtimeNs:BigInt(Date.UTC(2020, 0, 1))*1000000n});
    }
    const shell = new Shell({ fs: fs, env: { HOME: "/home" } }).use(agentCommands()).use(networkCommands({
      authorize: () => true,
      transport: async () => ({ status: 200, statusText: "OK", headers: [], body: toByteSource(Uint8Array.of(0, 255, 65)), async dispose() {} }),
    }));
    try {
      const results = [];
      for (const script of scripts) {
        const result = await shell.exec(script);
        assert.equal(result.exitCode, script.startsWith("diff ") ? 1 : 0, `${script}: ${result.stderr}`);
        results.push({ script, exitCode: result.exitCode, stdout: script.startsWith("mktemp") ? "" : result.stdout, stdoutBytes: script.startsWith("mktemp") ? new Uint8Array() : result.stdoutBytes, stderr: result.stderr });
      }
      for (const command of createAgentCommands()) {
        const result = await shell.exec(`${command.name} --help`);
        assert.ok(!result.stderr.includes("internal error"), `${command.name} --help: ${result.stderr}`);
        // Some commands (including ssh-keygen) do not implement --help and
        // produce random data. Compare dispatch outcomes here; the explicit
        // command cases above compare output bytes.
        results.push({ script: `${command.name} --help`, exitCode: result.exitCode, stderr: result.stderr });
      }
      return results;
    } finally { await shell.dispose(); }
  };
  const expected = await execute();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  Reflect.deleteProperty(globalThis, "Buffer");
  try { assert.deepEqual(await execute(), expected); assert.equal(globalThis.Buffer, undefined); }
  finally { Object.defineProperty(globalThis, "Buffer", descriptor); }
});

test("symlink stat substitutions preserve the filesystem budget without Buffer", async () => {
  const execute = async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/é", new TextEncoder().encode("abc"));
    await symlinkFusePath(fs, "/é", "/link");
    const shell = new Shell({ fs: fs, limits: { maxFileSystemOperations: 2000 } }).use(agentCommands());
    try { return await shell.exec('for ((i=0;i<600;i++)); do x=$(stat -c %s /link); done; printf "%s" "$x"'); }
    finally { await shell.dispose(); }
  };
  const expected = await execute();
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.equal(expected.stdout, "3");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  Reflect.deleteProperty(globalThis, "Buffer");
  try { assert.deepEqual(await execute(), expected); }
  finally { Object.defineProperty(globalThis, "Buffer", descriptor); }
});
