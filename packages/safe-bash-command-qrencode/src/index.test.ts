import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createQrencodeCommand } from "./index.js";

// SHA-256 of exact stdout independently recorded from qrencode 4.1.1.
const renderersHashes: Record<string, string> = {
  "ASCII-0": "9e341cecaa7238ce3ded20d1ff635b248441cce9be04b1449e919f7793364eaf",
  "ASCII-1": "a463661e939c36bc7508b4b4ad085e55c1784db58c5a5bf6ff97638f96abe322",
  "ASCII-2": "e561af2f38b7bb8f2082fb62132309420bf282f3ba25bb536fd1e647342a3a09",
  "ASCII-3": "c2dec1cd7e1d86363837d103c302aa318c9de5f3403eb3696c34e117d63a627f",
  "ASCIIi-0": "1fd6f8677e0db9c0c2b375f85905d39a66e6de3f4d162194fda303507d7ba689",
  "ASCIIi-1": "8e7dca0f9ea133f053ae9d1d9c7feecd7644d8cac852a023f4bcbb351b02df8d",
  "ASCIIi-2": "a381714d67159228074efa79e9e4ff4d9c7a6c3a3a31dcf22b25ae8c42262bbc",
  "ASCIIi-3": "ecdbe04c83015325c5dff004f85207c8ca094cd8034811c29c06ffb2b946bb0e",
  "UTF8-0": "f6ab440b10db8e29e665f17c547de76767e4e90a2d7963cacc61f2a638d861d2",
  "UTF8-1": "10de0d69b78619c02f4b75ade911b354f0052c9ab838fe59da0521285a6478df",
  "UTF8-2": "69c56977e261456f362ae302b99bd0626f30899e5377f46223a5cbeed9d4d1bd",
  "UTF8-3": "5da026b70129b9d1a32ad9726dc44c16591edf84862f1c9bc8b860af64e243c8",
  "UTF8i-0": "7102150c44138a40b74d051c8e40acf66f40ac7efee047f764672caa1aead0e4",
  "UTF8i-1": "8daccb6510f72424a50e1f13d11270b2b41348842fb9eeb292bc536ce9ef74ed",
  "UTF8i-2": "b3d5fa997c84f5838137756a9a256f974e1ab7060ab49319b9e143ac54c6b021",
  "UTF8i-3": "92c0229e3a50db27ec9f914d5fc2555891808c1c0d9ad0c2c288e526fc0731f6",
  "ANSI-0": "c0692b3e1fb0e48c07fb5125bcee876e478114d406442f0a84d6d73846173681",
  "ANSI-1": "8fbdb4eb19bcf9df81e46acb33d144aa69a332871e0004a53e84254b67fa3047",
  "ANSI-2": "996339977b289176d8bd61245ff9c2aebf2376610f12cae4f0b302f8f636a28d",
  "ANSI-3": "0aaa459993eca660bd57f4734375f0bd271bcc995c54ad215a26e58cd5ab655e",
  "ANSI256-0": "a4ebe504c7c21ee2013dbc5fdfc6c1ca4765f7393f7426d12aedbc48b7f376b4",
  "ANSI256-1": "471b354b69a0963df3d92f8e850749f6445a520d6c3613cce2db2f4cf727be2c",
  "ANSI256-2": "6d4e9b5b4ceb84d1a790a1c1fe48ce0df8486a74a498883fbbf22c7fa2bed4de",
  "ANSI256-3": "af684ecf70e03b69d418c4443dae31cf05864ab7d45b1248aa0fe45f61364b46",
  "ANSIUTF8-0": "f29d61b9bcaaa1cf274d694bfd93a3bb654cafd435077a7da8a8373dbd4dae06",
  "ANSIUTF8-1": "66813cea74a81e68a9ec4d9a14d4efc3843d00f3a03960f7431e269e7fea60c4",
  "ANSIUTF8-2": "c6bd30736cfd8951b4a28e7960bca0397fe8dca310c15a67579b0b13efe88bc3",
  "ANSIUTF8-3": "0a5e4e56c42ca19e29c765f1f366f31bde86cfa95f28204ff8e4b3d95b2e6dfe",
  "ANSIUTF8i-0": "2d2c13923fe305d2d600ef73e0ec31c6fd3c12cb53bc57778a3d26b5a4a33c32",
  "ANSIUTF8i-1": "4a62223a40680622572daf5ad01c792c4fde10e0451849f5cc142ac196263cce",
  "ANSIUTF8i-2": "da5e0b32da68e526c1eee71a0a0f0a8e0612db3ca6c30cd1e4c7ccd84017e315",
  "ANSIUTF8i-3": "96c66833d0af0207e4ce3ff091458ecf4700967c174343a28cc50a0c5e5c43ab",
  "ANSI256UTF8-0": "df9087d09e9eb9c15162d087ad5b5691e07d0b57b9be7b6252efc129b781164f",
  "ANSI256UTF8-1": "7856b895baf436b0a85aa1bb8c374be8f9255d408769f936738bb32580bf6a35",
  "ANSI256UTF8-2": "b42ab81383f471f10819034e0291af75146e233897b0a62e3ad60bf1bb2845ab",
  "ANSI256UTF8-3": "5c514d05dcfee79b12e7b7ccad70e7e9d995554af0a59a4b24a94da23cdb4c4d"
};
const stdinHashes: Record<string, string> = {
  "-8": "3d95331f6444e8f7650ff4d108b5aacf670cd8543b8fcfde0a989f0ddc00d03f",
  "-k": "29c1de2a5492898ae16ed448347901a012cdac048e9a3951996f19e4d034be0c",
  "-k -i": "8fd63e54d31cd5a6ce638ff44aba251e6e572df98c737f09343e07bebd1b2d89",
  "-i": "f427fc81b533f0d9dd3239104ca53bed3755de5193af290d1010f6dea3b6851e",
  "-v 3": "549c4fc6ab509fe1ae1af440c9ef5301a7674aef3f4de4f41aa6e2cf2ed899e6"
};

