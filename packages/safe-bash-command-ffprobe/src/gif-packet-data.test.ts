import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/gif-packet-data.json" with { type: "json" };

for (const { name, parts } of fixtures) {
  it(`dumps original GIF packet bytes for ${name} with automatic and explicit demuxing`, async () => {
    const bytes = Buffer.from(parts.join(""), "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.gif", bytes);
      for (const options of [[], ["-f", "gif"]]) {
        const args = ["-v", "error", ...options, "-show_data", "-show_data_hash", "sha256",
          "-show_entries", "packet=pos,size,data,data_hash", "-of", "json", "/in.gif"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const packets = JSON.parse(stdout).packets;
        expect(packets).toHaveLength(parts.length);
        let position = 0;
        for (const [index, packet] of packets.entries()) {
          const hex = parts[index]!;
          // FFprobe prints 16 bytes per row, followed by a fixed-width ASCII column.
          const payload = packet.data.trimStart().split("\n").filter(Boolean)
            .map((line: string) => line.slice(10, 49).split(" ").join("")).join("");
          expect(payload).toBe(hex);
          expect(packet).toMatchObject({ pos: String(position), size: String(hex.length / 2),
            data_hash: `SHA256:${createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex")}` });
          position += hex.length / 2;
        }
      }
    } finally { await fs.destroy(); }
  });
}

it("supports synchronous GIF data-only output including the trailer", () => {
  const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "single")!.parts[0]!, "hex");
  const output = evalSyncFfprobe(undefined,
    ["-show_data", "-show_entries", "packet=data", "-of", "json", "/in.gif"], () => bytes);
  expect(output).toBeDefined();
  const packets = JSON.parse(output!).packets;
  expect(packets).toHaveLength(1);
  expect(Object.keys(packets[0])).toEqual(["data"]);
  expect(packets[0].data).toBe("\n"
    + "00000000: 4749 4638 3961 0200 0200 8000 00ff 0000  GIF89a..........\n"
    + "00000010: 00ff 0021 f904 0404 0000 002c 0000 0000  ...!.......,....\n"
    + "00000020: 0200 0200 0002 0404 4330 0500 3b         ........C0..;\n");
});

for (const limits of [{ maxInputBytes: 32 }, { maxOutputBytes: 128 }, { maxMemoryBytes: 1 }]) {
  it(`keeps GIF packet dumping bounded by ${Object.keys(limits)[0]}`, async () => {
    const bytes = Buffer.from(fixtures[0]!.parts.join(""), "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.gif", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits }).execute({
        command: "ffprobe", ...createCommandArguments(["-show_data", "-show_entries", "packet=data", "-of", "json", "/in.gif"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain(Object.keys(limits)[0]);
      expect(stdout).toBe("");
    } finally { await fs.destroy(); }
  });
}
