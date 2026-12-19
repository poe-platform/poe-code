import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const mov = readFileSync(new URL("./fixtures/mp4-ast/explicit-pixel-aspect.mov", import.meta.url));
const mp4 = readFileSync(new URL("./fixtures/mp4-ast/packet-positions-faststart.mp4", import.meta.url));
const cStringMov = Buffer.from(mov);
cStringMov.set(Buffer.from("GardenVideo!\0"), mov.indexOf("VideoHandler") - 1);
const unbrandedMov = Buffer.from(mov);
unbrandedMov.write("free", 4);
const renamedMp4 = Buffer.from(mp4);
renamedMp4.write("GardenVideo!", mp4.indexOf("VideoHandler"));
// Even a matching length byte is part of the name in an ISO BMFF C string.
const isoWithLengthByte = Buffer.from(mov);
isoWithLengthByte.write("isom", 8);

for (const [name, bytes, handlerName] of [
  ["QuickTime Pascal string", mov, "VideoHandler"],
  ["QuickTime without ftyp", unbrandedMov, "VideoHandler"],
  ["QuickTime C string", cStringMov, "GardenVideo!"],
  ["MP4 C string", mp4, "VideoHandler"],
  ["renamed MP4 C string", renamedMp4, "GardenVideo!"],
  ["ISO BMFF length-byte collision", isoWithLengthByte, "\fVideoHandler"]
] as const) {
  for (const route of ["file", "stdin", "sync"]) {
    it(`reads ${name} via ${route}`, async () => {
      const args = ["-v", "error", "-show_entries", "stream_tags=handler_name", "-of", "json", route === "file" ? "/input" : "-"];
      let output = "", diagnostic = "";
      if (route === "sync") output = evalSyncFfprobe(bytes, args)!;
      else {
        const fs = createMemoryFuseFileSystem();
        if (route === "file") await writeFuseFile(fs, "/input", bytes);
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (route === "stdin") for (let offset = 0; offset < bytes.length; offset += 71) yield bytes.subarray(offset, offset + 71);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
      }
      expect(JSON.parse(output).streams).toEqual([{ tags: { handler_name: handlerName } }]);
    });
  }
}
