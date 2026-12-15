import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import { PagedStorage, defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, PdfRetainedPage, decodePng, encodePng, encodeJpeg, cosName, cosStream, cosDict, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync, createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";
function pdf() {
  const doc = PdfDocument.create();
  for (const rotation of [0, 90]) {
    const page = doc.addPage(); dictSet(page.pageDict, "MediaBox", cosArray([0, 0, 17, 19].map(value => cosNumber(value))));
    dictSet(page.pageDict, "Rotate", cosNumber(rotation)); page.drawRect({ x: 2, y: 3, width: 7, height: 8, fill: { r: 0.2, g: 0.7, b: 0.4 } });
  }
  return doc.save();
}
async function fixture(input: Uint8Array, args: string[], stdin = false) {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", input);
  let reads = 0, writes = 0, published = 0; const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      reads++;
      assert.ok(args[3] <= 65536, "reads must stay bounded");
      return fs.read(...args);
    };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      writes++;
      assert.ok(args[3].length <= 65536, "writes must stay bounded");
      return fs.write!(...args);
    };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result = await fs.publish!(...args); published++; return result; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args), controller = new AbortController();
  const context = { command: "pdftoppm", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array, void, unknown> { if (!stdin) return; const buffer = new Uint8Array(37); for (let at = 0; at < input.length; at += 37) { const size = Math.min(37, input.length - at); buffer.set(input.subarray(at, at + size)); yield buffer.subarray(0, size); } })(),
    stdout: { async write(bytes: Uint8Array) { await Promise.resolve(); stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  return { fs, context, controller, stdout, stderr, counts: () => ({ reads, writes, published }), async clean() { assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); } };
}
test("retained invoice rendering evaluates once across tiles and preserves the complete image", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([144, 144]);
  page.drawRect({ x: 5, y: 5, width: 134, height: 134, fill: { r: 0.9, g: 0.95, b: 0.9 } });
  page.drawText("INVOICE", { x: 10, y: 120, size: 16 });
  page.drawText("Total: $430.44", { x: 10, y: 20, size: 12 });
  const input = doc.save(), args = ["-png", "-r", "150", "in.pdf", "out"], files = new Map([["in.pdf", input]]);
  const expected = await runPdftoppmCli(args, files), f = await fixture(input, args);
  const evaluate = vi.spyOn(PdfRetainedPage.prototype, "evaluateSteps");
  try {
    assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(await readFuseFile(f.fs, "/out-1.png"), files.get("out-1.png"));
    assert.equal(evaluate.mock.calls.length, 1);
    assert.equal(f.counts().published, 1); await f.clean();
  } finally { evaluate.mockRestore(); }
});
test.each([
  { size: [612, 792], flags: ["-scale-to", "800"], expected: [619, 800] },
  { size: [595.28, 841.89], flags: ["-scale-to", "800"], expected: [566, 800] },
  { size: [612, 792], flags: [], expected: [1275, 1650] },
  { size: [612, 792], flags: ["-r", "72"], expected: [612, 792] },
  { size: [595.28, 841.89], flags: [], expected: [1241, 1754] },
  { size: [595.28, 841.89], flags: ["-r", "72"], expected: [596, 842] },
])("renders every tile of $size at $flags with native dimensions", async ({ size, flags, expected }) => {
  const doc = PdfDocument.create();
  const page = doc.addPage(size as [number, number]);
  page.drawRect({ x: 0, y: 0, width: size[0]!, height: size[1]!, fill: { r: 0, g: 0, b: 0 } });
  const input = doc.save(), args = ["-png", "-singlefile", ...flags, "in.pdf", "page"];
  const f = await fixture(input, args);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  const bitmap = decodePng(await readFuseFile(f.fs, "/page.png"));
  assert.deepEqual([bitmap.width, bitmap.height], expected);
  // The final row must actually render, rather than merely reporting a size.
  const lastRow = bitmap.data.subarray((bitmap.height - 1) * bitmap.width * 4);
  assert.ok(lastRow.some((value, index) => index % 4 !== 3 && value < 255));
  const files = new Map([["in.pdf", input]]);
  assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
  assert.deepEqual(decodePng(files.get("page.png")!), bitmap);
  await f.clean();
});
test.each([
  { flags: ["-scale-to", "800"], size: [619, 800], cairoSize: [619, 801] },
  { flags: ["-scale-to", "600"], size: [464, 600], cairoSize: [464, 600] },
  { flags: [], size: [1275, 1650], cairoSize: [1275, 1650] },
  { flags: ["-r", "72"], size: [612, 792], cairoSize: [612, 792] },
])("renders every Letter page tile with $flags", async ({ flags, size, cairoSize }) => {
  const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
  page.drawRect({ x: 0, y: 0, width: 612, height: 12, fill: { r: 1, g: 0, b: 0 } });
  const input = doc.save();
  for (const [cli, command, expected] of [
    [runPdftoppmCli, createPdftoppmCommand(), size],
    [runPdftocairoCli, createPdftocairoCommand(), cairoSize],
  ] as const) {
    const args = ["-png", "-singlefile", ...flags, "in.pdf", "out"];
    const f = await fixture(input, args), files = new Map([["in.pdf", input]]);
    assert.equal((await command.execute(f.context)).exitCode, 0);
    assert.equal((await cli(args, files)).exitCode, 0);
    for (const bytes of [await readFuseFile(f.fs, "/out.png"), files.get("out.png")!]) {
      const image = decodePng(bytes);
      assert.deepEqual([image.width, image.height], expected);
      const at = ((image.height - 2) * image.width + Math.floor(image.width / 2)) * 4;
      assert.deepEqual(Array.from(image.data.subarray(at, at + 4)), [255, 0, 0, 255]);
    }
    await f.clean();
  }
});
test("Poppler resolves general and per-axis DPI after parsing every flag", async () => {
  const doc = PdfDocument.create();
  doc.addPage([288, 144]);
  const input = doc.save();
  for (const [cli, command] of [[runPdftoppmCli, createPdftoppmCommand()], [runPdftocairoCli, createPdftocairoCommand()]] as const) {
    for (const [flags, size] of [
      [["-r", "72", "-rx", "36"], [288, 144]],
      [["-ry", "18", "-rx", "36", "-r", "72"], [144, 36]],
      [["-ry", "18", "-rx", "150", "-r", "72"], [288, 144]],
      [["-ry", "18", "-r", "72", "-r", "0"], [600, 36]],
      [["-rx", "0.25", "-ry", "0.75"], [1, 2]],
    ] as const) {
      const args = ["-png", "-singlefile", ...flags, "in.pdf", "page"];
      const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
      assert.equal((await cli(args, files)).exitCode, 0);
      assert.equal((await command.execute(f.context)).exitCode, 0);
      for (const bytes of [files.get("page.png")!, await readFuseFile(f.fs, "/page.png")]) {
        const { width, height } = decodePng(bytes);
        assert.deepEqual([width, height], size, flags.join(" "));
      }
      await f.clean();
    }
  }
});
test("pdftocairo applies raster DPI along the rotated output axes", async () => {
  for (const rotation of [90, 270] as const) {
    const doc = PdfDocument.create(), page = doc.addPage([12, 8]);
    page.setRotation(rotation);
    page.drawRect({ x: 2, y: 2, width: 4, height: 4, fill: { r: 0, g: 0, b: 0 } });
    const input = doc.save(), top = rotation === 90 ? 2 : 6;
    for (const flags of [["-rx", "144", "-ry", "72"], ["-scale-to-x", "16", "-scale-to-y", "12"]]) {
      const args = ["-png", "-singlefile", ...flags, "in.pdf", "page"];
      const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
      assert.equal((await runPdftocairoCli(args, files)).exitCode, 0);
      assert.equal((await createPdftocairoCommand().execute(f.context)).exitCode, 0);
      for (const bytes of [files.get("page.png")!, await readFuseFile(f.fs, "/page.png")]) {
        const { width, height, data } = decodePng(bytes);
        assert.deepEqual([width, height], [16, 12]);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const value = x >= 4 && x < 12 && y >= top && y < top + 4 ? 0 : 255;
          assert.deepEqual(Array.from(data.subarray((y * width + x) * 4, (y * width + x + 1) * 4)), [value, value, value, 255]);
        }
      }
      await f.clean();
    }
  }
});

