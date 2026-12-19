import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three-frame byte-exact references recorded with @ffmpeg/core 0.12.10 (FFmpeg 5.1.4).
for (const [format, size, planes, inputHex, expectedHex] of [
  ["yuva420p", "4x4", 8,
    "003c86de44b83aca6814ce966c5042424783cd258eca146cd5115bb3198d0f9f3de9a36b412517171d59a3fb61d557e78531ebb3896d5f5f64a0ea42abe73189f22e78d036aa2cbc5a06c0885e4234343a76c0187ef27404a24e08d0a68a7c7c81bd075fc8044ea60f4b95ed53c749d97723dda57b5f5151",
    "003c86de44b83aca6814ce966c5042424783cd258eca146c775b62886d6a7a804f5464564c4e4a391d59a3fb61d557e78531ebb3896d5f5f64a0ea42abe7318994787fa56e6b7b9d4f5564734d4f4a563a76c0187ef27404a24e08d0a68a7c7c81bd075fc8044ea63f5c9cc2526b98ba6c7281906a6c6773"],
  ["yuva444p", "7x5", 15,
    "004692e43c9afe68d84eca4cd462f69030d68234ecaa6e3808deba9c84726660606672849cbade08386eaaec3482d63090f662d44cca4ed868fe9a3ce4924600c0865224fcdabea8988e8a8c94a2b6d0f0164274acea2e78c81e7adc44b226a020a632c45cfa9e48f8ae6a2cf4c29670503622140c0a0e18283e5a7ca4d2064080c61264bc1a7ee858ce4acc54e27610b05602b46c2aeeb8885e3a1c04f2e6e0e0e6f2041c3a5e88b8ee2a6cb40256b01076e254cc4ace58e87e1abc6412c6804006d2a47c5a3e28180e0a0c142236507096c2f42c6aaef8489efa5cc432a620a026b244dc7a1ec8782eeaac744216f0d0b6a2948c8a8e98a8bedafc245286c0004692e43c9afe68d84eca4cd462f69030d68234ecaa6e3808deba9c84726660606672849cbade08386eaaec3482d63090f662d44cca4ed868fe9a3ce4924600c0865224fcdabea8988e8a8c94a2b6d0f0164274acea2e78c81e7adc44b226a020a632c45cfa9e48f8ae6a2cf4c29670503622140c0a0e18283e5a7ca4d2064080c61264bc1a7ee858ce4acc54e27610b05602b46c2aeeb8885e3a1c04f2e6e0e0e6f204",
    "546294889393c26e6a827e9199b782737a75878fa1977c716c7e848b94796568707f86a1a2a68e6b5e6fa4a4a090747070959b95857a878b86918b7a809da76c888a707ea3beb5a8a18e817a7db3a6958a747578a29a9a8e787981918f9f937c7c8a83809995868e9c6e546277917e74554c626e7f747b43506670707682305469736278892e6280927796a77771747c8b7d548c746e6e847f669a77706f857f6ca8797270867f72b18272677476687a787f7c9076847875746873616e626563566160724d5552454f5f762e363c37496078bc9a8576a08c69b493867ea082609d92958e9d7f628691a59d9b7c65738fababa08a728084969daaacc1848891a0a59ea18d868e9da1887f97838b9a9d725eb28d8ca2ae7a556079918c8d83797078868a939187787482849e9c9780707d7faaa7a784748983b5aaa96f8b96757b88a37984867e8c909a7f7e808896999885797a93a0a3959577708095a092887585698664617c68705c6f565280727964664c4e857c836d5e434a6d7584664d3b537a6a6f68797fa18a7a76676e6b7c9e938f7f867166b2ada7979e784fc8c2b4acaa7b41"],
] as const) {
  test(`bundled ffmpeg blurs selected ${format} ${size} planes across three frames`, async () => {
    const input = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      for (const filter of ["null", "avgblur=sizeX=1:sizeY=2:planes=0", `avgblur=sizeX=1:sizeY=2:planes=${planes}`]) {
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format ${format} -video_size ${size} -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt ${format} -f rawvideo /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const expected = filter.endsWith(`planes=${planes}`) ? Buffer.from(expectedHex, "hex") : input;
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, filter);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
