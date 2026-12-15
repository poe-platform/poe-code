import assert from "node:assert/strict";
import { it } from "node:test";
import { encodePng, encodeJpeg } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const bitmap = {width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)};
const png = encodePng({...bitmap, data: bitmap.data.slice()}), jpeg = encodeJpeg(bitmap);
const picture = (id = "png", extent = '<wp:extent cx="304800" cy="152400"/>') => `<w:drawing><wp:inline>${extent}<a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (content: string) => `<w:p>${content}</w:p>`;
const inputFor = (body: string, media = true) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`),
  "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="png" Target="media/picture.png"/><Relationship Id="jpeg" Target="media/picture.jpeg"/></Relationships>'),
  ...(media ? {"word/media/picture.png": png, "word/media/picture.jpeg": jpeg} : {})
});
const img = (bytes: Uint8Array, type = "png", dimensions = ' width="32" height="16"') => `<img src="data:image/${type};base64,${Buffer.from(bytes).toString("base64")}"${dimensions}>`;

it("preserves raster bytes, occurrences, dimensions and flow in DOCX HTML through every async route", async () => {
  const inline = run("Before") + `<w:r>${picture()}<w:t>Between</w:t>${picture("jpeg")}</w:r>` + run("After");
  const body = paragraph(inline) + paragraph(run("Before")) + paragraph(`<w:r>${picture()}</w:r>`) + paragraph(run("After")) +
    `<w:tbl><w:tr><w:tc>${paragraph(inline)}</w:tc><w:tc>${paragraph(`<w:r>${picture("png", "")}</w:r>`)}</w:tc></w:tr></w:tbl>` +
    paragraph(`<w:r><w:t>Before</w:t>${picture()}<w:br/>${picture()}<w:t>After</w:t></w:r>`) + paragraph(run("No picture"));
  const input = inputFor(body);
  const content = `Before${img(png)}Between${img(jpeg, "jpeg")}After`;
  const expected = `<p style="margin-bottom:0pt;line-height:100%">${content}</p>\n<p style="margin-bottom:0pt;line-height:100%">Before</p>\n<p style="margin-bottom:0pt;line-height:100%">${img(png)}</p>\n<p style="margin-bottom:0pt;line-height:100%">After</p>\n<table>\n  <tr><td><p>${content}</p></td><td><p>${img(png, "png", "")}</p></td></tr>\n</table>\n<p style="margin-bottom:0pt;line-height:100%">Before${img(png)}<br>${img(png)}After</p>\n<p style="margin-bottom:0pt;line-height:100%">No picture</p>\n`;
  for (const route of ["async", "file", "command"] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "html", "/input.docx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    let output: Uint8Array;
    if (route === "async") {
      const files = new Map([["/input.docx", input.slice()]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), input);
      assert.equal(files.size, 2);
      output = files.get("/input.html")!;
    } else {
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/input.html");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
    }
    assert.equal(new TextDecoder().decode(output).split("<body>\n")[1]?.split("</body>")[0], expected, route);
  }
});

for (const mode of ["missing", "dimension", "budget", "cancel"] as const) it(`keeps DOCX HTML output atomic and cleans resources on ${mode}`, async () => {
  const input = inputFor(paragraph(`<w:r>${picture("png", mode === "dimension" ? '<wp:extent cx="invalid" cy="152400"/>' : undefined)}</w:r>`), mode !== "missing");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  const saved = encode("existing output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.html", saved);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(reason);
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  let stderr = "";
  const conversion = runSofficeFileCli(["--convert-to", "html", "/input.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (mode === "cancel" || mode === "budget") await assert.rejects(conversion, error => mode === "cancel" ? error === reason : error instanceof RangeError);
  else {
    assert.equal((await conversion).exitCode, 1);
    assert.ok(stderr.includes(mode === "missing" ? "Missing referenced DOCX image" : "Invalid DOCX image dimension"), stderr);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});

it("streams image payloads across base64 chunk boundaries without changing bytes", async () => {
  const data = new Uint8Array(128 * 128 * 4);
  let state = 7;
  for (let index = 0; index < data.length; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[index] = state >>> 24;
  }
  const large = encodePng({width: 128, height: 128, data});
  assert.ok(large.length > 24576);
  const entries = {"word/document.xml": encode(`<w:p><w:r>${picture()}</w:r></w:p>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="png" Target="media/picture.png"/></Relationships>'),
    "word/media/picture.png": large};
  const files = new Map([["/input.docx", createStoredZipArchive(entries)]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(img(large)));
});

it("keeps a picture-free DOCX image-free even with unused media", async () => {
  const files = new Map([["/input.docx", inputFor(paragraph(run("Before After")))]]);
  assert.equal((await runSofficeCli(["--convert-to", "html", "/input.docx"], files)).exitCode, 0);
  const html = new TextDecoder().decode(files.get("/input.html"));
  assert.ok(html.includes("<p style=\"margin-bottom:0pt;line-height:100%\">Before After</p>"));
  assert.ok(!html.includes("<img"));
});