test("Poppler scales a subpoint page by its actual dimensions", async () => {
  const doc = PdfDocument.create();
  doc.addPage([0.5, 0.75]);
  const input = doc.save();
  for (const [cli, command] of [[runPdftoppmCli, createPdftoppmCommand()], [runPdftocairoCli, createPdftocairoCommand()]] as const) {
    for (const [flags, size] of [[["-scale-to", "13"], [9, 13]], [["-scale-to-x", "15", "-scale-to-y", "17"], [15, 17]]] as const) {
      const args = ["-png", "-singlefile", ...flags, "in.pdf", "page"];
      const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
      assert.equal((await cli(args, files)).exitCode, 0);
      assert.equal((await command.execute(f.context)).exitCode, 0);
      for (const bytes of [files.get("page.png")!, await readFuseFile(f.fs, "/page.png")]) {
        const { width, height } = decodePng(bytes);
        assert.deepEqual([width, height], size);
      }
      await f.clean();
    }
  }
});
test("renders an embedded fax scan like Poppler pdftoppm at 72 dpi", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([19, 7]);
  const scan = doc.cos.allocateObject(cosStream(Buffer.from("935cdc6ed249622466a0cd66ba492a4925001001", "hex"), {
    compress: false, dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"),
      Width: cosNumber(19), Height: cosNumber(7), ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(1),
      Filter: cosName("CCITTFaxDecode"), DecodeParms: cosDict({K: cosNumber(-1), Columns: cosNumber(19), BlackIs1: {kind:"boolean",value:true}}) })
  }));
  page.setRawContentStream(`q 19 0 0 7 0 0 cm /${page.ensureXObjectResource(scan)} Do Q`);
  const input = doc.save(), args = ["-gray", "-singlefile", "-r", "72", "in.pdf", "page"];
  const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
  assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  const expected = "50350a313920370a3235350a00000000000000000000000000000000000000dfdf150000009bdfdf630000004ddfdfb20000ff480600008febff8b1c00004bd5ffcf330000ffa39f9f9fe7ffffc59f9f9fc5ffffe79f9f9f7f7f7febffffa57f7f7fbfffffd27f7f7f92ff000055e6ffb72f000034afffd86700001277ff003cebffcc2f000026a8ffe27200000f65fff8";
  for (const bytes of [files.get("page.pgm")!, await readFuseFile(f.fs, "/page.pgm")]) assert.equal(Buffer.from(bytes).toString("hex"), expected);
  await f.clean();
});
test("pdftoppm interpolates the color channels of an upright JPEG like Poppler", async () => {
  const { readFileSync } = await import("node:fs");
  const doc = PdfDocument.create(), page = doc.addPage([17, 13]);
  const photo = doc.embedJpg(readFileSync(new URL("./fixtures/pdf-ast/jpeg-rgb-direct.jpg", import.meta.url)));
  page.drawImage(photo, { x: 0, y: 0, width: 17, height: 13 });
  const input = doc.save(), args = ["-r", "72", "-singlefile", "in.pdf", "page"];
  const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
  assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  const offset = "P6\n17 13\n255\n".length + (4 * 17 + 3) * 3;
  for (const bytes of [files.get("page.ppm")!, await readFuseFile(f.fs, "/page.ppm")]) {
    assert.ok([31, 63, 58].every((v, i) => Math.abs(bytes[offset + i]! - v) <= 1));
  }
  await f.clean();
});
for (const flags of [["-svg"], [], ["-gray"], ["-mono"], ["-png"], ["-jpeg"], ["-jpegcmyk"], ["-tiff"], ["-png", "-gray"], ["-tiff", "-tiffcompression", "lzw"], ["-rx", "90", "-ry", "47", "-x", "2", "-W", "9"]]) {
  test(`retained rendering matches bytes without whole input or output: ${flags.join(" ")}`, async () => {
    const input = pdf(), args = [...flags, "in.pdf", "out"], files = new Map([["in.pdf", input]]); const expected = await runPdftoppmCli(args, files);
    const f = await fixture(input, args); assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, expected.exitCode);
    for (const [name, bytes] of files) if (name !== "in.pdf") assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr); assert.equal(f.counts().published, 2); await f.clean();
  });
}
test("retained rendering accepts reused stdin and streams multiple images to a slow sink", async () => {
  const input = pdf(), args = ["-png", "-", "-"]; const expected = await runPdftoppmCli(args, new Map([["-", input]])); const f = await fixture(input, args, true);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0); assert.deepEqual(new Uint8Array(Buffer.concat(f.stdout)), expected.stdoutBytes);
  assert.equal(f.counts().published, 0); await f.clean();
});
for (const flags of [["-f", "9"], ["-q", "-f", "9"], ["-f", "2", "-singlefile", "-forcenum", "-setpageno", "7", "-sep", "_", "-progress"], ["-e", "-singlefile", "-scale-to", "20"], ["-o", "-scale-to-x", "20", "-scale-to-y", "-1"]]) {
  test(`retained rendering preserves selection and diagnostics: ${flags.join(" ")}`, async () => {
    const input = pdf(), args = [...flags, "in.pdf", "out"], files = new Map([["in.pdf", input]]); const expected = await runPdftoppmCli(args, files);
    const f = await fixture(input, args); assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, expected.exitCode);
    for (const [name, bytes] of files) if (name !== "in.pdf") assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr); await f.clean();
  });
}
test("retained renderer rejects input budget before payload reads and publication", async () => {
  const input = pdf(), f = await fixture(input, ["in.pdf", "out"]);
  await assert.rejects(async () => createPdftoppmCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(f.context));
  assert.deepEqual(f.counts(), { reads: 0, writes: 0, published: 0 }); await f.clean();
});
test("retained renderer propagates sink failures and cleans staged pages", async () => {
  const f = await fixture(pdf(), ["in.pdf", "-"]), reason = { reason: "sink closed" };
  f.context.stdout.write = async () => { throw reason; };
  await assert.rejects(async () => createPdftoppmCommand().execute(f.context), error => error === reason); await f.clean();
});
test("retained renderer cancels stdin with primary error identity and no publication", async () => {
  const input = pdf(), f = await fixture(input, ["-", "out"], true), reason = { reason: "input cancelled" }; let closed = false;
  f.context.stdin = (async function* () { try { yield input.subarray(0, 31); f.controller.abort(reason); yield input.subarray(31); } finally { closed = true; } })();
  await assert.rejects(async () => createPdftoppmCommand().execute(f.context), error => error === reason); assert.equal(closed, true);
  assert.equal(f.counts().published, 0); await f.clean();
});
test("retained renderer keeps an existing destination after a partially accepted publication write fails", async () => {
  const f = await fixture(pdf(), ["-singlefile", "in.pdf", "out"]); await writeFuseFile(f.fs, "/out.ppm", new TextEncoder().encode("old image"));
  const base = f.context.fs;
  f.context.fs = new Proxy(Object.create(base) as typeof base, { get(_target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const source = args[2];
      args[2] = (async function* () { for await (const bytes of source) { yield bytes; throw Object.assign(new Error("partial publication write"), { code: "EIO" }); } })();
      return base.publish!(...args);
    };
    const value = Reflect.get(base, key); return typeof value === "function" ? value.bind(base) : value;
  } });
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/out.ppm")), "old image"); assert.equal(f.counts().published, 0); await f.clean();
});
for (const quiet of [false, true]) test(`retained renderer preserves encrypted input diagnostics (quiet=${quiet})`, async () => {
  const doc = PdfDocument.create(); doc.addPage([8, 8]); const input = doc.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } });
  const args = [...(quiet ? ["-q"] : []), "-upw", "wrong", "in.pdf", "out"], expected = await runPdftoppmCli(args, new Map([["in.pdf", input]]));
  const f = await fixture(input, args); assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr); assert.equal(f.counts().published, 0); await f.clean();
});
for (const flags of [["-png"], ["-png", "-gray"], ["-png", "-mono"], ["-jpeg"], ["-tiff", "-mono"], ["-png", "-antialias", "none", "-transp"]]) {
  test(`retained Cairo preserves existing raster bytes and default output names: ${flags.join(" ")}`, async () => {
    const input = pdf(), args = [...flags, "in.pdf"], files = new Map([["in.pdf", input]]), expected = await runPdftocairoCli(args, files);
    assert.equal(expected.exitCode, 0);
    const f = await fixture(input, args); f.context.command = "pdftocairo";
    assert.equal((await createPdftocairoCommand({ limits: { maxInputBytes: input.length } }).execute(f.context)).exitCode, expected.exitCode);
    for (const [name, bytes] of files) if (name !== "in.pdf") assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
    assert.equal(f.counts().published, files.size - 1); await f.clean();
  });
}
test("retained Cairo keeps stdout grayscale semantics with reused input and a slow sink", async () => {
  const input = pdf(), args = ["-png", "-gray", "-", "-"], expected = await runPdftocairoCli(args, new Map([["-", input]]));
  const f = await fixture(input, args, true); f.context.command = "pdftocairo";
  assert.equal((await createPdftocairoCommand({ limits: { maxInputBytes: input.length } }).execute(f.context)).exitCode, 0);
  assert.deepEqual(new Uint8Array(Buffer.concat(f.stdout)), expected.stdoutBytes); await f.clean();
});
test("retained Cairo preserves publication exit code and missing-parent diagnostic", async () => {
  const f = await fixture(pdf(), ["-png", "in.pdf", "/missing/out"]); f.context.command = "pdftocairo";
  assert.equal((await createPdftocairoCommand().execute(f.context)).exitCode, 2);
  assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), "Error opening output file /missing/out-1.png\n");
  assert.equal(f.counts().published, 0); await f.clean();
});

