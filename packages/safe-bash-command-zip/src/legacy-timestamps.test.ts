import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { readZipArchive } from "safe-bash-zip-engine/zip-format";
import { createZipCommand } from "./index.js";

// Recorded archives contain old\n with a 2023 mtime in both legacy Unix extras.
const archives = [
  {
    tag: 0x000d,
    seed: "UEsDBAoAAAgAAKqxblewTYjiBAAAAAQAAAAKABAAcmVwb3J0LnR4dA0ADABk8VNlAPFTZfUBFABvbGQKUEsBAh4DCgAACAAAqrFuV7BNiOIEAAAABAAAAAoAEAAAAAAAAAAAAKSBAAAAAHJlcG9ydC50eHQNAAwAZPFTZQDxU2X1ARQAUEsFBgAAAAABAAEASAAAADwAAAAAAA==",
  },
  {
    tag: 0x5855,
    seed: "UEsDBAoAAAgAAKqxblewTYjiBAAAAAQAAAAKABAAcmVwb3J0LnR4dFVYDABk8VNlAPFTZfUBFABvbGQKUEsBAh4DCgAACAAAqrFuV7BNiOIEAAAABAAAAAoAEAAAAAAAAAAAAKSBAAAAAHJlcG9ydC50eHRVWAwAZPFTZQDxU2X1ARQAUEsFBgAAAAABAAEASAAAADwAAAAAAA==",
  },
];

for (const { tag, seed } of archives) {
  for (const date of ["2026-12-26T12:34:56Z", "2040-12-26T12:34:56Z"]) {
    for (const mode of ["default", "-X", "-X-"]) {
      test(`zip ${mode} updates legacy ${tag.toString(16)} at ${date}`, async () => {
        const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
        const modified = new Date(date), source = Buffer.from("updated\n");
        const accessed = modified.getTime() + 4000;
        let stderr = "";
        try {
          await writeFuseFile(fs, "/archive.zip", Buffer.from(seed, "base64"));
          await writeFuseFile(fs, "/report.txt", source);
          await setattrFusePath(fs, "/report.txt", {
            mtimeNs: BigInt(modified.getTime()) * 1000000n,
            atimeNs: BigInt(accessed) * 1000000n,
          });
          const result = await createZipCommand().execute({
            command: "zip", args: ["-q", ...(mode === "default" ? [] : [mode]), "archive.zip", "report.txt"],
            fs, cwd: "/", env: { TZ: "UTC" }, signal, stdin: toByteSource(""),
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          const archive = await readZipArchive(await readFuseFile(fs, "/archive.zip"), settings({}), signal);
          assert.equal(archive.entries.length, 1);
          const entry = archive.entries[0]!;
          assert.equal(entry.modified.getTime(), modified.getTime());
          assert.deepEqual(Buffer.from(entry.data!), source);
          for (const extra of [entry.localExtra!, entry.centralExtra!]) {
            const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
            let retained = false;
            for (let at = 0; at < extra.length; at += 4 + view.getUint16(at + 2, true)) {
              if (view.getUint16(at, true) !== tag) continue;
              retained = true;
              assert.equal(view.getInt32(at + 8, true) * 1000, modified.getTime(), "legacy mtime describes replacement");
              assert.equal(view.getInt32(at + 4, true) * 1000, accessed, "legacy atime describes replacement");
            }
            assert.equal(retained, mode === "-X-" && modified.getUTCFullYear() === 2026);
          }
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/report.txt")), source);
        } finally { await fs.destroy(); }
      });
    }
  }
}
