import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDfCommand } from "./index.js";

function context(fs: CommandContext["fs"], args: string[] = []) {
  const output: string[] = [];
  const input: CommandContext = {
    command: "df", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
  };
  return { input, output };
}

for (const operation of ["read", "stat"] as const) {
  for (const reason of [...(["EFBIG", "EIO", "ENOENT", "EACCES"] as const).map(code => new FsError(code, { path: operation === "stat" ? "/f" : "/" })), { budget: "exhausted" }]) {
    test(`df propagates ${operation} failure ${"code" in reason ? reason.code : "budget sentinel"} and stops traversal`, async () => {
      const base = createMemoryFuseFileSystem();
      await writeFuseFile(base, "/f", new Uint8Array(1));
      await writeFuseFile(base, "/later", new Uint8Array(1));
      const calls: string[] = [];
      const fs: CommandContext["fs"] = {
        ...base,
        async lookup(...args) {
          const name = new TextDecoder().decode(args[1]);
          calls.push(`lookup ${name}`);
          if (operation === "stat" && name === "f") throw reason;
          return base.lookup(...args);
        },
        async opendir(...args) {
          calls.push("open");
          return base.opendir(...args);
        },
        async readdir(...args) {
          calls.push("read");
          if (operation === "read") throw reason;
          return base.readdir(...args);
        },
        async releasedir(...args) {
          calls.push("release");
          return base.releasedir(...args);
        },
      };
      const { input, output } = context(fs);
      try {
        await assert.rejects(async () => createDfCommand().execute(input), (error: unknown) => error === reason);
        assert.deepEqual(output, []);
        assert.deepEqual(calls, operation === "read"
          ? ["open", "read", "release"]
          : ["open", "read", "release", "lookup f"]);
      } finally { await base.destroy(); }
    });
  }
}

for (const code of ["ENOENT", "EACCES"] as const) {
  test(`df retains unknown usage for an unavailable synthetic /tmp mount (${code})`, async () => {
    const base = createMemoryFuseFileSystem();
    const fs: CommandContext["fs"] = {
      ...base,
      async lookup(...args) {
        if (new TextDecoder().decode(args[1]) === "tmp") throw new FsError(code);
        return base.lookup(...args);
      },
    };
    const { input, output } = context(fs, ["--output=source,used,iused", "/tmp"]);
    try {
      assert.deepEqual(await createDfCommand().execute(input), { exitCode: 0 });
      assert.deepEqual(output.join("").trim().split("\n").at(-1)!.split(" ").filter(Boolean), ["tmpfs", "-", "-"]);
    } finally { await base.destroy(); }
  });
}

for (const abort of [false, true]) {
  test(`df never treats a synthetic mount ${abort ? "cancellation" : "quota failure"} as unavailable`, async () => {
    const base = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new FsError(abort ? "EACCES" : "EFBIG", { path: "/tmp" });
    const fs: CommandContext["fs"] = {
      ...base,
      async lookup(...args) {
        if (new TextDecoder().decode(args[1]) === "tmp") {
          if (abort) controller.abort(reason);
          throw reason;
        }
        return base.lookup(...args);
      },
    };
    const { input, output } = context(fs);
    try {
      await assert.rejects(async () => createDfCommand().execute({ ...input, signal: controller.signal }),
        (error: unknown) => error === reason);
      assert.deepEqual(output, []);
    } finally { await base.destroy(); }
  });
}