async function run(
  args: string[],
  input: string | Uint8Array = "",
  extra: Partial<CommandContext> = {},
  limits = {}
) {
  const output: Uint8Array[] = [],
    errors: Uint8Array[] = [];
  const fs = createMemoryFuseFileSystem();
  const result = await createQrencodeCommand({ limits }).execute({
    command: "qrencode",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs: extra.fs ?? fs,
    stdin: toByteSource(input),
    stdout: {
      async write(b) {
        output.push(b.slice());
      }
    },
    stderr: {
      async write(b) {
        errors.push(b.slice());
      }
    },
    signal: new AbortController().signal,
    ...extra
  });
  return { ...result, fs, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString() };
}

test("all terminal renderers agree with recorded native output", async () => {
  for (const type of ["ASCII", "ASCIIi", "UTF8", "UTF8i", "ANSI", "ANSI256", "ANSIUTF8", "ANSIUTF8i", "ANSI256UTF8"]) {
    for (const margin of ["0", "1", "2", "3"]) {
      const args = ["-t", type, "-m", margin, "--micro", "12345"];
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(createHash("sha256").update(result.stdout).digest("hex"), renderersHashes[`${type}-${margin}`], type + " margin " + margin);
    }
  }
});

test("VFS input, output, PNG colors and density", async () => {
  const { decodeImage } = await import("@poe-code/image-ast/portable");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("HELLO"));
  const result = await run(
    [
      "-r",
      "input",
      "-o",
      "qr.png",
      "-s",
      "2",
      "-m",
      "1",
      "-d",
      "144",
      "--foreground=FF000080",
      "--background=00FF00FF"
    ],
    "",
    { fs }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  const png = decodeImage(await readFuseFile(fs, "/qr.png"));
  assert.equal(png.width, 46);
  assert.equal(png.density, 144);
  assert.deepEqual([...png.data.slice(0, 4)], [0, 255, 0, 255]);
  assert.deepEqual([...png.data.slice((2 * 46 + 2) * 4, (2 * 46 + 2) * 4 + 4)], [255, 0, 0, 128]);
});

