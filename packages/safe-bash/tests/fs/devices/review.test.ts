import { createMountFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import {
  createMemoryFuseFileSystem,
} from "@poe-code/safe-fs";

import { createDeviceFuseFileSystem } from "../../../src/fs/devices/index.js";
import { basicCommands } from "../../../src/commands/basic.js";
import { CommandRegistry } from "../../../src/contracts/command.js";
import { Shell } from "../../../src/shell/index.js";

const execute = promisify(execFile);

for (const script of [
  "printf x >/dev/null 2>/dev/null",
  "{ printf out; printf err >&2; } >/dev/null 2>/dev/null; printf done",
  "{ printf out; printf err >&2; } >>/dev/null 2>>/dev/null; printf done",
  "{ printf out; printf err >&2; } >/dev/null 2>>/dev/null; printf done",
  "{ printf outer; { printf inner; printf err >&2; } >/dev/null 2>/dev/null; printf tail; } >/dev/null; printf done",
  "{ printf out; printf err >&2; } >/dev/null 2>&1; printf done",
  "{ printf out; printf err >&2; } 2>&1 >/dev/null",
  "{ printf hidden >&3; printf shown; } 3>/dev/null >/dev/null; printf done",
  "printf hidden >/dev/null 2>/dev/null; printf visible; printf error >&2",
]) {
  test(`review native Bash independent null descriptors: ${script}`, async () => {
    const native = await execute("/bin/bash", ["--noprofile", "--norc", "-c", script], {
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, encoding: "buffer", maxBuffer: 65536, timeout: 2000,
    });
    const shell = new Shell({
      fs: createMountFuseFileSystem([{path:"/",core:createMemoryFuseFileSystem(),readOnly:false},{path:"/dev",core:createDeviceFuseFileSystem(),readOnly:false}]),
      commands: new CommandRegistry(basicCommands()),
      limits: { maxWallClockMs: 1000 },
    });
    try {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.stdoutBytes, new Uint8Array(native.stdout));
      assert.deepEqual(result.stderrBytes, new Uint8Array(native.stderr));
    } finally { await shell.dispose(); }
  });
}
