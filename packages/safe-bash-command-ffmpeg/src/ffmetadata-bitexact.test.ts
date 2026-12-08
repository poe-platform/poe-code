import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const sync of [false, true]) {
  for (const encoder of ["", "encoder=original\n", "encoder=explicit\n"]) {
    it(`exports bitexact FFmetadata without encoder tags ${encoder} (${sync ? "sync" : "async"})`, async () => {
      const chapters = "[CHAPTER]\nTIMEBASE=1/48000\nSTART=1\nEND=49\ntitle=beat\n" +
        "[CHAPTER]\nTIMEBASE=1001/30000\nSTART=2\nEND=3\ntitle=frame\n";
      const volume = Volume.fromJSON({ "/in.ffmeta": `;FFMETADATA1\ntitle=Meeting\n${encoder}${chapters}` });
      const args = ["-y", "-v", "error", "-f", "ffmetadata", "-i", "/in.ffmeta", "-bitexact", ...(encoder === "encoder=explicit\n" ? ["-metadata", "encoder=explicit"] : []), "-f", "ffmetadata", "/out.ffmeta"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,

          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      assert.equal(volume.readFileSync("/out.ffmeta", "utf8"), `;FFMETADATA1\ntitle=Meeting\n${chapters}`);
    });
  }
}
