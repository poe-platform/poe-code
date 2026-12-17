import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createWhichCommand } from "./index.js";

// FreeBSD which skips candidates when stat/access fails, without diagnostics.
for (const operation of ["lookup", "access"] as const) {
  for (const code of ["EIO", "ESTALE", "EACCES"] as const) {
    for (const flags of [[], ["-s"], ["-a"]]) {
      test(`${operation} ${code} continues PATH search with ${flags.join(" ")}`, async (t) => {
        const fs = createMemoryFuseFileSystem();
        for (const directory of ["/bad", "/bin"]) {
          await mkdirFusePath(fs, directory);
          await writeFuseFile(fs, `${directory}/demo`, new Uint8Array(), { mode: 0o755 });
        }
        const bad = await fs.lookup(fs.root, new TextEncoder().encode("bad"));
        const demo = await fs.lookup(bad.ino, new TextEncoder().encode("demo"));
        let failures = 0;
        if (operation === "lookup") {
          const original = fs.lookup.bind(fs);
          t.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
            if (args[0] === bad.ino) { failures++; throw new FsError(code); }
            return original(...args);
          });
        } else {
          const original = fs.access.bind(fs);
          t.mock.method(fs, "access", async (...args: Parameters<typeof original>) => {
            if (args[0] === demo.ino) { failures++; throw new FsError(code); }
            return original(...args);
          });
        }
        const values = createCommandArguments([...flags, "demo", "/bin/demo"]);
        let stdout = "";
        let stderr = "";
        const result = await createWhichCommand().execute({
          command: "which", args: values.args, argumentValues: values, cwd: "/",
          env: { PATH: "/bad:/bin" }, fs, stdin: toByteSource(""),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        assert.deepEqual({ result, stdout, stderr }, {
          result: { exitCode: 0 }, stdout: flags.includes("-s") ? "" : "/bin/demo\n/bin/demo\n", stderr: "",
        });
        assert.equal(failures, 1);
      });
    }
  }
}

for (const scenario of ["miss", "limit", "abort"] as const) {
  test(`filesystem failures preserve ${scenario} behavior`, async (t) => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("cancelled");
    let probes = 0;
    t.mock.method(fs, "lookup", async () => {
      probes++;
      if (scenario === "abort") controller.abort(reason);
      throw new FsError("EIO");
    });
    const values = createCommandArguments(["-s", "demo", "other"]);
    let stdout = "";
    let stderr = "";
    const execution = createWhichCommand({ limits: { maxProbes: scenario === "limit" ? 1 : 10 } }).execute({
      command: "which", args: values.args, argumentValues: values, cwd: "/",
      env: { PATH: "/bad:/bin" }, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: controller.signal,
    });
    if (scenario === "abort") await assert.rejects(async () => await execution, error => error === reason);
    else assert.deepEqual(await execution, { exitCode: 1 });
    assert.equal(stdout, "");
    assert.equal(stderr, scenario === "limit" ? "which: maxProbes limit exceeded\n" : "");
    assert.equal(probes, scenario === "miss" ? 4 : 1);
  });
}