for (const [command, flags] of [
  [createPdftoppmCommand, ["-png"]],
  [createPdftocairoCommand, ["-png"]],
  [createPdftocairoCommand, ["-ps"]],
  [createPdftocairoCommand, ["-eps", "-f", "2", "-l", "2"]],
] as const) test(`retained ${command().name} ${flags[0]} inherits the image cache budget`, async () => {
  const f = await fixture(pdf(), [...flags, "-r", "72", "in.pdf", "-"]);
  const reference = new PagedStorage({ fs: f.fs, cwd: "/", env: {}, signal: f.controller.signal });
  const stores = new Set<PagedStorage>(), evaluate = PdfRetainedPage.prototype.evaluateSteps;
  const spy = vi.spyOn(PdfRetainedPage.prototype, "evaluateSteps").mockImplementation(function (this: PdfRetainedPage, ...args) {
    const storage = args[1]?.imageStorage;
    assert.ok(storage instanceof PagedStorage);
    assert.equal(Reflect.get(storage, "maxPages"), Reflect.get(reference, "maxPages"));
    assert.equal(Reflect.get(storage, "maxPages") * Reflect.get(storage, "pageBytes"), defaultStorageCacheBytes);
    stores.add(storage);
    return evaluate.apply(this, args);
  });
  try {
    assert.equal((await command().execute(f.context)).exitCode, 0);
    assert.ok(stores.size > 0);
    for (const storage of stores) assert.equal(Reflect.get(storage, "pages").size, 0);
    await f.clean();
  } finally { spy.mockRestore(); await reference.close(); }
});

for (const [cairo, format] of [[false, "-png"], [true, "-png"], [true, "-ps"], [true, "-eps"]] as const) for (const failure of ["none", "write", "cancel"]) test(`retained raster spills decoded images to caller storage (Cairo=${cairo}, format=${format}, failure=${failure})`, async () => {
  const document = PdfDocument.create(), page = document.addPage([128, 128]);
  const data = Uint8Array.from({ length: 257 * 257 * 4 }, (_, at) => at % 4 === 3 ? 255 : at * 31 % 256);
  page.drawImage(document.embedPng(encodePng({ width: 257, height: 257, data })), { x: 0, y: 0, width: 128, height: 128 });
  const input = document.save(), args = [format, "-r", "72", "in.pdf", "-"], f = await fixture(input, args);
  const expected = await (cairo ? runPdftocairoCli : runPdftoppmCli)(args, new Map([["in.pdf", input]]));
  const reason = new Error("pixel backing failure");
  const base = f.context.fs; const anonymous = new Set<unknown>(); let spills = 0, closed = 0, largestWrite = 0, pixelWrites = 0;
  let pixels: PagedStorage | undefined;
  f.context.fs = new Proxy(Object.create(base) as typeof base, { get(_target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await base.createAnonymous!(...args); anonymous.add(entry.fh); spills++; return entry;
    };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      largestWrite = Math.max(largestWrite, args[3].length);
      if (pixels && args[1] === Reflect.get(pixels, "descriptor")?.fh) {
        pixelWrites++;
        assert.ok(Reflect.get(pixels, "pages").size <= Reflect.get(pixels, "maxPages"));
        if (failure === "write") throw reason;
        if (failure === "cancel") f.controller.abort(reason);
      }
      return base.write!(...args);
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await base.release(...args); if (anonymous.delete(args[1])) closed++;
    };
    const value = Reflect.get(base, key); return typeof value === "function" ? value.bind(base) : value;
  } });
  const budget = new PagedStorage({ fs: f.fs, cwd: "/", env: {}, signal: f.controller.signal }, 1);
  const evaluate = PdfRetainedPage.prototype.evaluateSteps;
  const spy = vi.spyOn(PdfRetainedPage.prototype, "evaluateSteps").mockImplementation(function (this: PdfRetainedPage, ...args) {
    const storage = args[1]?.imageStorage;
    assert.ok(storage instanceof PagedStorage);
    pixels = storage;
    Reflect.set(storage, "maxPages", Reflect.get(budget, "maxPages"));
    return evaluate.apply(this, args);
  });
  try {
    const execute = async () => (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute(f.context);
    if (failure === "none") {
      assert.equal((await execute()).exitCode, 0);
      assert.deepEqual(new Uint8Array(Buffer.concat(f.stdout)), expected.stdoutBytes);
    } else { await assert.rejects(execute, error => error === reason); assert.equal(f.stdout.length, 0); }
    assert.ok(pixelWrites > 0, "decoded images must spill through injected safe-fs"); assert.equal(closed, spills);
    assert.ok(pixels); assert.equal(Reflect.get(pixels, "pages").size, 0);
    assert.ok(largestWrite <= 65536); await f.clean();
  } finally { spy.mockRestore(); await budget.close(); }
});

