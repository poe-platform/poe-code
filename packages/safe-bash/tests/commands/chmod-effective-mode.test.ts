import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

for (const [source, expected] of [
  ["chmod -c g+s /file", ""],
  ["result=$(chmod -v g+s /file); printf '%s\\n' \"$result\"", "mode of '/file' retained as 0755 (rwxr-xr-x)\n"],
] as const) test(`bundled chmod reports dropped setgid through ${source}`, async t => {
  const owner = createMemoryFuseFileSystem();
  await writeFuseFile(owner, "/file", new Uint8Array(), { mode: 0o755 });
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
      return owner.setattr!(args[0], { ...args[1], mode: args[1].mode! & ~0o2000 }, args[2], args[3]);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs }).use(chmodCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
  assert.equal((await statFusePath(owner, "/file")).mode! & 0o7777, 0o755);
});