for (const type of ["PNG32", "PNG"]) {
  for (const [dpi, ppm] of [[undefined, 2834], [72, 2834], [127, 5000], [300, 11811]] as const) {
    test(`${type} preserves exact resolution at ${dpi ?? "default"} DPI`, async () => {
      const result = await run([
        "-t", type, "-s", "1", "-m", "2", "-o", "-",
        "--foreground=FF000080", "--background=00FF0040",
        ...(dpi === undefined ? [] : ["-d", String(dpi)]), "01234567"
      ]);
      assert.equal(result.exitCode, 0, result.stderr);
      const chunks = new Map<string, Buffer>();
      for (let offset = 8; offset < result.stdout.length;) {
        const length = result.stdout.readUInt32BE(offset);
        chunks.set(result.stdout.toString("ascii", offset + 4, offset + 8),
          result.stdout.subarray(offset + 8, offset + 8 + length));
        offset += length + 12;
      }
      const phys = chunks.get("pHYs");
      assert.ok(phys, "PNG must include pHYs resolution metadata");
      assert.equal(phys.length, 9);
      assert.equal(phys.readUInt32BE(0), ppm);
      assert.equal(phys.readUInt32BE(4), ppm);
      assert.equal(phys[8], 1);
      const header = chunks.get("IHDR")!;
      assert.equal(header[8], type === "PNG32" ? 8 : 1);
      assert.equal(header[9], type === "PNG32" ? 6 : 3);
      const { decodeImage } = await import("@poe-code/image-ast/portable");
      const png = decodeImage(result.stdout);
      assert.equal(png.width, 25);
      assert.equal(png.height, 25);
      assert.deepEqual([...png.data.subarray(0, 4)], [0, 255, 0, 64]);
      const finder = (2 * png.width + 2) * 4;
      assert.deepEqual([...png.data.subarray(finder, finder + 4)], [255, 0, 0, 128]);
    });
  }
}

test("rejects invalid options and admits memory before large output", async () => {
  for (const args of [
    ["-s", "0"],
    ["-v", "41"],
    ["-l", "X"],
    ["--foreground=zzzzzz"],
    ["--micro", "-l", "H"],
    ["-S"],
    ["-t", "bad"]
  ]) {
    assert.notEqual((await run([...args, "hello"])).exitCode, 0, args.join(" "));
  }
  assert.notEqual((await run(["-o", "/huge.png", "-s", "1000000", "hello"])).exitCode, 0);
  assert.notEqual((await run(["-t", "SVG", "hello"], "", {}, { maxMemoryBytes: 64 })).exitCode, 0);
});

test("pre-abort preserves reason and avoids input/output", async () => {
  const controller = new AbortController(),
    reason = { cancelled: true };
  controller.abort(reason);
  await assert.rejects(
    run(["-t", "ASCII", "hello"], "", { signal: controller.signal }),
    (e) => e === reason
  );
});

test("structured append creates numbered VFS symbols", async () => {
  const result = await run(["-S", "-v", "1", "-8", "-o", "/qr.svg", "-t", "SVG"], "x".repeat(40));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok((await readFuseFile(result.fs, "/qr-01.svg")).length);
  assert.ok((await readFuseFile(result.fs, "/qr-03.svg")).length);
});

