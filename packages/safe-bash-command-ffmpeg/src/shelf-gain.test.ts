import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.alloc(257 * 2 * 2);
for (let frame = 0; frame < 257; frame++) {
  for (let channel = 0; channel < 2; channel++) {
    input.writeInt16LE((((frame * (3 + channel)) % 19) - 9) * 512, (frame * 2 + channel) * 2);
  }
}

// Recorded FFmpeg 7.0.2 binary64 output, stereo PCM16 input at 8 kHz.
// Early samples isolate gain conversion from the separate odd-frame tail ordering.
for (const [filter, expected, doubleHash, pcmHash] of [
  [
    "treble=gain=6:frequency=100:precision=f64",
    "55271d05679dd1bf55271d05679dd1bf784a92193322c6bf4825e1341c38c2bfc87dcc87590db3bfa017f273a58f8dbf9879fe6462cb943fedc185e6a1cabb3f5696312b1a81bc3fd4cbb5077906cd3fa7c21aacd971c93f704ef561aed0cebfc963ef828418d23fb029030fc200bcbf50dfb5ec67ddcbbf88a78076a56f913f",
    "1c612084b1ba2de06e4155e930e0c8a2853ad511f2cd6647db45d84988f34890",
    "ba884c11dc69ddf6f1243d53fa7ab0feb0a38116fec8dc42fcaa72179ae99184"
  ],
  [
    "treble=gain=6:frequency=100:precision=f64:normalize=1",
    "63281d05679dd1bf63281d05679dd1bfcc4b92193322c6bf6026e1341c38c2bff27ecc87590db3bfa019f273a58f8dbfb07afe6462cb943f8ac385e6a1cabb3ffe97312b1a81bc3f89cdb5077906cd3f25c41aacd971c93f5650f561aed0cebfda64ef828418d23f842b030fc200bcbf04e1b5ec67ddcbbfd0a78076a56f913f",
    "6257d6a034aab721dd90946dd1e76b8098d2d990c306104d7345f0ec8e23eb1d",
    "ba884c11dc69ddf6f1243d53fa7ab0feb0a38116fec8dc42fcaa72179ae99184"
  ],
  [
    "highshelf=gain=6:frequency=1200:precision=f64",
    "73f9031c2f70ccbf73f9031c2f70ccbf8d56c98c7d60b4bfae5aadf0571dacbf40c3e74bb63b91bf053fd5261887993f48ad26bc9e6ca03fd21c6e06cbf1b63f8cdc183eea38b43fcdfb0e0afc79c33f86b2bfb61319c03f4372ea518d49d0bfd97950655617c63f1aa4b1769c44a8bfc2ad682e97f2cfbfd440106a5b34a43f",
    "fd5d492b003feddf570627e0dea3c9448a4a0c7faef38c170c8104e799b9f91a",
    "92871e13e87f0f69e51a85afc493d2b2269b75e81cfe170faf18d060b71b600c"
  ],
  [
    "highshelf=gain=6:frequency=1200:precision=f64:normalize=1",
    "71f9031c2f70ccbf71f9031c2f70ccbf8956c98c7d60b4bfaa5aadf0571dacbf31c3e74bb63b91bf0b3fd5261887993f4bad26bc9e6ca03fd11c6e06cbf1b63f8bdc183eea38b43fcbfb0e0afc79c33f84b2bfb61319c03f4272ea518d49d0bfd67950655617c63f16a4b1769c44a8bfc1ad682e97f2cfbfd440106a5b34a43f",
    "9b8cc6b9e4d07a04054079b5e4f28545d94f6c29406bc99f1ac9010f94f9bfc5",
    "92871e13e87f0f69e51a85afc493d2b2269b75e81cfe170faf18d060b71b600c"
  ],
  [
    "treble=gain=-9.5:frequency=100:precision=f64",
    "b392f7e4acdea8bfb392f7e4acdea8bfea90381f5d1aa2bf203a0128e9ad9ebf925c9457f5b895bfa4803ad75aa984bf001ea7946a0179bf1e5f603ecfb3863f6ce4b1073f7a843fe4a8e386a433a13fba952040f7c59b3fe80dcb354913a7bfdd3287bd9c2fa73f169050bc48b59abfd2aed99e747aa3bfc8af696355de77bf",
    "8fce68e1f6cd8b7fcea6acedd9c5ea26626d5e908de9032fc881c9a731b8b5e6",
    "4d08deb0c40b949bc5eac495b2542f51f91a85c7d7b03cc55f7cdc3692db0c9e"
  ],
  [
    "highshelf=gain=3.5:frequency=100:precision=f64",
    "d01860ad4386cabfd01860ad4386cabf7dc5fb8185e7c0bf944ca96b18eabbbf9c58d2012275aebf704d0ee4b7e78cbfd8b84e939201863fa226f13b2ceeb33fa584947b2a2fb43f9c7957f17164c53fb5f8e02f818fc23f8a8760c7697dc7bf0ec10b7aa0cdca3fe08e210fd608b6bfc8ddddf6ce27c5bf70f1be71f8c1803f",
    "0942167d1d62c05130d29b87440586c15d740b407da2250d3bc2f1442210e6f0",
    "029ed72b3719186b1c34986101dce27792b6a07db37a93c93ebffd5cb873b252"
  ],
  [
    "treble=gain=12:frequency=100:precision=f64",
    "83346589673ae1bf83346589673ae1bfd2d99c614a49d4bf605c865f3375d0bf4cc13bfac590bcbf003c92a50ed06b3f7ab4d9d4f00bb43f6e9cee97c03bcf3fa7310be96736d03faa5106e5b4cbdd3f2884af1c8881da3f7cfb1f63eeecddbfb40e4b6967f8e13f104c471ffea9c8bfb0ad8a63542cdcbfe06f02d7b3b0af3f",
    "cee6432ff1f266e92a3c33cdc5d1f28b3a58bebcb579c49cad00da802a0aa65e",
    "23626db99f856a4d190af3dc5255a18000b1370975ee0cdb1ecab97df6d43dad"
  ],
  [
    "highshelf=gain=0:frequency=100:precision=f64",
    "000000000000c2bf000000000000c2bf000000000000b8bf000000000000b4bf000000000000a8bf00000000000090bf0000000000000000000000000000a83f000000000000a83f000000000000bc3f000000000000b83f020000000000c0bf000000000000c23f0a0000000000b0bf000000000000bcbf000000000000aebc",
    "31abda9174ca5bc787f46da82d64b383f3c5513ea46232bf8aa616578410f05f",
    "087d915299c9f960dcedfc089cb2cec6f4dbb1ceecb21f0e8f49cb5c21d37ac2"
  ]
] as const) {
  for (const format of ["f64le", "s16le"]) it(`matches native shelf gain conversion for ${filter} (${format})`, async () => {
    const fs = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in", "-af", filter, "-f", format, "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, fs);
    assert.equal(result.exitCode, 0, stderr);
    const output = fs.readFileSync("/out") as Buffer;
    assert.equal(output.length, 257 * 2 * (format === "f64le" ? 8 : 2));
    if (format === "f64le") {
      assert.equal(output.subarray(0, expected.length / 2).toString("hex"), expected);
      assert.equal(createHash("sha256").update(output.subarray(0, 256 * 2 * 8)).digest("hex"), doubleHash);
    } else {
      assert.equal(createHash("sha256").update(output).digest("hex"), pcmHash);
    }
  });
}
