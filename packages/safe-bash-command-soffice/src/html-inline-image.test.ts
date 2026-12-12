import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// PNG and compact geometry from the attached LibreOffice WASM conversion.
const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAS0lEQVR4nO3PAQkAMAzAsO/+Pf8yBiUxUDrv7JizU74r1UWG6wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmu+7rzAk8kgAupAAAAAElFTkSuQmCC";
const image = `<img src="data:image/png;base64,${png}">`;
for (const route of ["command", "sync"] as const)
for (const shape of ["inline", "two", "only", "separate", "wrap"] as const)
it(`keeps HTML pictures in paragraph flow: ${shape} (${route})`, async () => {
  const body = shape === "only" ? `<p>${image}</p>` : shape === "separate" ? `<p>Before</p><p>${image}</p><p>After</p>`
    : `<p${shape === "wrap" ? ' style="margin-left:440pt"' : ""}>Before ${image}${shape === "two" ? image : ""} After</p>`;
  const input = new TextEncoder().encode(`<body style="font-family:Arial;font-size:12pt">${body}</body>`);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.html", input]]);
  await writeFuseFile(fs, "/doc.html", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.html"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(route === "sync" ? files.get("/doc.html") : await readFuseFile(fs, "/doc.html"), input);
  const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
  const {glyphs, images} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(images.length, shape === "two" ? 2 : 1);
  assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), shape === "only" ? "" : "BeforeAfter");
  for (const picture of images) {
    assert.deepEqual(picture.matrix.slice(0, 4), [60, 0, 0, 30]);
    assert.deepEqual([picture.width, picture.height], [80, 40]);
    assert.deepEqual(picture.decodedRgba!.slice(0, 4), Uint8Array.of(255, 0, 0, 255));
    assert.deepEqual(picture.decodedRgba!.slice(79 * 4, 80 * 4), Uint8Array.of(0, 0, 255, 255));
  }
  const picture = images[0]!, before = glyphs[0], after = glyphs.find(g => g.unicode === "A");
  if (shape === "inline" || shape === "two") {
    assert.equal(before!.baselineY, after!.baselineY);
    assert.ok(Math.abs(picture.matrix[5] - before!.baselineY) < 0.1, "image bottom aligns with text baseline");
    assert.ok(Math.abs(picture.matrix[4] - 95.4) < 0.3, "WASM inline horizontal offset");
    assert.ok(Math.abs(before!.baselineY - (792 - 58.35)) < 0.1, "WASM inline baseline");
    assert.ok(after!.matrix[4] >= images.at(-1)!.matrix[4] + 60);
    if (shape === "two") assert.equal(images[1]!.matrix[4], picture.matrix[4] + 60);
  } else if (shape !== "only") {
    assert.ok(before!.baselineY > picture.matrix[5] + 30);
    assert.ok(after!.baselineY < picture.matrix[5]);
  }
});

for (const failure of ["limit", "cancel"] as const) it(`keeps inline image output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(`<p>Before ${image} After</p>`);
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  await writeFuseFile(fs, "/doc.html", input);
  await writeFuseFile(fs, "/doc.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {
    filesystem: {...fs, async read(...args) {
      const bytes = await fs.read(...args);
      if (failure === "cancel") controller.abort(new Error("cancel inline image"));
      return bytes;
    }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
