import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import fixtures from "./fixtures/mkv-attachment-codecs.json" with { type: "json" };

// Recorded FFprobe fields: identical filename and payload isolate MIME lookup.
for (const fixture of fixtures.cases) {
  for (const projection of ["short", "long", "tags"] as const) {
    const args = fixtures.projections[projection];
    it(`reports ${fixture.mime} attachment ${projection}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.mkv", Buffer.from(fixture.inputHex, "hex"));
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      // FFprobe versions differ only in whether empty stream_groups is present.
      const { stream_groups = [], ...actual } = JSON.parse(output);
      expect({ ...actual, stream_groups }).toEqual({ programs: [], stream_groups: [], streams: [fixture.expected[projection]] });
    });
  }
}
