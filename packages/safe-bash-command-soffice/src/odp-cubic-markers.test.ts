import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Top-left coordinates include the actual cubic controls, not a flattened outline.
for (const directory of ["odp-cubic-markers", "odp-quadratic-markers", "odp-smooth-quadratic-markers"]) {
const references = JSON.parse(await readFile(new URL(`./fixtures/${directory}/wasm-paths.json`, import.meta.url), "utf8")) as Record<string, {
  width: number | null; fill: number[] | null; color: number[] | null;
  items: (["l", number[], number[]] | ["c", number[], number[], number[], number[]])[];
}[]>;
function near(actual: number[], expected: number[]) {
  assert.equal(actual.length, expected.length);
  // LibreOffice rounds marker widths to hundredths of a millimeter; the longer
  // repeated quadratic accumulates up to 0.057pt of difference at its endpoint.
  const tolerance = directory === "odp-smooth-quadratic-markers" ? 0.06 : 0.05;
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]!) < tolerance, `${actual} != ${expected}`));
}
for (const route of ["command", "file"] as const)
for (const [name, expected] of Object.entries(references))
it(`renders recorded Bézier marker curves, docking and independent red follower: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${name}.odp`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, expected.length);
    for (const [index, reference] of expected.entries()) {
      const path = paths[index]!;
      for (const [actual, color] of [[path.fillColor, reference.fill], [path.strokeColor, reference.color]] as const)
        assert.deepEqual(actual ?? null, color ? {r: color[0], g: color[1], b: color[2]} : null);
      if (reference.width !== null) near([path.strokeWidth!], [reference.width]);
      assert.equal(reference.fill ? path.fillAlpha : path.strokeAlpha, 1);
      const start = path.segments[0]!;
      assert.equal(start.kind, "move");
      if (start.kind !== "move") continue;
      near([start.x, 540 - start.y], reference.items[0]![1]);
      const segments = path.segments.filter(segment => segment.kind === "cubic" || segment.kind === "line");
      const items = [...reference.items];
      // PDF close-path can represent the final straight edge.
      if (reference.fill && items.at(-1)![0] === "l" && segments.length === items.length - 1) items.pop();
      assert.equal(segments.length, items.length);
      for (const [at, item] of items.entries()) {
        const segment = segments[at]!;
        assert.equal(segment.kind, item[0] === "c" ? "cubic" : "line");
        near(segment.kind === "cubic" ? [segment.x1, 540 - segment.y1, segment.x2, 540 - segment.y2, segment.x, 540 - segment.y]
          : [segment.x, 540 - segment.y], item.slice(2).flat() as number[]);
      }
      if (reference.fill) assert.equal(path.segments.at(-1)!.kind, "close");
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});

}

for (const [curve, segment, fixture] of [
  ["cubic", "C1 0 1 1 0 1", "odp-cubic-markers/cubic-both"],
  ["smooth", "S1 1 0 1", "odp-cubic-markers/marker-path-next-smooth-relative1-both"],
  ["quadratic", "Q1 0 0 1", "odp-quadratic-markers/quadratic-relative0-both"],
  ["smooth quadratic", "T0 1", "odp-smooth-quadratic-markers/marker-smooth-quadratic-follow-rel0-control0-both"]
] as const)
for (const mode of ["cancel", "budget", "control limit", "incomplete", "nonfinite"] as const)
it(`preserves ${curve} marker input and existing output on ${mode}`, async () => {
  const path = mode === "control limit" ? segment.repeat(172) : mode === "incomplete" ? segment.slice(0, -1) : segment.replace("1", "1e309");
  const input = mode === "cancel" || mode === "budget" ? new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odp`, import.meta.url)))
    : createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><draw:marker draw:name="Curve" svg:viewBox="0 0 1 1" svg:d="M0 0${path}"/><style:style style:name="Line" style:family="graphic"><style:graphic-properties draw:stroke="solid" draw:marker-start="Curve" draw:marker-start-width="12pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:line draw:style-name="Line" svg:x1="72pt" svg:y1="144pt" svg:x2="288pt" svg:y2="144pt"/></draw:page></office:presentation></office:body></office:document-content>`)
    });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled cubic marker");
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (mode === "cancel" || mode === "budget") await assert.rejects(operation, error => mode === "budget" ? error instanceof RangeError : error === failure);
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
