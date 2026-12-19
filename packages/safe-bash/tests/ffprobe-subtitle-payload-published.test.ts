import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const fixtures = [
  ['srt', '1\n00:00:01,000 --> 00:00:02,000\nFirst\n\n2\n00:00:03,000 --> 00:00:04,000\nOther\n'],
  ['subviewer', '[INFORMATION]\n[END INFORMATION]\n[SUBTITLE]\n00:00:01.00,00:00:02.00\nFirst\n\n00:00:03.00,00:00:04.00\nOther\n'],
  ['aqtitle', '-->> 25\nFirst\n\n-->> 50\n\n-->> 75\nOther\n\n-->> 100\n'],
  ['lrc', '[00:01.00]First\n[00:03.00]Other\n'],
  ['sami', '<SAMI><BODY>\n<SYNC Start=1000><P>First\n<SYNC Start=3000><P>Other\n</BODY></SAMI>'],
  ['realtext', '<window><time begin="1" end="2"><clear/>First<time begin="3" end="4"><clear/>Other</window>'],
  ['subviewer1', '******** START SCRIPT ********\n[00:00:01]\nFirst\n[00:00:02]\n\n[00:00:03]\nOther\n[00:00:04]\n'],
  ['microdvd', '{1}{1}25\n{25}{50}First\n{75}{100}Other\n'],
  ['jacosub', '#T 25\n@25 @50 JL First\n@75 @100 JL Other\n'],
  ['mpl2', '[10][20]First\n[30][40]Other\n'],
  ['stl', '00:00:01:00,00:00:02:00,First\n00:00:03:00,00:00:04:00,Other\n'],
  ['vplayer', '0:00:01:First\n0:00:03:Other\n'],
  ['pjs', '10,20,"First"\n30,40,"Other"\n'],
  ['ass', '[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,First\nDialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Other\n'],
] as const;

// Packet bytes include each demuxer's framing, rather than decoded subtitle text.
const framedPayloads: Record<string, readonly string[]> = {
  lrc: ["First\n", "Other\n"],
  sami: ["<SYNC Start=1000><P>First\n", "<SYNC Start=3000><P>Other\n"],
  realtext: ['<time begin="1" end="2"><clear/>First', '<time begin="3" end="4"><clear/>Other</window>'],
  subviewer1: ["First\0", "Other\0"],
  jacosub: ["@25 @50 JL First\n", "@75 @100 JL Other\n"],
  ass: ["0,0,Default,,0,0,0,,First", "1,0,Default,,0,0,0,,Other"]
};

for (const [format, input] of fixtures) test(`bundled ffprobe exposes ${format} packet bytes`, async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  const bytes = new TextEncoder().encode(input);
  const payloads = (framedPayloads[format] ?? ["First", "Other"]).map(text => Buffer.from(text));
  try {
    await writeFuseFile(fs, "/input", bytes);
    // Force tiny MPL2 inputs (ambiguous with LRC) and STL, whose detection is separate.
    for (const explicit of ["stl", "mpl2"].includes(format) ? [true] : [false, true]) {
      for (const pipe of [false, true]) {
        for (const hash of [undefined, "sha256", "md5"]) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await command.execute({ command: "ffprobe",
            args: ["-v", "error", ...(explicit ? ["-f", format] : []),
              "-show_packets", "-show_entries", "packet=size,data,data_hash", "-of", "json",
              ...(hash ? ["-show_data", "-show_data_hash", hash] : []), pipe ? "pipe:0" : "/input"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: { async *[Symbol.asyncIterator]() {
              if (pipe) for (let offset = 0; offset < bytes.length; offset += 5) yield bytes.subarray(offset, offset + 5);
            } },
            stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
            stderr: { async write(chunk) { stderr.push(chunk.slice()); } }
          });
          const label = JSON.stringify({ format, explicit, pipe, hash });
          assert.equal(result.exitCode, 0, `${label}: ${Buffer.concat(stderr)}`);
          assert.equal(Buffer.concat(stderr).toString(), "", label);
          const { packets } = JSON.parse(Buffer.concat(stdout).toString());
          assert.equal(packets.length, payloads.length, label);
          for (const [index, payload] of payloads.entries()) {
            const packet = packets[index];
            assert.equal(packet.size, String(payload.length), label);
            if (hash) {
              assert.equal(packet.data_hash, `${hash.toUpperCase()}:${createHash(hash).update(payload).digest("hex")}`, label);
              const hex = packet.data.trimEnd().split("\n").slice(1)
                .map((line: string) => line.slice(10, 49).replaceAll(" ", "")).join("");
              assert.deepEqual(Buffer.from(hex, "hex"), payload, label);
            } else {
              assert.deepEqual(packet, { size: String(payload.length) }, label);
            }
          }
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
  } finally {
    await fs.destroy();
  }
});
