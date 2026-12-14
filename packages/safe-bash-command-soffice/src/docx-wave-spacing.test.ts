import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
type Story = "body" | "footnote" | "endnote";
type Route = "command" | "file" | "async" | "sync";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(story: Story, content: string, width = 12240) {
  const paragraph = `<w:p>${content}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body>${story === "body" ? paragraph : `<w:p>${run("Body")}<w:r><w:${story}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships>${story === "body" ? "" : `<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}s" Target="${story}s.xml"/>`}</Relationships>`,
    ...(story === "body" ? {} : {[`word/${story}s.xml`]: `<w:${story}s xmlns:w="${namespace}"><w:${story} w:id="1">${paragraph}</w:${story}></w:${story}s>`})
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
}
const waves = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => path.segments[1]?.kind === "cubic");
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));

// Recorded LibreOffice WASM 24.8.8.0 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: Arial 12pt HHHH has
// 12 / 14 / 17 main half-waves at -20 / 0 / 40 twips; HH HH at 40 has 19.
// Positive tracking also paints a synthetic blank at the terminal kerning
// portion. It is not authored text and does not extend the main wave.
// Cover each tracking sample in both renderers and one control per adapter.
for (const [route, story, text, spacing, count] of [
  ["command", "body", "HHHH", -20, 12], ["sync", "body", "HHHH", -20, 12],
  ["command", "footnote", "HHHH", 0, 14], ["sync", "footnote", "HHHH", 0, 14],
  ["command", "endnote", "HHHH", 40, 17], ["sync", "endnote", "HHHH", 40, 17],
  ["command", "body", "HH HH", 40, 19], ["sync", "body", "HH HH", 40, 19],
  ["file", "endnote", "HHHH", -20, 12], ["async", "footnote", "HH HH", 40, 19]
] as const)
it(`uses spaced advances for ${story} ${text} at ${spacing} twips (${route})`, async () => {
  const content = (underline: string) => run("Before ") + run(text, `<w:u w:val="${underline}"/><w:spacing w:val="${spacing}"/>`) + run(" after");
  const actual = await convert(fixture(story, content("wave")), route);
  assert.deepEqual(layout(actual), layout(await convert(fixture(story, content("single")), route)), "decoration must not move glyphs");
  const paths = waves(actual);
  assert.equal(paths.length, 1, "ordinary spaces and tracking do not restart the wave");
  const path = paths[0]!, start = path.segments[0]!;
  assert.ok(start.kind === "move");
  assert.equal(path.segments.length - 1, count);
  assert.ok(Math.abs(start.x - (actual.glyphs.find(g => g.unicode === "H")!.matrix[4] - (story === "body" ? 0.1 : 0))) < 0.01);
  const following = actual.glyphs.find(g => g.unicode === "a")!;
  for (const [index, curve] of path.segments.slice(1).entries()) {
    assert.ok(curve.kind === "cubic");
    assert.ok(Math.abs(curve.x - start.x - (index + 1) * 2.6) < 0.001);
    assert.ok(Math.abs(curve.y2 - start.y - (index % 2 ? -1.3 : 1.3)) < 0.001);
    assert.ok(curve.x < following.matrix[4], "do not underline following unstyled text");
  }
});

for (const route of ["command", "sync"] as const)
for (const spacing of [-20, 40])
for (const [story, boundary] of [
  ["body", "space"], ["footnote", "NBSP"], ["endnote", "reset"],
  ["body", "style"], ["footnote", "wrap"]
] as const)
it(`preserves ${story} ${boundary} boundaries at ${spacing} twips (${route})`, async () => {
  const content = (underline: string) => {
    const properties = `<w:u w:val="${underline}"/><w:spacing w:val="${spacing}"/>`;
    return boundary === "reset" ? run("HH", properties) + run("HH", `<w:u w:val="${underline}"/><w:spacing w:val="0"/>`)
      : boundary === "style" ? run("HH", properties) + run("HH", properties + '<w:b/>')
      : run(boundary === "NBSP" ? "HH\u00a0HH" : boundary === "wrap" ? "HH HH HH HH HH HH HH HH" : "HH HH", properties);
  };
  const width = boundary === "wrap" ? 4320 : 12240;
  const actual = await convert(fixture(story, content("wave"), width), route);
  assert.deepEqual(layout(actual), layout(await convert(fixture(story, content("single"), width), route)));
  const paths = waves(actual);
  if (boundary === "wrap") {
    const baselines = new Set(actual.glyphs.filter(g => g.unicode === "H").map(g => Math.round(g.baselineY * 1000)));
    assert.ok(baselines.size > 1);
    assert.equal(paths.length, baselines.size, "restart once per line");
  } else assert.equal(paths.length, boundary === "space" ? 1 : boundary === "NBSP" ? 3 : 2);
});

for (const story of ["body", "footnote", "endnote"] as const)
for (const failure of ["output limit", "cancellation"] as const)
it(`keeps spaced ${story} wave output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(story, run("HH HH", '<w:u w:val="wave"/><w:spacing w:val="40"/>')), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let curves = 0;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.endsWith(" c\n") && ++curves === 1) controller.abort();
    await append.call(this, value);
  });
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  if (failure === "cancellation") assert.equal(curves, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

for (const [route, story] of [["command", "footnote"], ["sync", "endnote"]] as const)
it(`starts a new condensed ${story} space at its glyph origin (${route})`, async () => {
  const input = fixture(story, run("Before") + run(" HH", '<w:u w:val="wave"/><w:spacing w:val="-20"/>') + run(" after"));
  const actual = await convert(input, route), paths = waves(actual);
  assert.equal(paths.length, 1);
  const start = paths[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  const before = actual.glyphs.findIndex((g, index) => g.unicode === "B" && actual.glyphs[index + 1]?.unicode === "e");
  assert.ok(Math.abs(start.x - actual.glyphs[before + 6]!.matrix[4]) < 0.01, "initial space has no preceding contraction");
});

for (const route of ["command", "sync"] as const)
for (const [scale, spacing, count] of [[50, -20, 6], [50, 40, 10], [200, -20, 26], [200, 40, 30]] as const)
it(`keeps ${spacing}-twip wave spacing in page points at ${scale}% scale (${route})`, async () => {
  const content = (underline: string) => run("HHHH", `<w:u w:val="${underline}"/><w:spacing w:val="${spacing}"/><w:w w:val="${scale}"/>`);
  const actual = await convert(fixture("body", content("wave")), route);
  assert.deepEqual(layout(actual), layout(await convert(fixture("body", content("single")), route)));
  assert.equal(waves(actual).length, 1);
  assert.equal(waves(actual)[0]!.segments.length - 1, count);
});

it("publishes spaced waves in bounded chunks through the caller's filesystem", async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("body", run("HH HH", '<w:u w:val="wave"/><w:spacing w:val="40"/>'));
  await writeFuseFile(fs, "/input.docx", input);
  const publish = fs.publish!;
  let largest = 0, total = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (...[parent, name, chunks, options]: Parameters<typeof publish>) => {
      const output = (async function* () {
        for await (const chunk of chunks) { largest = Math.max(largest, chunk.length); total += chunk.length; yield chunk; }
      })();
      return publish.call(target, parent, name, output, options);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
    filesystem, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
  });
  assert.equal(result.exitCode, 0);
  assert.ok(largest > 0 && largest <= 65536);
  assert.ok(total > largest);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.equal(total, (await readFuseFile(fs, "/input.pdf")).length);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});
