import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";

const input = Buffer.concat([
  Buffer.from("P7\nWIDTH 6\nHEIGHT 4\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
  Buffer.from(Array.from({ length: 24 }, (_, i) => {
    const x = i % 6, y = Math.floor(i / 6);
    return [(47 * x + 19 * y) % 256, (13 * x + 71 * y) % 256, (97 * x + 29 * y) % 256, [255, 128, 0, 64][(x + y) % 4]!];
  }).flat()),
]);

// Complete RGBA8 references agreed by ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
const expected = {
  "3x2!": {
    "default": "00002261a2677d70c8578c7f63dcad669cbca384402a354b",
    "beta3": "0000205ca4678070c658888262deae679ebea5853a232b47",
    "beta9": "00042363a1677b6fc9568e7e64dbac659bbba283432e3b4e",
    "alpha1": "0000205ca4678070c758888162deae679ebda5853b232b47"
  },
  "9x7!": {
    "default": "000000ff0f0020e03d147d708757ef0fbc56ff00960f434eb52c78facd38a8dbf449fa7e021002ed131221b03d0b8c3b0000ff007e4a002e9f4c459dba447fead23db09ef831ff4b10401b9a184113532a6d00005b41ff168d654ea3a56c45fdc37186b1e76bdd36ffffff0028714d2effffff00ffb5ff037993ff97928c9ffead893dd7caa86d45e2000200ff00ff000000000018a9001165a7c27480aaf8f495b1c7d4cac13250ff000001009442261ea8285a24e70a1756dbaa706bd5b0e188cf93c994d17061ffffff08ff00ff0e46235687202d37dc1fc70c3459deb4b26ee8adff92fb189484ff001709ff0000ff00ff2752145bc31d0f38ff",
    "beta3": "000000ff0a001ade420e8170ab69ff12f84fff00980e424cb42a77fcd13aabdafd4eff7a001001ed131823b7481f993d17ff29006438002ba14c489ebb4580eed33bb29ee72af04f0d3e1b9a1e45135b264c00006c45ff12876248a0a66d45ffc57186b5ea65f03257000005308f832777a7ff003ca20000788fff9b918da1ffaf8a39e5cebd583fc2001800ed00ff00a098ff03089f000f64a6c67880aaf9f694b2c5d0d0c22a4b00ffff000e8e642d20a5225b21ba001b4fd4a6706cd3b0e78ad096cc8bcc675dffffff01ff00ff0c4c24588f222d39dd21d4003258e4bbb071ebaeff97ff14934fdf001900e70000ff09ff26521154c4190b36ff",
    "beta9": "000000ff100221df3b1379706b41cb0db064ff009712434eb62d7afacd38a7daf347f880020f03ec121020ac3906853d0000ff04885101319f4d459bbb447fe6d23eaf9dfc35ff4a11401b99143f13501e8300005842ff19906651a4a46c44fdc37287ade46dd23880ff3b0021653b31000000049aa7ff0c7a95ff96938d9ef1ad893fd0c99f7547ff000000ff00ff000024000025ac221365a7c17180aaf8f495b1c8d3c6c03853ff3d0003009a32241caa285826f1151858ddab726bd7b0dc88cf92c596d27463ffe8b50dff00ff11442255841f2d37da21c717355adeb1b16ee7adff90f91a9497ff001a23ff0000ff00ff2952135cc01e1038ff",
    "alpha1": "000000ff0a001bdf420f8170aa69ff12f24eff00980e424cb42a77fcd13aaadafc4eff7a001001ed131823b7471e993d1bff1e006639002ba14c489ebb4580eed33bb29ee82af14f0d3e1b9a1e45135b274e00006b45ff12876248a0a66c45ffc47186b5ea66ef3356000005308d7f277ba9ff0039a10000788fff9b918da0ffaf8a3ae5cebc593fc3001800f100ff00a79cff03099f000f64a6c67880aaf9f594b2c5d0d0c22a4b00ffff000d8e622d20a5235b21bc001b50d5a6706cd3b0e78ad096cc8ccc685effffff01ff00ff0c4c24578f222d39dd21d2003258e3bab071ebaeff96ff159351e4001900ea0000ff08ff26521255c4190b36ff"
  }
};

for (const geometry of ["3x2!", "9x7!"] as const) {
  test(`bundled ImageMagick honors Kaiser coefficients for ${geometry}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createMagickCommand();
    try {
      await writeFuseFile(fs, "/in.pam", input);
      for (const [define, key] of [
        [undefined, "default"],
        ["filter:kaiser-beta=3", "beta3"],
        ["filter:kaiser-beta=9", "beta9"],
        ["filter:alpha=3", "beta3"],
        ["filter:kaiser-alpha=1", "alpha1"],
        [`filter:kaiser-beta=${Math.PI}`, "alpha1"],
      ] as const) {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await command.execute({
          command: "magick", args: ["/in.pam", "-filter", "Kaiser", ...(define ? ["-define", define] : []),
            "-resize", geometry, "-depth", "8", "rgba:/out.raw"],
          fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), "");
        assert.equal(Buffer.concat(stdout).length, 0);
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected[geometry][key], define ?? "default");
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
    } finally { await fs.destroy(); }
  });
}

test("shell Kaiser defines retain precedence regardless of order and reset independently", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pam", input);
    for (const [options, key] of [
      ["-define filter:alpha=3 -define filter:kaiser-beta=9", "beta9"],
      ["-define filter:kaiser-beta=9 -define filter:alpha=3", "beta9"],
      ["-define filter:alpha=3 -define filter:kaiser-beta=9 -define filter:kaiser-alpha=1", "alpha1"],
      ["-define filter:kaiser-alpha=1 -define filter:kaiser-beta=9 -define filter:alpha=3", "alpha1"],
      ["-define filter:kaiser-alpha=1 -define filter:kaiser-beta=9 +define filter:kaiser-alpha", "beta9"],
      ["-define filter:kaiser-beta=9 -define filter:alpha=3 +define filter:kaiser-beta", "beta3"],
      ["-set option:filter:alpha 3 +set option:filter:alpha", "default"],
    ] as const) {
      const result = await shell.exec(`magick /in.pam -filter Kaiser ${options} -resize '3x2!' -depth 8 rgba:/out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected["3x2!"][key], options);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
