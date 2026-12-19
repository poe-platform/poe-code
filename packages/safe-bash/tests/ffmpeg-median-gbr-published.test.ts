import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three distinct 5x3 GBR frames. Recorded expectations follow FFmpeg n7.0.2
// vf_median.c and median_template.c: replicated edges and floor percentile rank.
const input = Buffer.from("075099e22b74bd064f98e12a73bc05367fc8115aa3ec357ec71059a2eb3465aef74089d21b64adf63f88d11a6362abf43d86cf1861aaf33c85ce176091da236cb5fe4790d9226bb4fd468fc009529be42d76bf08519ae32c75bebd064f98e12a73bc054e97e02972bbec357ec71059a2eb347dc60f58a1ea1b64adf63f88d11a63acf53e87d019", "hex");
const median = Buffer.from("505099984f747373734fbd7373734f7f7f7f5a5a597f7f7e5a5959a2a27e65aead898965888889893f8888646362abaa868662858586863c8585616091916c6cb59191908f8f6bb4b48f8f7652529b9b9a7675759b9a9a757575734f4f989897737272989797727272a27e7e7e34a27e7e7e7da25958a1a16464adac638887878763d187878763", "hex");

test("bundled ffmpeg median selects original G/B/R planes and preserves unselected bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", input);
  const cases: [string, Buffer][] = [["null", input], ["median=enable=0", input]];
  for (const mask of [0, 1, 2, 4, 8, 15]) {
    const expected = Buffer.from(input);
    for (let frame = 0; frame < 3; frame++) for (let plane = 0; plane < 3; plane++) {
      if (!(mask & (1 << plane))) continue;
      const start = frame * 45 + plane * 15;
      median.copy(expected, start, start, start + 15);
    }
    cases.push([`median=radius=1:radiusV=0:planes=${mask}:percentile=0.5`, expected]);
  }
  for (const [percentile, hex] of [
    [0, "0606060606060605050506060505053511111111101010111110101034341b1b1b1b401b1a1a1a1a1b1a1a1a1a181818183d18171717171817171717232322222223232222224746222222090808080809080808082c0808080806050505050605050505290505050535341010100f0f0f0f100f0f0f0f341a1a1a1a1a1a1a1919191a1a191919"],
    [1, "bde2e2e2e2e1e2e2e2e2e1e1e1bdbcececececc8ececececebececececebf7f7f7f7f7f7f7f7f7f7d2d2f6f6f6f4f4f4f4f4f4f4f4f4f4cfcff3f3f3fefefedad9fefefefdfdfefefefdfdc0c0e4e4e4e3e3e4e4e4e3e3e3e3bfbdbde1e1e1e0e0e1e1e1e0e0e0e0bcecececebebecececebebebebebebebd1f6f6f6f6f5f6f6f6f6f5f5f5d1d0"]
  ] as const) cases.push([`median=radius=127:radiusV=127:planes=15:percentile=${percentile}`, Buffer.from(hex, "hex")]);

  for (const [filter, expected] of cases) {
    const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format gbrp -video_size 5x3 -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt gbrp -f rawvideo /out`);
    assert.equal(result.exitCode, 0, `${filter}: ${result.stderr}`);
    assert.equal(result.stderr, "", filter);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, filter);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input, filter);
  }
});
