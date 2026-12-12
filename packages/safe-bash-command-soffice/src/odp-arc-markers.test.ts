import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Actual LibreOffice WASM 24.8.8.0.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Recorded vector contours, including curve controls, shaft docking and red follower.
const references = JSON.parse(await readFile(new URL("./fixtures/odp-arc-markers/wasm-paths.json", import.meta.url), "utf8")) as Record<string, {
  fill: {r: number; g: number; b: number} | null; color: {r: number; g: number; b: number} | null;
  width: number | null; segments: {kind: string; [key: string]: number | string}[];
}[]>;
for (const route of ["command", "file"] as const)
for (const [name, expected] of Object.entries(references))
it(`renders recorded elliptical marker contours and docking: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-arc-markers/${name}.odp`, import.meta.url)));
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
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 0);
    assert.equal(display.paths.length, expected.length);
    for (const [index, reference] of expected.entries()) {
      const path = display.paths[index]!;
      assert.deepEqual(path.fillColor ?? null, reference.fill);
      assert.deepEqual(path.strokeColor ?? null, reference.color);
      if (reference.width !== null) assert.ok(Math.abs(path.strokeWidth! - reference.width) < 0.04);
      assert.equal(reference.fill ? path.fillAlpha : path.strokeAlpha, 1);
      assert.equal(path.segments.length, reference.segments.length);
      for (const [at, segment] of reference.segments.entries()) {
        const actual = path.segments[at]!;
        if (segment.kind === "line" && actual.kind === "cubic") {
          // Integer marker coordinates can collapse both controls onto the start.
          // The resulting cubic has exactly the same contour as the recorded line.
          const previous = path.segments[at - 1]!;
          assert.ok(previous.kind === "move" || previous.kind === "line" || previous.kind === "cubic");
          assert.deepEqual([actual.x1, actual.y1, actual.x2, actual.y2], [previous.x, previous.y, previous.x, previous.y]);
        } else assert.equal(actual.kind, segment.kind);
        for (const [key, value] of Object.entries(segment)) if (typeof value === "number") {
          const coordinate = Reflect.get(actual, key) as number;
          assert.ok(Math.abs(coordinate - value) < 0.05, `${index}/${at}/${key}: ${coordinate} != ${value}`);
        }
      }
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const mode of ["cancel", "budget", "point limit", "invalid flag", "nonfinite"] as const)
it(`preserves arc marker source and previous output on ${mode}`, async () => {
  const path = mode === "point limit" ? "M10 0" + "A10 15 0 0 1 10 30 10 15 0 0 1 10 0".repeat(15)
    : mode === "invalid flag" ? "M10 0A10 15 0 2 1 10 30Z" : "M10 0A1e309 15 0 0 1 10 30Z";
  const input = mode === "cancel" || mode === "budget"
    ? new Uint8Array(await readFile(new URL("./fixtures/odp-arc-markers/arc-relative0-both.odp", import.meta.url)))
    : createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><draw:marker draw:name="Arc" svg:viewBox="0 0 20 30" svg:d="${path}"/><style:style style:name="Line" style:family="graphic"><style:graphic-properties draw:stroke="solid" draw:marker-start="Arc" draw:marker-start-width="12pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:line draw:style-name="Line" svg:x1="72pt" svg:y1="144pt" svg:x2="288pt" svg:y2="144pt"/></draw:page></office:presentation></office:body></office:document-content>`)
    });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled arc marker");
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    let output = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); }}, stderr: {async write() {}}});
    if (mode === "cancel" || mode === "budget") await assert.rejects(operation, error => mode === "budget" ? error instanceof RangeError : error === failure);
    else assert.equal((await operation).exitCode, 1);
    if (mode !== "cancel") assert.equal(output, "");
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