for(const args of [["-svg","in.pdf"],["-svg","in.pdf","custom.SVG"],["-svg","-","-"],["-svg","-f","2","in.pdf","out"]])test(`retained Cairo SVG preserves bytes ${args.join(" ")}`,async()=>{const input=pdf(),files=new Map([[args.includes("-")?"-":"in.pdf",input]]),expected=await runPdftocairoCli(args,files),f=await fixture(input,args,args.includes("-"));assert.equal((await createPdftocairoCommand().execute(f.context)).exitCode,expected.exitCode);for(const [name,bytes] of files)if(name!=="in.pdf"&&name!=="-")assert.deepEqual(await readFuseFile(f.fs, "/"+name),bytes);if(expected.stdoutBytes)assert.deepEqual(new Uint8Array(Buffer.concat(f.stdout)),expected.stdoutBytes);await f.clean();});
for(const cairo of [false,true])test(`SVG preserves sink failure identity and removes all staging Cairo=${cairo}`,async()=>{const f=await fixture(pdf(),['-svg','in.pdf','-']),reason=new Error('SVG sink failed');f.context.stdout.write=async()=>{throw reason;};await assert.rejects(async()=> (cairo?createPdftocairoCommand():createPdftoppmCommand()).execute(f.context),error=>error===reason);assert.equal(f.counts().published,0);await f.clean();});

for (const rotation of [0, 90, 180, 270] as const) for (const beforeRotation of [false, true]) {
  for (const [x, y, width, height] of [[100, -1, 100, 67], [-1, 100, 150, 100], [100, 50, 100, 50]] as const) {
    test(`axis scaling rotation=${rotation}, beforeRotation=${beforeRotation}, x=${x}, y=${y}`, async () => {
      const doc = PdfDocument.create(); doc.addPage([216, 144]).setRotation(rotation);
      const input = doc.save();
      const args = ["-png", "-singlefile", "-scale-to-x", String(x), "-scale-to-y", String(y),
        ...(beforeRotation ? ["-scale-dimension-before-rotation"] : []), "in.pdf", "out"];
      const quarter = rotation === 90 || rotation === 270;
      const expected = quarter ? (beforeRotation ? (x === 100 && y === -1 ? [100, 150] : x === -1 ? [67, 100] : [100, 50]) : [height, width]) : [width, height];
      const files = new Map([["in.pdf", input]]);
      assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
      const buffered = decodePng(files.get("out.png")!);
      assert.deepEqual([buffered.width, buffered.height], expected);
      const f = await fixture(input, args);
      assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
      const retained = decodePng(await readFuseFile(f.fs, "/out.png"));
      assert.deepEqual([retained.width, retained.height], expected);
      await f.clean();
    });
  }
}

for (const rotation of [0, 90, 180, 270] as const) for (const [x, y, width, height] of (rotation === 90 || rotation === 270
  ? [[100, -1, 100, 150], [-1, 100, 67, 101], [100, 50, 100, 51]] as const
  : [[100, -1, 101, 67], [-1, 100, 150, 100], [100, 50, 101, 50]] as const)) {
  test(`Cairo targets rotated axes rotation=${rotation}, x=${x}, y=${y}`, async () => {
    const doc = PdfDocument.create(); doc.addPage([216, 144]).setRotation(rotation);
    const input = doc.save(), args = ["-png", "-singlefile", "-scale-to-x", String(x), "-scale-to-y", String(y), "in.pdf", "out"];
    const files = new Map([["in.pdf", input]]);
    assert.equal((await runPdftocairoCli(args, files)).exitCode, 0);
    const buffered = decodePng(files.get("out.png")!);
    assert.deepEqual([buffered.width, buffered.height], [width, height]);
    const sync = runPdftocairoCliSync([...args.slice(0, -1), "-"], new Map([["in.pdf", input]]));
    assert.equal(sync.exitCode, 0);
    const stdout = decodePng(sync.stdoutBytes!);
    assert.deepEqual([stdout.width, stdout.height], [width, height]);
    const f = await fixture(input, args); f.context.command = "pdftocairo";
    assert.equal((await createPdftocairoCommand().execute(f.context)).exitCode, 0);
    const retained = decodePng(await readFuseFile(f.fs, "/out.png"));
    assert.deepEqual([retained.width, retained.height], [width, height]);
    await f.clean();
  });
}

