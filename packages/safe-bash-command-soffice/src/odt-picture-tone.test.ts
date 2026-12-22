import assert from "node:assert/strict";
import {it} from "node:test";
import {decodePngToStorage} from "@poe-code/image-ast";
import {encodePng, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import {odtPictureTone, retainOdtPictureTone} from "./odt-picture-tone.js";

for (const mode of ["success", "abort", "failure"] as const)
it(`keeps brightness processing bounded and preserves source pixels (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const png = encodePng({width: 80, height: 80, data: Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)});
  const position = await storage.append(png), failure = new Error("brightness storage interrupted");
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {assert.ok(length <= 16384); return target.read(offset, length);};
    if (key === "write") return (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return target.write(offset, bytes);};
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      if (mode === "failure") throw failure;
      if (mode === "abort") controller.abort(failure);
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const result = retainOdtPictureTone(backing, {position, size: png.length}, odtPictureTone("+25%")!, controller.signal);
    if (mode !== "success") await assert.rejects(result, error => error === failure);
    else {
      const image = await result;
      const decoded = await decodePngToStorage({size: image.size, read: (at, length) => storage.read(image.position + at, length)}, storage, controller.signal);
      for (let offset = 0; offset < 80 * 80 * 4; offset += 16384) {
        const length = Math.min(16384, 80 * 80 * 4 - offset);
        assert.deepEqual(await storage.read(decoded.position + offset, length), Uint8Array.from({length}, (_, i) => [255, 99, 109, 128][i % 4]!));
      }
      assert.deepEqual(await storage.read(position, png.length), png);
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const route of ["sync", "async"] as const) for (const luminance of ["-25%", "NaN%", "101%", "-101%", "%", "25"])
it(`handles standalone ODT picture luminance ${luminance} atomically (${route})`, async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:luminance="${luminance}"/></style:style></office:automatic-styles><office:body><office:text><draw:frame draw:style-name="Picture" text:anchor-type="page" svg:x="10pt" svg:y="20pt" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="picture.png"/></draw:frame><text:p>After</text:p></office:text></office:body></office:document-content>`),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const previous = Uint8Array.of(1, 2, 3), original = input.slice();
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.odt"], files);
  assert.deepEqual(files.get("/input.odt"), original);
  if (luminance === "-25%") {
    assert.equal(result.exitCode, 0, result.stderr);
    const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
    assert.deepEqual(image.decodedRgba, Uint8Array.of(161, 0, 0, 128));
  } else {
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Invalid ODT picture tone/);
    assert.deepEqual(files.get("/input.pdf"), previous);
  }
});
