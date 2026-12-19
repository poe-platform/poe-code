import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

// 960 silent PCM frames encoded by FFmpeg 5.1.4 WASM at 8 kHz mono.
const bytes = Buffer.from("4f676753000200000000000000003385697c00000000f7340b9501134f7075734865616401013801401f00000000004f676753000000000000000000003385697c0100000072871af8013e4f707573546167730d0000004c61766635392e32372e313030010000001d000000656e636f6465723d4c61766335392e33372e313030206c69626f7075734f6767530004b8170000000000003385697c02000000b4ee9c59070303030303030398fffe98fffe98fffe98fffe98fffe98fffe98fffe", "hex");
const description = "Ogg data, Opus audio, version 0.1, mono, 8000 Hz (Input Sample Rate)\n";

test("bundled file describes Opus from a virtual path and split stdin, preserving MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  try {
    await writeFuseFile(fs, "/input", bytes);
    for (const [options, expected] of [["-b", description], ["-bi", "audio/ogg; charset=binary\n"]] as const) {
      const path = await shell.exec(`file ${options} /input`);
      assert.equal(path.exitCode, 0, path.stderr);
      assert.equal(path.stderr, "");
      assert.equal(path.stdout, expected);
      for (const split of [1, 17, 64]) {
        const stdin = (async function* () {
          for (let offset = 0; offset < bytes.length; offset += split) yield bytes.subarray(offset, offset + split);
        })();
        const result = await shell.exec(`file ${options} -`, { stdin });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
      }
    }
  } finally { await shell.dispose(); }
});

test("bundled file respects the Opus sniff cap and closes stdin with partial metadata", async () => {
  for (const [maximum, expected] of [[36, "Ogg data, Opus audio\n"], [44, "Ogg data, Opus audio, version 0.1, 8000 Hz (Input Sample Rate)\n"], [47, description]] as const) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(fileCommands({ limits: { maxSniffBytes: maximum } }));
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, maximum)) yield Uint8Array.of(byte);
        assert.fail("read beyond the sniff cap");
      } finally { closed = true; }
    })();
    try {
      const result = await shell.exec("file -b -", { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
      assert.equal(closed, true);
    } finally { await shell.dispose(); }
  }
});