for (const cairo of [false, true]) for (const [pageWidth, pageHeight, scale, width, height] of [
  [220, 160, 128, 128, 94],
  [30, 20.25, 128, 128, 87],
  [220, 160, 100, 100, 73],
  [30, 20.25, 100, 100, 68],
] as const) {
  test(`scaled raster rounds up ${pageWidth}x${pageHeight} to ${scale}, Cairo=${cairo}`, async () => {
    const doc = PdfDocument.create(); doc.addPage([pageWidth, pageHeight]);
    const input = doc.save(), args = ["-png", "-singlefile", "-scale-to", String(scale), "in.pdf", "out"];
    const files = new Map([["in.pdf", input]]);
    assert.equal((await (cairo ? runPdftocairoCli : runPdftoppmCli)(args, files)).exitCode, 0);
    const buffered = decodePng(files.get("out.png")!);
    assert.deepEqual([buffered.width, buffered.height], [width, height]);
    const f = await fixture(input, args);
    f.context.command = cairo ? "pdftocairo" : "pdftoppm";
    assert.equal((await (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute(f.context)).exitCode, 0);
    const retained = decodePng(await readFuseFile(f.fs, "/out.png"));
    assert.deepEqual([retained.width, retained.height], [width, height]);
    await f.clean();
  });
}

for (const cairo of [false, true]) for (const [dpi, width, height] of [
  [36, 15, 11], [72, 30, 21], [96, 40, 27], [150, 63, 43],
] as const) {
  test(`fractional fixture page rounds up at ${dpi} DPI, Cairo=${cairo}`, async () => {
    const input = readFileSync(new URL("./fixtures/pdf-ast/pdfjs-jp2-resetprob.pdf", import.meta.url));
    const args = ["-f", "1", "-l", "1", "-r", String(dpi), "-png", "-singlefile", "in.pdf", ...(cairo ? ["-"] : [])];
    const f = await fixture(input, args);
    f.context.command = cairo ? "pdftocairo" : "pdftoppm";
    assert.equal((await (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute(f.context)).exitCode, 0);
    const retained = decodePng(new Uint8Array(Buffer.concat(f.stdout)));
    assert.deepEqual([retained.width, retained.height], [width, height]);
    const buffered = await (cairo ? runPdftocairoCli : runPdftoppmCli)(args, new Map([["in.pdf", input]]));
    assert.equal(buffered.exitCode, 0);
    const bitmap = decodePng(buffered.stdoutBytes!);
    assert.deepEqual([bitmap.width, bitmap.height], [width, height]);
    await f.clean();
  });
}

for (const format of ["png", "pbm"] as const) for (const retained of [false, true]) {
  test(`monochrome ${format} preserves Poppler midtones (retained=${retained})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
    page.drawRect({ x: 10, y: 10, width: 80, height: 60, fill: { r: 1, g: 0, b: 0 } });
    page.drawRect({ x: 110, y: 10, width: 8, height: 8, fill: { r: 0, g: 0, b: 0 } });
    const input = doc.save(), args = [...(format === "png" ? ["-png"] : []), "-mono", "-r", "72", "-singlefile", "in.pdf", "out"];
    const f = await fixture(input, args), files = new Map([["in.pdf", input]]);
    const result = retained ? await createPdftoppmCommand().execute(f.context) : await runPdftoppmCli(args, files);
    assert.equal(result.exitCode, 0);
    const bytes = retained ? await readFuseFile(f.fs, `/out.${format}`) : files.get(`out.${format}`)!;
    const rgba = format === "png" ? decodePng(bytes).data : undefined;
    const header = new TextEncoder().encode("P4\n200 100\n");
    if (!rgba) assert.deepEqual(bytes.subarray(0, header.length), header);
    const pixel = (x: number, y: number) => rgba ? rgba[(y * 200 + x) * 4]! : (bytes[header.length + y * 25 + (x >> 3)]! & (128 >> (x & 7))) ? 0 : 255;
    // Poppler 26.09.0, pdftoppm -mono -r 72: 3,300 black / 1,500 white.
    const native = [[255, 0, 255, 0], [0, 0, 0, 0], [255, 0, 255, 0], [0, 0, 0, 255]];
    let black = 0;
    for (let y = 30; y < 90; y++) for (let x = 10; x < 90; x++) {
      assert.equal(pixel(x, y), native[y & 3]![x & 3]);
      if (pixel(x, y) === 0) black++;
    }
    assert.equal(black, 3300);
    assert.equal(pixel(0, 0), 255);
    for (let y = 82; y < 90; y++) for (let x = 110; x < 118; x++) assert.equal(pixel(x, y), 0);
    if (retained) await f.clean();
  });
}

test("renders short JPEG samples on the PDF grid in both command paths", async () => {
  const doc = PdfDocument.create();
  const image = doc.embedJpg(encodeJpeg({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }));
  const stream = doc.cos.resolve(image.xobjectRef);
  assert.equal(stream?.kind, "stream");
  if (stream?.kind !== "stream") throw new Error("Missing image");
  dictSet(stream.dict, "Width", cosNumber(200));
  dictSet(stream.dict, "Height", cosNumber(100));
  doc.addPage([200, 100]).drawImage(image, { x: 0, y: 0, width: 200, height: 100 });
  const input = doc.save(), args = ["-png", "-r", "72", "-singlefile", "in.pdf", "out"];
  const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
  assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  for (const bytes of [files.get("out.png")!, await readFuseFile(f.fs, "/out.png")]) {
    const bitmap = decodePng(bytes);
    assert.deepEqual([bitmap.width, bitmap.height], [200, 100]);
    assert.ok(bitmap.data[0]! >= 250);
    assert.ok(bitmap.data[1]! <= 5);
    assert.ok(bitmap.data[2]! <= 5);
    assert.equal(bitmap.data[3], 255);
    // Poppler Splash interpolates the lone decoded sample onto its three neighbors.
    for (const [pixel, rgb] of [[1, [254, 253, 253]], [200, [254, 252, 252]], [201, [254, 254, 254]]] as const) {
      assert.deepEqual(Array.from(bitmap.data.subarray(pixel * 4, pixel * 4 + 4)), [...rgb, 255]);
    }
    for (const [start, end] of [[2, 200], [202, 20000]] as const)
      assert.ok(bitmap.data.subarray(start * 4, end * 4).every(value => value === 255));
  }
  await f.clean();
});

test("Illustrator transparency overlaps retain color through the public command", async () => {
  const input = readFileSync(new URL("./fixtures/pdf-ast/pdfjs-transparency_group.pdf", import.meta.url));
  const f = await fixture(input, ["-f", "1", "-l", "1", "-scale-to", "256", "-singlefile", "-png", "/in.pdf"]);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  assert.equal(Buffer.concat(f.stderr).toString(), "");
  const bitmap = decodePng(Buffer.concat(f.stdout));
  assert.equal(bitmap.width, 256);
  assert.equal(bitmap.height, 192);
  // Poppler 26.08.0 reference. These points lie on subpixel outlines;
  // allow the different curve flattening and 4x4 coverage of our rasterizer.
  for (const [x, y, expected] of [
    [100, 95, [160, 149, 124, 255]],
    [99, 43, [159, 146, 117, 255]],
    [165, 134, [141, 77, 99, 255]],
    [30, 30, [255, 255, 255, 255]],
  ] as const) {
    const actual = bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 4);
    for (let channel = 0; channel < 4; channel++) {
      assert.ok(Math.abs(actual[channel]! - expected[channel]!) <= (x === 30 || channel === 3 ? 0 : 25), `(${x},${y}): ${Array.from(actual)} expected ${expected}`);
    }
  }
  await f.clean();
});

for (const retained of [false, true]) {
  test(`TIFF preserves both resolution axes (${retained ? "retained" : "buffered"})`, async () => {
    const doc = PdfDocument.create(); doc.addPage([612, 792]);
    const input = doc.save(), args = ["-rx", "24", "-ry", "48", "-tiff", "-singlefile", "in.pdf", "out"];
    let bytes: Uint8Array;
    if (retained) {
      const f = await fixture(input, args);
      assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
      bytes = await readFuseFile(f.fs, "/out.tif"); await f.clean();
    } else {
      const files = new Map([["in.pdf", input]]);
      assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
      bytes = files.get("out.tif")!;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ifd = view.getUint32(4, true), tags = new Map<number, number>();
    for (let i = 0; i < view.getUint16(ifd, true); i++) {
      const at = ifd + 2 + i * 12, type = view.getUint16(at + 2, true), value = view.getUint32(at + 8, true);
      tags.set(view.getUint16(at, true), type === 5 ? view.getUint32(value, true) / view.getUint32(value + 4, true) : value);
    }
    assert.deepEqual([tags.get(256), tags.get(257)], [204, 528]);
    assert.deepEqual([tags.get(282), tags.get(283), tags.get(296)], [24, 48, 2]);
  });
}

for (const retained of [false, true]) {
  for (const [flags, expected] of [
    [[], [150, 150]],
    [["-r", "96"], [96, 96]],
    [["-rx", "24", "-ry", "48"], [24, 48]],
    [["-scale-to", "36"], [36, 36]],
  ] as const) {
    test(`JPEG preserves JFIF resolution ${flags.join(" ")} (${retained ? "retained" : "buffered"})`, async () => {
      const doc = PdfDocument.create(); doc.addPage([72, 72]);
      const input = doc.save(), args = [...flags, "-jpeg", "-singlefile", "in.pdf", "out"];
      let bytes: Uint8Array;
      if (retained) {
        const f = await fixture(input, args);
        assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
        bytes = await readFuseFile(f.fs, "/out.jpg"); await f.clean();
      } else {
        const files = new Map([["in.pdf", input]]);
        assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
        bytes = files.get("out.jpg")!;
      }
      assert.equal(new TextDecoder().decode(bytes.subarray(6, 11)), "JFIF\0");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      assert.equal(bytes[13], 1); // Densities are pixels per inch.
      assert.deepEqual([view.getUint16(14), view.getUint16(16)], expected);
    });
  }
}

for (const rotation of [0, 90]) for (const flags of [[], ["-r", "300"]]) test(`Cairo SVG preserves Letter page point dimensions (rotation=${rotation}, flags=${flags})`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
  dictSet(page.pageDict, "Rotate", cosNumber(rotation));
  page.drawRect({ x: 10, y: 20, width: 100, height: 50, fill: { r: 1, g: 0, b: 0 } });
  const input = doc.save(), args = ["-svg", ...flags, "in.pdf", "out.svg"];
  const width = rotation ? 792 : 612, height = rotation ? 612 : 792;
  const header = `width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}"`;
  for (const run of [runPdftocairoCli, runPdftocairoCliSync]) {
    const files = new Map([["in.pdf", input]]);
    assert.equal((await run(args, files)).exitCode, 0);
    assert.ok(new TextDecoder().decode(files.get("out.svg")).includes(header));
  }
  const f = await fixture(input, args); f.context.command = "pdftocairo";
  assert.equal((await createPdftocairoCommand().execute(f.context)).exitCode, 0);
  assert.ok(new TextDecoder().decode(await readFuseFile(f.fs, "/out.svg")).includes(header));
  assert.equal(f.counts().published, 1); await f.clean();
});

test.each([false, true])("renders a detailed soft mask over a constant-color image (Interpolate=%s)", async interpolate => {
  function maskedPdf(width: number, height: number) {
    const doc = PdfDocument.create(), page = doc.addPage([4, 3]);
    const alpha = [0, 255, 0, 255, 255, 0, 255, 0, 0, 255, 255, 0];
    const mask = doc.cos.allocateObject(cosStream(cosDict({ Width: cosNumber(4), Height: cosNumber(3), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceGray") }), new Uint8Array(alpha)));
    const colors = new Uint8Array(width * height * 3);
    for (let at = 0; at < colors.length; at += 3) colors.set([20, 60, 100], at);
    const image = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(height), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB"), SMask: mask, Interpolate: { kind: "boolean", value: interpolate } }), colors));
    dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ I: image }) }));
    dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("4 0 0 3 0 0 cm /I Do"))));
    return doc.save();
  }
  const args = ["-png", "-singlefile", "-r", "72", "in.pdf", "out"];
  const reference = new Map([["in.pdf", maskedPdf(4, 3)]]);
  assert.equal((await runPdftoppmCli(args, reference)).exitCode, 0);
  const expected = decodePng(reference.get("out.png")!);
  assert.ok(expected.data.some((value, i) => i % 4 !== 3 && value < 255));
  const input = maskedPdf(1, 1), files = new Map([["in.pdf", input]]), f = await fixture(input, args);
  assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  for (const bytes of [files.get("out.png")!, await readFuseFile(f.fs, "/out.png")]) assert.deepEqual(decodePng(bytes), expected);
  await f.clean();
});


