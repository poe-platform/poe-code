import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} base decoding rejects carriage returns unless garbage is ignored`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [command, encoded, expected] of [
      ["base64", "QQ==", "A"], ["base32", "IE======", "A"],
      ["basenc --base64", "QQ==", "A"], ["basenc --base64url", "QQ==", "A"],
      ["basenc --base32", "IE======", "A"], ["basenc --base32hex", "84======", "A"],
      ["basenc --base16", "41", "A"], ["basenc --base2msbf", "01000001", "A"],
      ["basenc --base2lsbf", "10000010", "A"], ["basenc --z85", "00000", "\0\0\0\0"],
    ]) for (const [suffix, flags, status] of [["\r", "-d", 1], ["\r", "-di", 0], ["\n", "-d", 0]]) {
      const result = await shell.exec(`printf '%s' '${encoded}${suffix}' | ${command} ${flags}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, expected, status ? `${command.split(" ")[0]}: invalid input\n` : ""], `${command} ${flags} ${JSON.stringify(suffix)}`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
