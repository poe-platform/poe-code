import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 5.1.4 key flags; FFprobe 7 adds the third packet flag.
for (const [entries, expected] of [
  ["packet=pts,pos,size,flags", { packets: [
    { pts: 0, pos: "502", size: "39", flags: "K__" },
    { pts: 500, pos: "587", size: "15", flags: "___" }
  ] }],
  ["frame=pts,key_frame,width,height", { frames: [
    { pts: 0, key_frame: 1, width: 16, height: 16 },
    { pts: 500, key_frame: 0, width: 16, height: 16 }
  ] }]
] as const) {
  it(`respects WebM alpha ReferenceBlock for ${entries}`, async () => {
    const bytes = readFileSync(new URL("./fixtures/mp4-ast/vp9-alpha.webm", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.webm", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 4194304, maxInputBytes: 657, maxOutputBytes: 8192, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-select_streams", "v", "-show_entries", entries, "-of", "json", "/in.webm"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output)).toMatchObject(expected);
  });
}
