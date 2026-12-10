import { readFuseDirectory, readFuseFile, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";

import { Shell } from "../../src/shell/index.js";
import { createFixture } from "./ssconvert/filesystem.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";

test("ssconvert cancellation during admitted CSV publication preserves the original namespace", async () => {
  const source = "original,value\nsmall,7\n";
  const base = await createFixture({ "/input.csv": source, "/keep.csv": "sentinel" });
  const fs = base;
  let admitted!: () => void;
  const entered = new Promise<void>(resolve => { admitted = resolve; });
  fs.publish = async (_parent, _name, _bytes, options) => {
    admitted();
    options.signal!.throwIfAborted();
    await new Promise<void>((_resolve, reject) => {
      options.signal!.addEventListener("abort", () => { reject(options.signal!.reason); }, { once: true });
    });
    throw new Error("unreachable");
  };
  const shell = new Shell({ fs: scopeFuseFileSystem(fs, () => {}, new AbortController().signal) }).use(ssconvertCommands({ codecs: [],
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 10, operations: 10000 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }));
  const controller = new AbortController(), reason = { independent: "publication-abort" };
  try {
    const execution = shell.exec("ssconvert -I Gnumeric_stf:stf_csvtab -T Gnumeric_stf:stf_csv /input.csv /keep.csv", { signal: controller.signal });
    await Promise.race([entered, execution.then(result => { throw new Error(`Publication was not admitted: ${result.exitCode} ${result.stderr}`); })]);
    controller.abort(reason);
    await assert.rejects(execution, error => error === reason);
    await shell.dispose();
    assert.equal(new TextDecoder().decode(await readFuseFile(base, "/input.csv")), source);
    assert.equal(new TextDecoder().decode(await readFuseFile(base, "/keep.csv")), "sentinel");
    assert.deepEqual((await readFuseDirectory(base, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["input.csv", "keep.csv"]);
  } finally { await shell.dispose(); }
});
