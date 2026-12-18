import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createChmodCommand } from "./index.js";

// A successful setattr may clear setgid. Report the stored permissions, not
// the requested ones (GNU coreutils 9.5 chmod mode_changed).
for (const preserve of [false, true]) {
  for (const option of ["-c", "-v"]) {
    for (const receiptMode of [true, false]) test(`chmod ${option} reports ${preserve ? "preserved" : "dropped"} setgid with ${receiptMode ? "receipt" : "refreshed"} permissions`, async () => {
      const owner = createMemoryFuseFileSystem();
      await writeFuseFile(owner, "/file", new Uint8Array(), { mode: 0o755 });
      let references = 0, mutations = 0, refreshes = 0;
      const fs = new Proxy(owner, { get(target, key) {
        if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
          const entry = await owner.lookup(...args);
          references++;
          return entry;
        };
        if (key === "forget") return async (...args: Parameters<typeof owner.forget>) => {
          references -= args[1];
          return owner.forget(...args);
        };
        if (key === "getattr") return async (...args: Parameters<typeof owner.getattr>) => {
          if (mutations) refreshes++;
          return owner.getattr(...args);
        };
        if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
          mutations++;
          assert.equal(args[1].mode, 0o2755);
          const stat = await owner.setattr!(args[0], { mode: preserve ? 0o2755 : 0o755 }, args[2], args[3]);
          // Include file-type bits to ensure reporting uses permission bits only.
          if (receiptMode) return { ...stat, mode: stat.mode! | 0o100000 };
          const { mode: ignoredMode, ...withoutMode } = stat;
          return withoutMode;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const values = createCommandArguments([option, "g+s", "/file"]);
      let stdout = "", stderr = "";
      const expectedOutput = preserve ? "mode of '/file' changed from 0755 (rwxr-xr-x) to 2755 (rwxr-sr-x)\n"
        : option === "-v" ? "mode of '/file' retained as 0755 (rwxr-xr-x)\n" : "";
      const result = await createChmodCommand({ limits: { maxOutputBytes: expectedOutput.length || 1 } }).execute({
        command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stderr: "",
        stdout: expectedOutput,
      });
      assert.equal((await statFusePath(owner, "/file")).mode! & 0o7777, preserve ? 0o2755 : 0o755);
      assert.equal(mutations, 1);
      assert.equal(refreshes, receiptMode ? 0 : 1);
      assert.equal(references, 0);
    });
  }
}
