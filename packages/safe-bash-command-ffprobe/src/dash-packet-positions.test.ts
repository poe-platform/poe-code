import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import fixture from "./fixtures/dash-partial.json" with { type: "json" };

// Each segment's positions include the initialization bytes, as if opened alone.
const packets = [
  [0, "1036", "1087"], [4096, "2123", "82"], [8192, "2205", "99"], [12288, "2304", "79"],
  [16384, "1036", "517"], [20480, "1553", "51"], [24576, "1604", "63"], [28672, "1667", "93"],
  [32768, "1036", "537"], [36864, "1573", "73"], [40960, "1646", "56"], [45056, "1702", "35"]
].map(([pts, pos, size]) => ({ pts, dts: pts, duration: 4096, pos, size }));

for (const missingMiddle of [false, true]) {
  it(`resets DASH packet positions across three fragments, missing middle=${missingMiddle}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const [name, base64] of Object.entries(fixture.files)) {
      if (missingMiddle && name === "chunk-stream0-00002.m4s") continue;
      await writeFuseFile(fs, `/${name}`, Buffer.from(base64, "base64"));
    }
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-select_streams", "v", "-show_entries", "packet=pts,dts,duration,pos,size",
        "-of", "json", "/in.mpd"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual({ packets: packets.filter((_, i) => !missingMiddle || i < 4 || i >= 8) });
  });
}
