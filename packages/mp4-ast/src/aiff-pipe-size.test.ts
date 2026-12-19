import assert from "node:assert/strict";
import { it } from "node:test";
import { aiffAst } from "./containers/aiff.js";

for (const bits of [8, 16, 24, 32]) for (const channels of [1, 2]) for (const sampleRate of [8000, 44100]) {
  it(`omits only the file size for piped AIFF PCM${bits}, ${channels} channels at ${sampleRate} Hz`, () => {
    const samples = 4113;
    const payloadSize = samples * channels * bits / 8;
    const bytes = Buffer.alloc(54 + payloadSize + payloadSize % 2);
    Buffer.from("464f524d0000000041494646434f4d4d000000120001000000000010400bfa0000000000000053534e44000000080000000000000000", "hex").copy(bytes);
    bytes.writeUInt32BE(bytes.length - 8, 4);
    bytes.writeUInt16BE(channels, 20);
    bytes.writeUInt32BE(samples, 22);
    bytes.writeUInt16BE(bits, 26);
    if (sampleRate === 44100) Buffer.from("400eac44000000000000", "hex").copy(bytes, 28);
    bytes.writeUInt32BE(8 + payloadSize, 42);

    const fileProbe = aiffAst().probe(bytes, { showPackets: true, showFrames: true, limits: { maxMemoryBytes: 0 } });
    const pipeProbe = aiffAst().probe(bytes, { seekable: false, showPackets: true, showFrames: true, limits: { maxMemoryBytes: 0 } });
    assert.equal(fileProbe.format.size, String(bytes.length));
    assert.equal(pipeProbe.format.size, undefined);
    assert.deepEqual(pipeProbe, { ...fileProbe, format: { ...fileProbe.format, size: undefined } });
    assert.equal(pipeProbe.streams[0]!.duration_ts, samples);
    assert.equal(pipeProbe.streams[0]!.duration, (samples / sampleRate).toFixed(6));

    const packetSamples = Math.floor(4096 / (channels * bits / 8));
    assert.equal(pipeProbe.packets!.length, Math.ceil(samples / packetSamples));
    assert.equal(pipeProbe.frames!.length, pipeProbe.packets!.length);
    assert.equal(pipeProbe.packets!.reduce((sum, packet) => sum + Number(packet.size), 0), payloadSize);
    assert.equal(pipeProbe.packets![0]!.pos, "54");
    assert.equal(pipeProbe.frames!.reduce((sum, frame) => sum + frame.duration!, 0), samples);
  });
}
