import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

// GNU touch: -d accepts nanoseconds, and -r -d applies the relative date
// independently to the reference's access and modification timestamps.
for (const [args, access, modify] of [
  [["-d", "2020-01-02 03:04:05.123456789"], 1577934245123456789n, 1577934245123456789n],
  [["-d", "@1577934245.123456789"], 1577934245123456789n, 1577934245123456789n],
  [["-d", "1969-12-31 23:59:59.999999999"], -1n, -1n],
  [["-r", "/reference", "-d", "1 second"], 1577934246123456789n, 1577934246987654321n],
  [["-r", "/reference"], 1577934245123456789n, 1577934245987654321n],
  [["-r", "/reference", "-a", "-d", "1 second"], 1577934246123456789n, 22n],
  [["-r", "/reference", "-m", "-d", "1 second"], 11n, 1577934246987654321n],
  [["-t", "202001020304.05"], 1577934245000000000n, 1577934245000000000n],
] satisfies [string[], bigint, bigint][]) test(`touch keeps exact nanoseconds: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, atimeNs, mtimeNs] of [
      ["reference", 1577934245123456789n, 1577934245987654321n],
      ["existing", 11n, 22n],
    ] as const) {
      await writeFuseFile(fs, `/${name}`, new TextEncoder().encode("preserved"));
      const entry = await fs.lookup(fs.root, new TextEncoder().encode(name));
      await fs.setattr!(entry.ino, { atimeNs, mtimeNs });
      await fs.forget(entry.ino, 1);
    }
    const values = createCommandArguments([...args, "/existing", "/new"]);
    let stdout = "", stderr = "";
    const result = await createTouchCommand().execute({
      command: "touch", args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC" }, fs,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
    const existing = await statFusePath(fs, "/existing");
    assert.equal(existing.atimeNs, access);
    assert.equal(existing.mtimeNs, modify);
    const created = await statFusePath(fs, "/new");
    if (!args.includes("-m")) assert.equal(created.atimeNs, access);
    if (!args.includes("-a")) assert.equal(created.mtimeNs, modify);
    const reference = await statFusePath(fs, "/reference");
    assert.equal(reference.atimeNs, 1577934245123456789n);
    assert.equal(reference.mtimeNs, 1577934245987654321n);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/existing")), "preserved");
    assert.equal((await readFuseFile(fs, "/new")).byteLength, 0);
  } finally { await fs.destroy(); }
});