test("retained text reuses a page-wide clip across tiles without leaking a changed graphics state", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([280, 32]);
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica")
  }) }) }));
  page.setRawContentStream(new TextEncoder().encode(
    "q 0 0 280 32 re W* n BT /F1 10 Tf 1 0 0 1 2 20 Tm (" + "clip ".repeat(14) + ") Tj ET " +
    "q 250 0 5 32 re W n 1 0 0 rg 240 0 40 16 re f Q " +
    "0 0 1 rg 260 2 18 12 re f Q"
  ));
  const input = doc.save(), args = ["-r", "72", "-png", "-singlefile", "in.pdf", "out"];
  const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
  assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
  assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
  assert.deepEqual(decodePng(await readFuseFile(f.fs, "/out.png")), decodePng(files.get("out.png")!));
  await f.clean();
});

test.each([72, 144])("retained compound thin strokes match buffered rendering at %s DPI", async dpi => {
  const doc = PdfDocument.create(), page = doc.addPage([48, 88]);
  const rows = Array.from({ length: 40 }, (_, index) => 4.05 + index * 2);
  page.setRawContentStream(`0 G .06 w 1 J 1 j ${rows.map(y => `4 ${y} m 44 ${y} l`).join(" ")} S`);
  const input = doc.save();
  let defaultPixels: Uint8Array | undefined;
  for (const mode of [undefined, "none", "solid", "shape"] as const) {
    const args = ["-png", "-singlefile", "-r", String(dpi), ...(mode ? ["-thinlinemode", mode] : []), "in.pdf", "out"];
    const files = new Map([["in.pdf", input]]), f = await fixture(input, args);
    assert.equal((await runPdftoppmCli(args, files)).exitCode, 0);
    assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
    const image = decodePng(await readFuseFile(f.fs, "/out.png"));
    assert.deepEqual(image.data, decodePng(files.get("out.png")!).data);
    if (!mode) defaultPixels = image.data;
    if (mode === "none") assert.deepEqual(image.data, defaultPixels);
    if (!mode || mode === "none") for (const y of rows) {
      const row = Math.round((88 - y - .03) * dpi / 72);
      assert.equal(image.data[(row * image.width + 20 * dpi / 72) * 4], 0);
    }
    await f.clean();
  }
});

