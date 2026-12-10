import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSpongeCommand } from "./index.js";

for (const options of [[], ["-a"], ["--"]]) {
  test(`sponge writes only the first file operand with ${JSON.stringify(options)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    await writeFuseFile(fs, "/f", encoder.encode("OLD"));
    await writeFuseFile(fs, "/existing", encoder.encode("KEEP"));
    const values = createCommandArguments([...options, "f", "second", "existing"]);
    let stdout = "";
    let stderr = "";
    const result = await createSpongeCommand().execute({
      command: "sponge", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: fs, stdin: toByteSource("abc"),
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    assert.equal(decoder.decode(await readFuseFile(fs, "/f")), options.includes("-a") ? "OLDabc" : "abc");
    assert.equal(decoder.decode(await readFuseFile(fs, "/existing")), "KEEP");
    await assert.rejects(statFusePath(fs, "/second"), { code: "ENOENT" });
  });
}
