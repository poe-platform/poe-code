import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createHexdumpCommand } from "../../../safe-bash-command-hexdump/src/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

const input = Uint8Array.from({ length: 4096 }, (_, i) => (i + 32) % 256);
const rows = Array.from({ length: input.length / 16 }, (_, row) => {
  const block = input.subarray(row * 16, row * 16 + 16);
  const hex = Array.from(block, byte => byte.toString(16).padStart(2, "0"));
  const ascii = Array.from(block, byte => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".").join("");
  return `${(row * 16).toString(16).padStart(8, "0")}  ${hex.slice(0, 8).join(" ")}  ${hex.slice(8).join(" ")}  |${ascii}|\n`;
});
const expected = rows.join("") + "00001000\n";

for (const limits of [{ maxOutputBytes: 1048576 }, { maxBufferedBytes: 8388608 }, { maxWork: 100000000 }]) {
  for (const quota of [0, 78, 79, 80, 157, 158, 159, 237, 246, 16353, 16354, expected.length - 1, expected.length]) {
    test(`hexdump preserves complete rows at Shell quota ${quota}: ${JSON.stringify(limits)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", input);
      await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
      let released = 0;
      const release = fs.release.bind(fs);
      fs.release = async (...args) => { await release(...args); released++; };
      const shell = new Shell({ fs, cwd: "/", limits: { maxOutputBytes: quota } });
      shell.register(createHexdumpCommand({ limits }));
      try {
        const execution = shell.exec("hexdump -C -v /input > /out");
        if (quota < expected.length) await assert.rejects(execution, error =>
          error instanceof ShellLimitError && error.message === "Shell limit exceeded: maxOutputBytes");
        else assert.equal((await execution).exitCode, 0);
      } finally { await shell.dispose(); }
      assert.equal(released, 2, "input and redirection handles are released");
      const prefix = quota === expected.length ? expected : rows.slice(0, Math.floor(quota / 79)).join("");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), prefix);
      assert.deepEqual(await readFuseFile(fs, "/input"), input);
      await fs.destroy();
    });
  }
}