// Counts and ordered RGBA pixel hashes recorded from qrencode 4.1.1.
// Native images were independently decoded to verify complete input reconstruction.
for (const [count, mode, total, hash] of [
  [17, "-k", 1, "7db654fbc5cbe0455b68b5a9031697805aab0ec9d65de8549dd521a9b1dfab64"],
  [18, "-k", 1, "39bbe5871de5cafb72addba06f4e648f497f424e70c92ad6b39ff9e907f48a11"],
  [34, "-k", 2, "23670e0d89a0ac7b7c422ef1bc30864956a71f733bb6fefb58b3e47ee28c7c6d"],
  [35, "-k", 2, "1d9aa7fcd8756a8034320a193ae41d1f4f94c291b3a4fa40c0326544b71b160f"],
  [36, "-k", 2, "7e20f79f80fb2a6dd9125119dd86159b7da6c1ff8ed8104b6f08dcaac5c71906"],
  [37, "-k", 3, "702a03ac5cf5cc8e102d7fbe04f7e5e42868d47e5f27902f410d028ed48d86b8"],
  [277, "-k", 16, "c9493ca550acead1433d3916acd577bcae4e0e5ba2aba55f7783a1f846f6faac"],
  [278, "-k", 16, "f84090867276fbfb8b033e93944d11e1c8927f79cfd12d7f42bbf3c1f7cd5452"],
  [279, "-k", 16, "e7a911221004b5696a27ba3819bd77b5b20ef0d12ef2a4a6ecb048d77fce75c8"],
  [280, "-k", 16, "239029a2936b0026af713af8d1e4c27fcb10dd1a7335f9fd6b9a88a0b90515ea"],
  [281, "-k", 16, "53847d110e10461348e84b3d95de52405c4f35bd89caf12251d0f7c2a49b81b7"],
  [282, "-k", 16, "425cdace9fbfc8aec345c82a158712b223a3e8d513edc28fbbae84ed0115703c"],
  [283, "-k", 16, "298d1f8510d684477075e42239ee5b2d7a392995036550c838de0b0cf58a002c"],
  [284, "-k", 16, "2d8a1e1c63e9a2a6709fc608094bf5e36d50f7463ba55a9515c22ec3ccff06f4"],
  [285, "-k", 16, "b896687997fb0f442807caa083efec24dae775acb31502aaecac51f6e8fd9234"],
  [286, "-k", 16, "4dd50961bede218172be985b6dd4495f7f13d79d1582d43b31f05508b95857f2"],
  [287, "-k", 16, "ba309977153d0fa933ae1872d606899f9a59a194f3248cd7daae9fa27d4232ce"],
  [288, "-k", 16, "e535620d5188cc345feaf0ca2c18ce0e54b1a16ac731dd1b58fcf62b647a65ec"],
  [35, "-8", 3, "052725584e45185105c7d40db1c16131b41fdfa1c93aef33097c8f5576c2d42b"]
] as const) {
  test(`structured ${mode} preserves ${count} Kanji characters in ${total} images`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.bin", Buffer.from("93fa".repeat(count), "hex"));
    const result = await run(["-S", "-v", "2", mode, "-r", "/input.bin", "-o", "/code.png"], "", { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    const files = (await readFuseDirectory(fs, "/"))
      .map(entry => new TextDecoder().decode(entry.name)).filter(name => name.endsWith(".png")).sort();
    assert.equal(files.length, total);
    const { decodeImage } = await import("@poe-code/image-ast/portable");
    const hashes = [];
    for (let index = 0; index < total; index++) {
      assert.equal(files[index], `code-${String(index + 1).padStart(2, "0")}.png`);
      const png = decodeImage(await readFuseFile(fs, "/" + files[index]));
      assert.equal(png.width, 99);
      assert.equal(png.height, 99);
      hashes.push(createHash("sha256").update(png.data).digest("hex"));
    }
    assert.equal(createHash("sha256").update(hashes.join("\n")).digest("hex"), hash);
  });
}

// Structured control images recorded from qrencode 4.1.1.
for (const [name, input, flags, version, level, total, hash] of [
  ["mixed ASCII and Kanji", Buffer.from("61" + "93fa".repeat(35), "hex"), ["-k"], "2", "L", 3,
    "3c3ceaf318097a286c70f86e831d29ff9955eca997e2564a96a2cc6cc793cab2"],
  ["ASCII with Kanji enabled", Buffer.from("Hello world! ".repeat(5)), ["-k"], "2", "L", 3,
    "444d44401bf9023fbfa6abf6686bdee15208256749395fe70ef9c91ed7c3313f"],
  ["binary and NUL", Buffer.from("00ff807f".repeat(15), "hex"), ["-8"], "2", "L", 2,
    "20ffc84b9f13c4ef3883f660e7d964d8ba1c1204ff7d5b603cf5ec5ccc0cf09b"],
  ["byte mode overrides Kanji", Buffer.from("93fa".repeat(35), "hex"), ["-k", "-8"], "2", "L", 3,
    "052725584e45185105c7d40db1c16131b41fdfa1c93aef33097c8f5576c2d42b"],
  ["higher error correction", Buffer.from("93fa".repeat(35), "hex"), ["-k"], "3", "Q", 2,
    "96b7452fbab8a80d3f2398a22b6bf0e3dd16e35ee80816894fe2801b22be4c2d"],
  ["incomplete Kanji tail", Buffer.from("93fa".repeat(35) + "93", "hex"), ["-k"], "2", "L", 3,
    "9781881141e1f646f31ac5564a7d9cde133c5da164ce81468e625c1ced9d7d62"]
] as const) {
  test(`structured append preserves ${name}`, async () => {
    const result = await run(["-S", "-v", version, "-l", level, ...flags, "-o", "/code.png"], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await readFuseDirectory(result.fs, "/")).length, total);
    const { decodeImage } = await import("@poe-code/image-ast/portable");
    const hashes = [];
    for (let index = 0; index < total; index++) {
      const png = decodeImage(await readFuseFile(result.fs, `/code-${String(index + 1).padStart(2, "0")}.png`));
      assert.equal(png.width, (17 + 4 * Number(version) + 8) * 3);
      hashes.push(createHash("sha256").update(png.data).digest("hex"));
    }
    assert.equal(createHash("sha256").update(hashes.join("\n")).digest("hex"), hash);
  });
}

