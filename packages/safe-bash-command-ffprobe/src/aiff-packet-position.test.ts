import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { aiffAst } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Native ffprobe: -v error -show_entries packet=pos,size,pts,duration -of json.
const fixtures = [
  ["plain", "464f524d0000003841494646434f4d4d000000120001000000050010400bfa0000000000000053534e44000000120000000000000000000bff2b0bb80001fff7", 54],
  ["offset", "464f524d0000004041494646434f4d4d000000120001000000050010400bfa0000000000000053534e4400000019000000070000001000010203040506000bff2b0bb80001fff700", 61],
  ["late COMM", "464f524d000000404149464653534e4400000019000000070000001000010203040506000bff2b0bb80001fff700434f4d4d000000120001000000050010400bfa00000000000000", 35]
] as const;

for (const [name, hex, pos] of fixtures) for (const frames of [false, true]) {
  it(`reports physical AIFF ${frames ? "frame" : "packet"} positions and durations with ${name}`, async () => {
    const bytes = Buffer.from(hex, "hex");
    const expected = frames
      ? { frames: [{ pkt_pos: String(pos), pkt_size: "10", pts: 0, duration: 5, nb_samples: 5 }] }
      : { packets: [{ pos: String(pos), size: "10", pts: 0, duration: 5 }] };
    expect(aiffAst().probe(bytes, { showPackets: !frames, showFrames: frames })).toMatchObject(expected);
    for (const decodeAudio of [true, false]) {
      expect(aiffAst().parse(bytes, { decodeAudio }).tracks[0]!.samples).toMatchObject([
        { offset: pos, size: 10, pts: 0, dts: 0, duration: 5 }
      ]);
    }
    const args = ["-v", "error", "-show_entries", frames ? "frame=nb_samples,pkt_pos,pkt_size,duration,pts" : "packet=pos,size,pts,duration", "-of", "json", "/in.aiff"];
    expect(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!)).toEqual(expected);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.aiff", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(expected);
  });
}

it("keeps successive AIFF packet positions relative to a sliced input file", () => {
  const bytes = Buffer.alloc(16 + 54 + 4104).subarray(16);
  Buffer.from(fixtures[0][1], "hex").copy(bytes, 0, 0, 54);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  bytes.writeUInt32BE(2052, 22);
  bytes.writeUInt32BE(4112, 42);
  expect(aiffAst().probe(bytes, { showPackets: true }).packets).toMatchObject([
    { pos: "54", size: "4096", pts: 0, duration: 2048 },
    { pos: "4150", size: "8", pts: 2048, duration: 4 }
  ]);
});
