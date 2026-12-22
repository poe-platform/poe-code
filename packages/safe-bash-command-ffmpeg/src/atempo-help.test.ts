import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const flag of ["-h", "-?", "-help", "--help"]) {
  it(`${flag} filter=atempo describes the working tempo filter in both execution paths`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "";
    let stderr = "";
    const args = ["-hide_banner", flag, "filter=atempo"];
    try {
      const result = await createFfmpegCommand().execute({
        args, command: "ffmpeg", cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.match(stdout, /Filter atempo/);
      assert.match(stdout, /audio tempo/i);
      assert.match(stdout, /tempo\s+<double>.*from 0\.5 to 100.*default 1/);
      assert.match(stdout, /Inputs:[\s\S]*audio/);
      assert.match(stdout, /Outputs:[\s\S]*audio/);
      assert.equal(evalSyncFfmpeg(args), stdout);
      assert.match(evalSyncFfmpeg([flag])!, /usage: ffmpeg/);
    } finally {
      await fs.destroy();
    }
  });
}