test("structured Kanji rejects a seventeenth symbol without writing partial output", async () => {
  const result = await run(["-S", "-v", "2", "-k", "-o", "/code.png"], Buffer.from("93fa".repeat(289), "hex"));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Input data too large/);
  assert.deepEqual(await readFuseDirectory(result.fs, "/"), []);
});

test("small structured symbols fit a bounded encoding workspace", async () => {
  const result = await run(
    ["-S", "-v", "1", "-8", "-o", "/qr.png"],
    "x".repeat(40),
    {},
    { maxMemoryBytes: 2359296 }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok((await readFuseFile(result.fs, "/qr-03.png")).length);
});

test(
  "raw bytes, Kanji, case folding, minimum and strict versions",
  async () => {
    for (const [args, input] of [
      [["-8"], Uint8Array.from([0, 255, 128, 65])],
      [["-k"], Uint8Array.from([0x93, 0xfa, 0x96, 0x7b])],
      [["-k", "-i"], Uint8Array.from([0x81, 0x61])],
      [["-i"], new TextEncoder().encode("hello world")],
      [["-v", "3"], new TextEncoder().encode("1234")]
    ] as const) {
      const flags = ["-t", "ASCII", "-m", "0", ...args];
      const result = await run(flags, input);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(createHash("sha256").update(result.stdout).digest("hex"), stdinHashes[args.join(" ")]);
    }
    assert.equal((await run(["-8", "-v", "1", "-t", "ASCII"], "x".repeat(30))).exitCode, 0);
    assert.equal(
      (await run(["-8", "-v", "1", "--strict-version", "-t", "ASCII"], "x".repeat(30))).exitCode,
      1
    );
  }
);

test("stdin chunks retain byte ownership and enforce input/output budgets", async () => {
  const chunk = new Uint8Array(1);
  const result = await run(["-8", "-t", "ASCII"], "", {
    stdin: {
      async *[Symbol.asyncIterator]() {
        for (const byte of [65, 66, 67]) {
          chunk[0] = byte;
          yield chunk;
        }
      }
    }
  });
  assert.deepEqual(result.stdout, (await run(["-8", "-t", "ASCII", "ABC"])).stdout);
  assert.equal((await run(["-t", "ASCII"], "abc", {}, { maxInputBytes: 2 })).exitCode, 1);
  assert.equal((await run(["-t", "ASCII", "abc"], "", {}, { maxOutputBytes: 5 })).exitCode, 1);
});

test("cancellation during encoding preserves the reason", async () => {
  const controller = new AbortController(),
    reason = { stop: true };
  const execution = run(["-t", "ASCII"], "1".repeat(7000), { signal: controller.signal });
  setImmediate(() => controller.abort(reason));
  await assert.rejects(execution, (e) => e === reason);
});

// Exact bytes recorded with qrencode/libqrencode 4.1.1; no native tools run in tests.
test("XPM single symbols match recorded native output", async () => {
  for (const [args, hash] of [
    [["--micro", "-s", "1", "-m", "1", "12345"], "8254b6e8858c661bbc57bfe77963c11397333461e079358440fe34cfc1922465"],
    [["hello"], "341562cf8a5fb162e45fbf9521a81467acf8b763949341fe5296eebbc721b521"],
    [["-s", "2", "-m", "1", "--foreground=A1B2C300", "--background=12345680", "hello"], "63035b98433e8505d4bdfb1405186f3c7ce5477e6e916c03c0cedf2650790fd9"],
    [["--micro", "-s", "1", "-m", "0", "12345"], "7d774198d9ba7688d5974d2ca0528bc11ab6af8480e9342295687247fb1c960c"]
  ] as const) {
    const result = await run(["-t", "xpm", ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(createHash("sha256").update(result.stdout).digest("hex"), hash, args.join(" "));
  }
});

test("XPM writes single and numbered structured files", async () => {
  const single = await run(["-t", "XPM", "-o", "/qr.xpm", "hello"]);
  assert.equal(single.exitCode, 0, single.stderr);
  assert.equal(single.stderr, "");
  assert.equal(single.stdout.length, 0);
  assert.equal(createHash("sha256").update(await readFuseFile(single.fs, "/qr.xpm")).digest("hex"),
    "341562cf8a5fb162e45fbf9521a81467acf8b763949341fe5296eebbc721b521");
  const structured = await run(["-t", "XPM", "-S", "-v", "1", "-8", "-s", "1", "-m", "1", "-o", "/qr.xpm"], "x".repeat(40));
  assert.equal(structured.exitCode, 0, structured.stderr);
  assert.equal(structured.stderr, "");
  assert.equal(structured.stdout.length, 0);
  const hashes = [
    "3ce0f69ee8146a2fe2a2059104e3ceb47379fde8eabcb7740ae02ec22de127ed",
    "867765164a8d1581b61a9914e9d419a2b65c38b889b635156d83ca4a2947e90d",
    "a19c0271acebde8bda1a9fe59c7219251e5ea09334bfec095b36e31830396b54"
  ];
  for (let i = 0; i < hashes.length; i++)
    assert.equal(createHash("sha256").update(await readFuseFile(structured.fs, `/qr-0${i + 1}.xpm`)).digest("hex"), hashes[i]);
  await assert.rejects(readFuseFile(structured.fs, "/qr.xpm"), { code: "ENOENT" });
  await assert.rejects(readFuseFile(structured.fs, "/qr-04.xpm"), { code: "ENOENT" });
});

test("XPM enforces memory and byte limits before writing output", async () => {
  for (const [args, limits, message] of [
    [["-s", "1000000"], {}, "memory budget"],
    [["-m", "2147483647"], {}, "memory budget"],
    [["-s", "30"], { maxMemoryBytes: 3 * 1024 * 1024 }, "memory budget"],
    [[], { maxOutputBytes: 100 }, "byte limit"]
  ] as const) {
    const result = await run(["-t", "XPM", "-o", "/qr.xpm", ...args, "hello"], "", {}, limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `qrencode: QR output exceeds ${message}\n`);
    assert.equal(result.stdout.length, 0);
    await assert.rejects(readFuseFile(result.fs, "/qr.xpm"), { code: "ENOENT" });
  }
});

test("strict automatic CLI versions emit the fitting symbol", async () => {
  const input = "x".repeat(30);
  const expected = await run(["-8", "-v", "2", "-t", "ASCII"], input);
  assert.equal(expected.exitCode, 0, expected.stderr);
  for (const version of [[], ["-v", "0"]]) {
    const result = await run(["-8", "--strict-version", "-t", "ASCII", ...version], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, expected.stdout);
  }
});

for (const [version, level] of [["1", "M"], ["2", "Q"]] as const) {
  test(`strict Micro CLI ${version}/${level} fails without writing output`, async () => {
    const result = await run(["--micro", "-v", version, "-l", level, "--strict-version", "-t", "SVG", "-o", "/qr.svg", "1"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "Failed to encode the input data: Input data too large\n");
    assert.equal(result.stdout.length, 0);
    await assert.rejects(readFuseFile(result.fs, "/qr.svg"), { code: "ENOENT" });
  });
}

// qrencode 4.1.1 qrenc.c requires a destination only for PNG_TYPE;
// openFile(NULL) sends PNG32 to stdout, just like an explicit "-".
test("PNG32 defaults to binary stdout without creating files", async () => {
  const implicit = await run(["-t", "PNG32", "HELLO"]);
  assert.equal(implicit.exitCode, 0, implicit.stderr);
  assert.equal(implicit.stderr, "");
  assert.deepEqual([...implicit.stdout.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(implicit.stdout[25], 6); // PNG RGBA color type.
  assert.deepEqual(await readFuseDirectory(implicit.fs, "/"), []);
  const explicit = await run(["-t", "PNG32", "-o", "-", "HELLO"]);
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.equal(explicit.stderr, "");
  assert.deepEqual(implicit.stdout, explicit.stdout);
  const { decodeImage } = await import("@poe-code/image-ast/portable");
  const png = decodeImage(implicit.stdout);
  assert.equal(png.width, 87);
  assert.equal(png.height, 87);
});

test("PNG still requires an explicit output destination", async () => {
  const result = await run(["-t", "PNG", "HELLO"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "No output filename is given.\n");
  assert.equal(result.stdout.length, 0);
  assert.deepEqual(await readFuseDirectory(result.fs, "/"), []);
  const explicit = await run(["-t", "PNG", "-o", "-", "HELLO"]);
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.equal(explicit.stderr, "");
  assert.deepEqual([...explicit.stdout.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test("PNG32 stdout retains the output byte limit", async () => {
  const result = await run(["-t", "PNG32", "HELLO"], "", {}, { maxOutputBytes: 5 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "qrencode: QR output exceeds byte limit\n");
  assert.equal(result.stdout.length, 0);
  assert.deepEqual(await readFuseDirectory(result.fs, "/"), []);
});

// Diagnostics and help recorded from qrencode/libqrencode 4.1.1 with PNG support.
test("verbose reports actual versions and destinations without changing output", async () => {
  for (const [args, version] of [
    [["hello"], 1],
    [["-8", "x".repeat(30)], 2],
    [["--micro", "12345"], 1]
  ] as const) {
    for (const destination of [undefined, "-", "/qr.svg"]) {
      const flags = ["-t", "SVG", ...(destination === undefined ? [] : ["-o", destination]), ...args];
      const quiet = await run(flags);
      const verbose = await run(["--verbose", ...flags]);
      assert.equal(verbose.exitCode, 0, verbose.stderr);
      assert.equal(verbose.stderr, `File: ${destination ?? "(stdout)"}, Version: ${version}\n`);
      assert.equal(quiet.stderr, "");
      assert.deepEqual(verbose.stdout, quiet.stdout);
      if (destination === "/qr.svg")
        assert.deepEqual(await readFuseFile(verbose.fs, destination), await readFuseFile(quiet.fs, destination));
    }
  }
});

test("verbose structured output reports each numbered file", async () => {
  const result = await run(["--verbose", "-S", "-v", "1", "-8", "-t", "SVG", "-o", "/qr.svg"], "x".repeat(40));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, "File: /qr-01.svg, Version: 1\nFile: /qr-02.svg, Version: 1\nFile: /qr-03.svg, Version: 1\n");
  for (const n of [1, 2, 3]) assert.ok((await readFuseFile(result.fs, `/qr-0${n}.svg`)).length);
  await assert.rejects(readFuseFile(result.fs, "/qr.svg"), { code: "ENOENT" });
});

test("short and long help match their distinct reference output", async () => {
  for (const [arg, hash] of [
    ["-h", "184ef10999da4e53f6bcd14677996e030e3854904d624af2b1dc0a27b5624a59"],
    ["--help", "b967f7c14cecd1c9b372b17a43d2c80a3911f6b926b20c18bc2b26c4fb9eeb57"]
  ]) {
    const result = await run([arg!]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(createHash("sha256").update(result.stdout).digest("hex"), hash);
  }
  const empty = await run([]);
  assert.equal(empty.exitCode, 1);
  assert.equal(empty.stdout.length, 0);
  assert.equal(empty.stderr, (await run(["-h"])).stdout.toString());
});

test("unique long-option prefixes work and ambiguous prefixes explain the choices", async () => {
  const abbreviated = await run(["--verb", "--ty=SVG", "--out=-", "--sym=2", "hello"]);
  const full = await run(["--verbose", "--type=SVG", "--output=-", "--symversion=2", "hello"]);
  assert.equal(abbreviated.exitCode, 0, abbreviated.stderr);
  assert.equal(abbreviated.stderr, "File: -, Version: 2\n");
  assert.deepEqual(abbreviated.stdout, full.stdout);
  assert.deepEqual((await run(["--he"])).stdout, (await run(["--help"])).stdout);
  assert.deepEqual((await run(["--vers"])).stdout, (await run(["-V"])).stdout);
  for (const [arg, diagnostic] of [
    ["--ver", "option '--ver' is ambiguous; possibilities: '--version' '--verbose'"],
    ["--s", "option '--s' is ambiguous; possibilities: '--size' '--symversion' '--structured' '--svg-path' '--strict-version'"],
    ["--r", "option '--r' is ambiguous; possibilities: '--read-from' '--rle'"],
    ["--o", "option '--output' requires an argument"],
    ["--verb=x", "option '--verbose' doesn't allow an argument"],
    ["--no-such", "unrecognized option '--no-such'"],
    ["--M", "unrecognized option '--M'"]
  ]) {
    const result = await run([arg!]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.stderr, `qrencode: ${diagnostic}\nTry "qrencode --help" for more information.\n`);
  }
});

test("encoding failures retain upstream diagnostics and leave no output files", async () => {
  for (const args of [
    ["-8", "-v", "1", "--strict-version", "x".repeat(30)],
    ["--micro", "-v", "1", "--strict-version", "hello"],
    ["--micro", "x".repeat(40)],
    ["-S", "-v", "1", "-8", "x".repeat(300)]
  ]) {
    const result = await run(["--verbose", "-t", "SVG", "-o", "/qr.svg", ...args]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.stderr, "Failed to encode the input data: Input data too large\n");
    await assert.rejects(readFuseFile(result.fs, "/qr.svg"), { code: "ENOENT" });
    await assert.rejects(readFuseFile(result.fs, "/qr-01.svg"), { code: "ENOENT" });
  }
});

test("owner memory refusal preserves existing PNG output and its reason", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("HELLO"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("original"));
  const reason = new Error("owner refused QR storage");
  const requests: number[] = [];
  await assert.rejects(run(
    ["-t", "PNG", "-s", "4", "-l", "L", "-v", "0", "-o", "out", "-r", "input"],
    "", { fs, memoryBudget: { reserve(bytes: number) {
      requests.push(bytes);
      if (bytes > 0) throw reason;
      return () => {};
    } } }
  ), error => error === reason);
  assert.ok(requests.some(bytes => bytes > 0));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "original");
});

for (const type of ["PNG", "PNG32", "SVG", "EPS", "XPM", "ASCII"]) {
  test(`${type} retains owner reservations through output and releases every admission`, async () => {
    let live = 0, calls = 0;
    const memoryBudget = { reserve(bytes: number) {
      assert.ok(bytes > 0);
      live += bytes;
      calls++;
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        live -= bytes;
      };
    } };
    const args = ["-t", type, "-o", "-", "-i", "hello"];
    const success = await run(args, "", { memoryBudget, stdout: { async write(bytes) {
      assert.ok(live >= bytes.byteLength, "output stays admitted during publication");
    } } });
    assert.equal(success.exitCode, 0, success.stderr);
    assert.ok(calls >= 2, "encoding and rendering each need admission");
    assert.equal(live, 0);
    const admissions = calls;
    for (let refuse = 1; refuse <= admissions; refuse++) {
      calls = 0;
      const reason = new Error(`refused admission ${refuse}`);
      await assert.rejects(run(args, "", {
        memoryBudget: { reserve(bytes: number) {
          if (calls + 1 === refuse) throw reason;
          return memoryBudget.reserve(bytes);
        } },
        stdout: { async write() { assert.fail("refused storage must not be published"); } }
      }), error => error === reason);
      assert.equal(live, 0);
    }
    for (let cancel = 1; cancel <= admissions; cancel++) {
      calls = 0;
      const controller = new AbortController();
      const reason = new Error(`cancelled admission ${cancel}`);
      await assert.rejects(run(args, "", {
        signal: controller.signal,
        memoryBudget: { reserve(bytes: number) {
          const release = memoryBudget.reserve(bytes);
          if (calls === cancel) controller.abort(reason);
          return release;
        } },
        stdout: { async write() { assert.fail("cancelled output must not be published"); } }
      }), error => error === reason);
      assert.equal(live, 0);
    }
  });
}

test("structured symbols release each render reservation before admitting the next", async () => {
  let live = 0, peak = 0, released = 0;
  const result = await run(["-S", "-v", "1", "-8", "-o", "/qr.png"], "x".repeat(40), {
    memoryBudget: { reserve(bytes: number) {
      live += bytes;
      peak = Math.max(peak, live);
      assert.ok(live <= 4 * 1024 * 1024, "render storage must not accumulate across symbols");
      return () => { live -= bytes; released++; };
    } }
  }, { maxMemoryBytes: 2359296 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok((await readFuseFile(result.fs, "/qr-03.png")).length);
  assert.ok(peak > 0);
  assert.equal(released, 4);
  assert.equal(live, 0);
});

test("encoding, output-limit and sink failures release owner storage", async () => {
  for (const failure of ["encoding", "output-limit", "sink", "cancel-encoding", "cancel-output"]) {
    let live = 0, peak = 0;
    const controller = new AbortController(), reason = new Error(failure);
    const execution = run(
      ["-t", "ASCII", "-v", "1", ...(failure === "encoding" ? ["--strict-version"] : [])],
      "x".repeat(40), {
        signal: controller.signal,
        memoryBudget: { reserve(bytes: number) {
          live += bytes;
          peak = Math.max(peak, live);
          return () => { live -= bytes; };
        } },
        stdout: { async write() {
          assert.ok(live > 0);
          if (failure === "cancel-output") controller.abort(reason);
          if (failure === "sink" || failure === "cancel-output") throw reason;
        } }
      }, failure === "output-limit" ? { maxOutputBytes: 1 } : {}
    );
    if (failure === "cancel-encoding") setImmediate(() => controller.abort(reason));
    if (failure.startsWith("cancel")) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 1);
    assert.ok(peak > 0);
    assert.equal(live, 0, failure);
  }
});
