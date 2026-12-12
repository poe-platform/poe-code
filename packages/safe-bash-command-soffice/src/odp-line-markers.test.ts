import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8.0.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Coordinates use top-left page space; the reference rounds through hundredth-mm units.
const references = JSON.parse(await readFile(new URL("./fixtures/odp-line-markers/wasm-paths.json", import.meta.url), "utf8")) as Record<string, {points: number[][]; fill: number[] | null; stroke: number[] | null}[]>;
for (const [name, expected] of Object.entries(references)) it(`retains ODP endpoint marker geometry: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-line-markers/${name}.odp`, import.meta.url)));
  const page = (await convert(input)).getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, expected.length);
  for (const [index, reference] of expected.entries()) {
    const path = paths[index]!;
    assert.deepEqual(path.fillColor ?? null, reference.fill ? {r: 0, g: 0, b: 1} : null);
    assert.deepEqual(path.strokeColor ?? null, reference.stroke ? {r: 0, g: 0, b: 1} : null);
    const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line").map(segment => [segment.x, 540 - segment.y]);
    if (reference.fill && points.at(-1)?.some((value, axis) => value !== points[0]![axis])) points.push(points[0]!);
    assert.equal(points.length, reference.points.length);
    for (const [at, point] of points.entries()) for (const axis of [0, 1])
      assert.ok(Math.abs(point[axis]! - reference.points[at]![axis]!) < 0.05, `${name} path ${index} point ${at} axis ${axis}: ${point[axis]} vs ${reference.points[at]![axis]}`);
  }
});

function deck(path = "M10 0 20 30 0 30Z", inherited = true) {
  const definitions = '<draw:marker draw:name="Triangle" svg:viewBox="0 0 20 30" svg:d="' + path + '"/><draw:marker draw:name="Diamond" svg:viewBox="0 0 20 30" svg:d="m10 0 10 15 -10 15 -10 -15z"/>';
  const parent = '<style:style style:name="Parent" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt" draw:marker-start="Triangle" draw:marker-start-width="12pt" draw:marker-end="Diamond" draw:marker-end-width="24pt" draw:marker-end-center="true" svg:stroke-opacity="50%"/></style:style>';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles>${inherited ? definitions + parent : ''}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>${inherited ? '' : definitions + parent}<style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="Bare" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties draw:marker-start="" draw:marker-end="" svg:stroke-opacity="100%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${["Child", "Bare", "Child"].map((name, index) => `<draw:line draw:style-name="${name}" svg:x1="72pt" svg:y1="${144 + index * 72}pt" svg:x2="288pt" svg:y2="${144 + index * 72}pt"/>`).join('')}</draw:page></office:presentation></office:body></office:document-content>`)
  });
}
for (const inherited of [false, true]) it(`resolves independent marker names and inherited properties without leaking state (${inherited})`, async () => {
  const display = (await convert(deck(undefined, inherited))).getPage(0).evaluateDisplayList(), {paths} = display;
  assert.deepEqual(display.operations?.filter(operation => operation.kind === "group").map(operation => operation.value.alpha), [0.5, 0.5]);
  assert.equal(paths.length, 7);
  for (const index of [0, 4]) {
    const y = 792 - (index ? 288 : 144);
    assert.deepEqual(paths[index]!.segments, [{kind: "move", x: 89.2, y}, {kind: "line", x: 271.6, y}]);
    assert.equal(paths[index + 1]!.segments.filter(segment => segment.kind === "line").length, 2);
    assert.equal(paths[index + 2]!.segments.filter(segment => segment.kind === "line").length, 3);
    assert.equal(paths[index]!.strokeAlpha, 1);
    assert.equal(paths[index + 1]!.fillAlpha, 1);
    assert.equal(paths[index + 2]!.fillAlpha, 1);
  }
  assert.deepEqual(paths[3]!.segments, [{kind: "move", x: 72, y: 576}, {kind: "line", x: 288, y: 576}]);
  assert.equal(paths[3]!.strokeAlpha, 1);
});

for (const mode of ["cancel", "budget", "oversized marker", "too many points"] as const) it(`keeps marker output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled marker"), previous = encode("previous PDF");
  const input = deck(mode === "oversized marker" ? "M0 0" + " 1 1".repeat(20000) : mode === "too many points" ? "M0 0" + " 1 1".repeat(512) : undefined);
  try {
    await writeFuseFile(fs, "/deck.odp", input); await writeFuseFile(fs, "/deck.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/deck.odp"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (mode === "oversized marker" || mode === "too many points") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/deck.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.odp", "deck.pdf"]);
  } finally { await fs.destroy(); }
});

it("keeps authored endpoints and bounded marker records in retained storage", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const entries = readZipArchiveEntries(deck(undefined, false));
  const xml = await openRetainedXml(toByteSource(entries.get("content.xml")!), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal);
  const write = storage.write.bind(storage);
  storage.write = async (position, bytes) => { assert.ok(bytes.length <= 16384); return write(position, bytes); };
  try {
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const lines = [];
    for (let index = 0; index < blocks.snapshot().count; index++) {
      const line = await blocks.line(blocks.snapshot(), index);
      if (line) lines.push(line);
    }
    assert.equal(lines.length, 3);
    assert.deepEqual(lines.map(({x1, y1, x2, y2}) => [x1, y1, x2, y2]), [[72, 144, 288, 144], [72, 216, 288, 216], [72, 288, 288, 288]]);
    assert.equal(lines[0]!.startMarker!.points.length, 3);
    assert.equal(lines[0]!.endMarker!.points.length, 4);
    assert.equal(lines[1]!.startMarker, undefined);
    assert.equal(lines[1]!.endMarker, undefined);
  } finally { await xml.close(); await storage.close(); await fs.destroy(); }
});

for (const path of ["m10 0 10 30h-20z", "M110 200L120 230H100Z", "M1e1 0L2e1 3e1H0Z"])
it(`uses polygon bounds and relative, implicit and exponent coordinates: ${path}`, async () => {
  const actual = (await convert(deck(path))).getPage(0).evaluateDisplayList().paths;
  const expected = (await convert(deck())).getPage(0).evaluateDisplayList().paths;
  assert.deepEqual(actual, expected);
});