for (const mode of ["mono", "gray", "rgb"] as const) for (const path of ["retained", "async", "sync"] as const) {
  test(`${mode} text antialiasing policy (${path})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([120, 30]);
    page.drawText("1 Introduction", { x: 5, y: 10, size: 12 });
    page.drawRect({ x: 102, y: 5, width: 10, height: 20, fill: { r: 0.5, g: 0.5, b: 0.5 } });
    const input = doc.save();
    const outputs: Uint8Array[] = [];
    for (const aa of [[], ["-aa", "yes"], ["-aa", "no"]]) {
      const args = ["-png", ...(mode === "rgb" ? [] : [`-${mode}`]), "-r", "144", "-singlefile", ...aa, "in.pdf", "out"];
      if (path === "retained") {
        const f = await fixture(input, args);
        assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
        outputs.push(decodePng(await readFuseFile(f.fs, "/out.png")).data);
        await f.clean();
      } else {
        const files = new Map([["in.pdf", input]]);
        const run = path === "sync" ? runPdftoppmCliSync : runPdftoppmCli;
        assert.equal((await run(args, files)).exitCode, 0);
        outputs.push(decodePng(files.get("out.png")!).data);
      }
    }
    assert.deepEqual(outputs[0], outputs[1]);
    if (mode === "mono") {
      assert.deepEqual(outputs[0], outputs[2]);
      let black = 0;
      for (let y = 10; y < 50; y++) for (let x = 204; x < 224; x++) {
        if (outputs[0]![(y * 240 + x) * 4] === 0) black++;
      }
      assert.equal(black, 400);
    } else {
      assert.notDeepEqual(outputs[0], outputs[2]);
    }
  });
}

// Acrobat PDFMaker embedded Arial Bold checkbox, openpreserve/format-corpus
// 366f068cec399d0cdfd61fa473de3ab6dc858098, govdocs1-error-pdfs/error_set_1/225188.pdf.
// Reduced to the original glyph operator, font resources, and a 10pt page.
for (const path of ["retained", "async", "sync"] as const) for (const flags of [["-mono"], ["-mono", "-aa", "no"], ["-aa", "no"]]) {
  test.each([72, 96, 144, 300])(`keeps embedded checkbox contours closed (${path}, ${flags.join(" ")}, %s DPI)`, async dpi => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/embedded-checkbox.pdf", import.meta.url)));
    const original = input.slice();
    const args = [...flags, "-png", "-singlefile", "-r", String(dpi), "in.pdf", "out"];
    const files = new Map([["in.pdf", input]]);
    assert.equal(runPdftoppmCliSync(args, files).exitCode, 0);
    const expected = files.get("out.png")!;
    let output: Uint8Array;
    if (path === "retained") {
      const f = await fixture(input, args);
      assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
      output = await readFuseFile(f.fs, "/out.png");
      assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), original);
      await f.clean();
    } else {
      const run = path === "sync" ? runPdftoppmCliSync : runPdftoppmCli;
      assert.equal((await run(args, files)).exitCode, 0);
      output = files.get("out.png")!;
    }
    assert.deepEqual(output, expected);
    assert.deepEqual(input, original);
    const image = decodePng(output);
    const black = (x: number, y: number) => image.data[(y * image.width + x) * 4] === 0;
    let left = image.width, right = -1, top = image.height, bottom = -1;
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      if (black(x, y)) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    }
    assert.ok(right - left >= 4 && bottom - top >= 5, "checkbox must remain visible");
    // A pixel count alone also accepts fragments. Require all four complete
    // sides and an open white interior, with solid (never dithered) edges.
    for (let x = left; x <= right; x++) assert.ok(black(x, top) && black(x, bottom));
    for (let y = top; y <= bottom; y++) assert.ok(black(left, y) && black(right, y));
    for (let y = top + 1; y < bottom; y++) for (let x = left + 1; x < right; x++) assert.ok(!black(x, y));
  });
}

for (const rotation of [90, 270] as const) for (const mode of ["ppm", "ppm-before-rotation", "cairo"] as const) {
  for (const route of ["retained", "async", "sync"] as const) {
    test(`unequal DPI preserves rectangle positions: rotation=${rotation}, mode=${mode}, route=${route}`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([40, 20]);
      page.setRotation(rotation);
      page.setRawContentStream("0.8 g 0 0 40 20 re f\n1 0 0 rg 5 5 10 5 re f\n0 0 1 rg 25 10 10 5 re f");
      const input = doc.save();
      const args = ["-png", "-singlefile", "-rx", "72", "-ry", "144",
        ...(mode === "ppm-before-rotation" ? ["-scale-dimension-before-rotation"] : []), "in.pdf", "out"];
      const cairo = mode === "cairo";
      let output: Uint8Array;
      if (route === "retained") {
        const f = await fixture(input, args);
        const command = cairo ? createPdftocairoCommand() : createPdftoppmCommand();
        f.context.command = command.name;
        assert.equal((await command.execute(f.context)).exitCode, 0);
        assert.equal(f.stderr.length, 0);
        output = await readFuseFile(f.fs, "/out.png");
        await f.clean();
      } else {
        const files = new Map([["in.pdf", input]]);
        const run = cairo ? (route === "sync" ? runPdftocairoCliSync : runPdftocairoCli)
          : (route === "sync" ? runPdftoppmCliSync : runPdftoppmCli);
        const result = await run(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get("out.png")!;
      }
      const image = decodePng(output);
      const outputAxes = mode !== "ppm";
      assert.deepEqual([image.width, image.height], outputAxes ? [20, 80] : [40, 40]);
      // Flagged Splash and Cairo use output-axis DPI; unflagged Splash keeps PDF-axis scaling.
      const samples = outputAxes
        ? [[7, 20, 255, 0, 0], [12, 60, 0, 0, 255], [12, 20, 204, 204, 204], [7, 60, 204, 204, 204], [7, 40, 204, 204, 204]]
        : [[14, 10, 255, 0, 0], [24, 30, 0, 0, 255], [24, 10, 204, 204, 204], [14, 30, 204, 204, 204], [14, 20, 204, 204, 204]];
      for (const [x, y, r, g, b] of samples) {
        const px = rotation === 90 ? x! : image.width - 1 - x!;
        const py = rotation === 90 ? y! : image.height - 1 - y!;
        const at = (py * image.width + px) * 4;
        assert.deepEqual([...image.data.subarray(at, at + 4)], [r, g, b, 255], `pixel ${px},${py}`);
      }
    });
  }
}

test("single-file raster output uses atomic publication without a second output spool", async () => {
  const f = await fixture(pdf(), ["-png", "-singlefile", "-r", "72", "in.pdf", "out"]);
  const written: Uint8Array[] = [], write = f.fs.write!.bind(f.fs);
  const spy = vi.spyOn(f.fs, "write").mockImplementation(async (...args) => {
    written.push(args[3].slice()); return write(...args);
  });
  try {
    assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
    assert.equal(Buffer.concat(written).includes(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), false);
    assert.equal(f.counts().published, 1);
    const image = decodePng(await readFuseFile(f.fs, "/out.png"));
    assert.deepEqual([image.width, image.height], [17, 19]);
    await f.clean();
  } finally { spy.mockRestore(); }
});


test.each([false, true])("single-file publication waits for page cleanup (filesystem error=%s)", async filesystemError => {
  const evaluate = PdfRetainedPage.prototype.evaluateSteps, close = PagedStorage.prototype.close;
  let backing: unknown;
  // Published ESM exports are immutable; capture storage through the page method.
  const evaluateSpy = vi.spyOn(PdfRetainedPage.prototype, "evaluateSteps").mockImplementation(function (this: PdfRetainedPage, ...args) {
    backing = args[1]?.imageStorage;
    assert.ok(backing instanceof PagedStorage);
    return evaluate.apply(this, args);
  });
  const reason = filesystemError ? new FsError("ENOENT", { syscall: "cleanup" }) : new Error("page cleanup failed");
  const closeSpy = vi.spyOn(PagedStorage.prototype, "close").mockImplementation(async function (this: PagedStorage) {
    await close.call(this);
    if (this === backing) throw reason;
  });
  const f = await fixture(pdf(), ["-png", "-singlefile", "-r", "72", "in.pdf", "out"]);
  const sentinel = Uint8Array.of(1, 2, 3); await writeFuseFile(f.fs, "/out.png", sentinel);
  const base = f.context.fs, handles = new Set<unknown>();
  f.context.fs = new Proxy(base, { get(_target, key) {
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
      const fh = await base.open(...args); handles.add(fh); return fh;
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await base.createAnonymous!(...args); handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await base.release(...args); handles.delete(args[1]);
    };
    const value = Reflect.get(base, key); return typeof value === "function" ? value.bind(base) : value;
  } });
  try {
    const work = createPdftoppmCommand().execute(f.context);
    if (filesystemError) {
      assert.equal((await work).exitCode, 1);
      assert.match(new TextDecoder().decode(Buffer.concat(f.stderr)), /^I\/O Error: ENOENT:/);
    } else await assert.rejects(async () => await work, error => error === reason);
    assert.deepEqual(await readFuseFile(f.fs, "/out.png"), sentinel);
    assert.equal(f.counts().published, 0);
    assert.equal(handles.size, 0);
    await f.clean();
  } finally { evaluateSpy.mockRestore(); closeSpy.mockRestore(); }
});

test.each([false, true])("retained raster shares finite memory admission and preserves output (Cairo=%s)", async cairo => {
  const doc = PdfDocument.create(), page = doc.addPage([72, 72]);
  page.drawImage(doc.embedRgbImage(2, 2, new Uint8Array(12).fill(80)), { x: 0, y: 0, width: 72, height: 72 });
  const input = doc.save(), args = ["-png", "-singlefile", "-scale-to", "64", "in.pdf", "out"];
  const command = cairo ? createPdftocairoCommand() : createPdftoppmCommand();
  const baseline = await fixture(input, args);
  assert.equal((await command.execute(baseline.context)).exitCode, 0);
  const expected = await readFuseFile(baseline.fs, "/out.png");
  let successfulPeak = 0;
  for (const limit of [32 * 1024 * 1024, 0, 512, 131072, -1]) {
    const maximum = limit < 0 ? successfulPeak - 1 : limit;
    const f = await fixture(input, args), sentinel = new TextEncoder().encode("KEEP");
    await writeFuseFile(f.fs, "/out.png", sentinel);
    let live = 0, peak = 0, reservations = 0;
    const memoryBudget = { reserve(bytes: number) {
      reservations++;
      if (bytes > maximum - live) throw new Error("shared memory quota");
      live += bytes; peak = Math.max(peak, live);
      return () => { live -= bytes; assert.ok(live >= 0); };
    } };
    if (limit !== 32 * 1024 * 1024) {
      await assert.rejects(async () => command.execute({ ...f.context, memoryBudget }), /shared memory quota/);
      assert.deepEqual(await readFuseFile(f.fs, "/out.png"), sentinel);
    } else {
      assert.equal((await command.execute({ ...f.context, memoryBudget })).exitCode, 0);
      assert.deepEqual(await readFuseFile(f.fs, "/out.png"), expected);
      assert.ok(peak > 0); successfulPeak = peak;
    }
    assert.ok(reservations > 0); assert.equal(live, 0); await f.clean();
  }
});

test.each(["cancel", "publication"])("retained raster releases shared memory after %s", async mode => {
  const f = await fixture(pdf(), ["-png", "-singlefile", "in.pdf", "out"]);
  const sentinel = new TextEncoder().encode("KEEP"); await writeFuseFile(f.fs, "/out.png", sentinel);
  let live = 0, reservations = 0;
  const memoryBudget = { reserve(bytes: number) { reservations++; live += bytes; return () => { live -= bytes; assert.ok(live >= 0); }; } };
  const reason = Object.assign(new Error("late output failure"), { code: "EIO" }), base = f.context.fs;
  f.context.fs = new Proxy(base, { get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const source = args[2];
      args[2] = (async function* () { for await (const bytes of source) { yield bytes; if (mode === "cancel") f.controller.abort(reason); throw reason; } })();
      return base.publish!(...args);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  if (mode === "cancel") await assert.rejects(async () => createPdftoppmCommand().execute({ ...f.context, memoryBudget }), error => error === reason);
  else assert.equal((await createPdftoppmCommand().execute({ ...f.context, memoryBudget })).exitCode, 1);
  assert.ok(reservations > 0); assert.equal(live, 0);
  assert.deepEqual(await readFuseFile(f.fs, "/out.png"), sentinel); await f.clean();
});


test.each(["png", "tiff", "jpeg", "svg", "ps", "eps", "pdf"])("Cairo %s stages stdin with shared memory and releases it", async format => {
  const args = ["-" + format, "-r", "72", ...(format === "eps" ? ["-f", "2", "-l", "2"] : []), "-", "out"], input = pdf();
  const command = createPdftocairoCommand(), expected = await fixture(input, args, true);
  assert.equal((await command.execute(expected.context)).exitCode, 0);
  const f = await fixture(input, args, true);
  let live = 0, calls = 0;
  const memoryBudget = { reserve(bytes: number) {
    if (bytes > 32 * 1024 * 1024 - live) throw new Error("shared quota");
    live += bytes; calls++; return () => { live -= bytes; assert.ok(live >= 0); };
  } };
  assert.equal((await command.execute({ ...f.context, memoryBudget })).exitCode, 0);
  assert.ok(calls > 0); assert.equal(live, 0);
  for (const entry of await readFuseDirectory(expected.fs, "/")) {
    const name = new TextDecoder().decode(entry.name);
    if (name === "scratch" || name === "in.pdf") continue;
    assert.deepEqual(await readFuseFile(f.fs, "/" + name), await readFuseFile(expected.fs, "/" + name));
  }
  await f.clean();
});

test("retained raster releases page admission when cancelled during evaluation", async () => {
  const f = await fixture(pdf(), ["-png", "-singlefile", "in.pdf", "out"]), sentinel = new TextEncoder().encode("KEEP");
  await writeFuseFile(f.fs, "/out.png", sentinel);
  let live = 0;
  const memoryBudget = { reserve(bytes: number) { live += bytes; return () => { live -= bytes; assert.ok(live >= 0); }; } };
  const reason = new Error("cancel during paint"), evaluate = PdfRetainedPage.prototype.evaluateSteps;
  const spy = vi.spyOn(PdfRetainedPage.prototype, "evaluateSteps").mockImplementation(async function* (this: PdfRetainedPage, ...args) {
    assert.ok(live > 0);
    assert.ok(args[1]?.onAllocation, "page and font allocations share admission");
    for await (const event of evaluate.apply(this, args)) { yield event; f.controller.abort(reason); }
  });
  try {
    await assert.rejects(async () => createPdftoppmCommand().execute({ ...f.context, memoryBudget }), error => error === reason);
    assert.equal(live, 0); assert.deepEqual(await readFuseFile(f.fs, "/out.png"), sentinel); await f.clean();
  } finally { spy.mockRestore(); }
});
