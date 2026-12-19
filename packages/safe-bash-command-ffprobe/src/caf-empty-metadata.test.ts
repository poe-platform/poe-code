import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFprobe WASM 5.1.4 recordings: 100 mono PCM samples at 8 kHz.
const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000200000002000000010000000100000010", "hex");
const data = Buffer.from("6461746100000000000000cc" + "00".repeat(204), "hex");
const cases = [
  { name: "empty title", info: "696e666f0000000000000016000000027469746c650000616c62756d004469736300", tags: { title: "", album: "Disc" } },
  { name: "empty custom tag", info: "696e666f00000000000000160000000247656e72650000616c62756d004469736300", tags: { Genre: "", album: "Disc" } },
  { name: "absent title", info: "696e666f000000000000002500000003617274697374004a6f686e0079656172003230323600616c62756d004469736300", tags: { artist: "John", year: "2026", album: "Disc" } },
  { name: "all standard tags empty", info: "696e666f000000000000002c000000057469746c6500006172746973740000616c62756d0000636f6d6d656e740000656e636f6465720000", tags: { title: "", artist: "", album: "", comment: "", encoder: "" } }
];

for (const { name, info, tags } of cases) for (const trailing of [false, true]) {
  it(`preserves CAF metadata presence: ${name}, trailing=${trailing}`, async () => {
    const metadata = Buffer.from(info, "hex");
    const bytes = Buffer.concat([header, ...(trailing ? [data, metadata] : [metadata, data])]);
    const expected = { format: { tags } };
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.caf", bytes);
      for (const explicit of [false, true]) {
        const args = ["-v", "error", ...(explicit ? ["-f", "caf"] : []), "-show_entries", "format_tags", "-of", "json", "/in.caf"];
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(diagnostic).toBe("");
        expect(JSON.parse(output)).toEqual(expected);
      }
      expect(await readFuseFile(fs, "/in.caf")).toEqual(new Uint8Array(bytes));
    } finally { await fs.destroy(); }
  });
}
