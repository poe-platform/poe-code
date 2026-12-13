import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create();
document.addPage().setRawContentStream(Buffer.concat([
  Buffer.from("BI /W 2 /H 1 /BPC 8 /CS /G ID "), Buffer.from([17, 23]), Buffer.from(" EI")
]));
const input = document.save();

async function report(api: string, args: string[]) {
  const original = input.slice(), files = new Map<string, Uint8Array>([["in.pdf", input.slice()]]);
  let stdout: string;
  if (api === "command") {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(["in.pdf", ...args]), output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "scratch") files.set(name, await readFuseFile(fs, `/${name}`));
    }
    stdout = Buffer.concat(output).toString();
  } else {
    const result = api === "sync" ? runQpdfCliSync(["in.pdf", ...args], files) : await runQpdfCli(["in.pdf", ...args], files);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    stdout = result.stdout;
  }
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("in.pdf"), original);
  if (files.has("out.json")) { assert.equal(stdout, ""); stdout = Buffer.from(files.get("out.json")!).toString(); }
  return { json: JSON.parse(stdout), files };
}

// Native QPDF 12.4.2 reports this image only with externalization enabled and
// --ii-min-bytes=1. Resource names and object numbers are deliberately not fixed.
for (const api of ["sync", "async", "command"]) for (const version of [1, 2]) {
  for (const section of ["pages", "full"]) for (const mode of ["on", "off", "below-threshold"]) {
    it(`${api} JSON ${version} ${section} reports inline images with externalization ${mode}`, async () => {
      const { json, files } = await report(api, [
        `--json=${version}`, "--json-stream-data=inline",
        ...(section === "pages" ? ["--json-key=pages"] : []),
        ...(mode === "off" ? [] : ["--externalize-inline-images", `--ii-min-bytes=${mode === "on" ? 1 : 1024}`])
      ]);
      assert.equal(json.version, version);
      assert.deepEqual([...files.keys()], ["in.pdf"]);
      assert.equal(json.pages.length, 1);
      const page = json.pages[0];
      assert.equal(page.images.length, mode === "on" ? 1 : 0);
      assert.equal(page.contents.length, 1);
      if (section === "pages") assert.deepEqual(Object.keys(json).sort(), ["pages", "parameters", "version"]);
      const image = page.images[0];
      if (image) {
        assert.deepEqual([image.width, image.height, image.bitspercomponent, image.colorspace], [2, 1, 8, "/DeviceGray"]);
        assert.equal(image.filterable, true);
      }
      if (section === "full") {
        const objects = version === 1 ? json.objects : json.qpdf[1];
        const object = (ref: string) => objects[version === 1 ? ref : `obj:${ref}`];
        const pageDict = version === 1 ? object(page.object) : object(page.object).value;
        assert.equal(pageDict["/Contents"], page.contents[0]);
        const content = object(page.contents[0]);
        assert.ok(content);
        if (image) {
          let resources = pageDict["/Resources"];
          if (typeof resources === "string") resources = version === 1 ? object(resources) : object(resources).value;
          assert.equal(resources["/XObject"][image.name], image.object);
          const imageDict = version === 1 ? object(image.object) : object(image.object).stream.dict;
          assert.deepEqual([imageDict["/Subtype"], imageDict["/Width"], imageDict["/Height"], imageDict["/BitsPerComponent"], imageDict["/ColorSpace"]], ["/Image", 2, 1, 8, "/DeviceGray"]);
          if (version === 2) {
            assert.deepEqual(Buffer.from(object(image.object).stream.data, "base64"), Buffer.from([17, 23]));
            assert.ok(Buffer.from(content.stream.data, "base64").toString().includes(`${image.name} Do`));
          }
        } else if (version === 2) {
          assert.ok(Buffer.from(content.stream.data, "base64").includes(Buffer.from("BI")));
        }
      }
    });
  }
  for (const selected of [false, true]) it(`${api} JSON ${version} selects external image objects and stream files: ${selected}`, async () => {
    const args = [`--json=${version}`, "--externalize-inline-images", "--ii-min-bytes=1"];
    const { json: full } = await report(api, args);
    assert.equal(full.pages[0].images.length, 1);
    const ref: string = full.pages[0].images[0].object;
    const { json, files } = await report(api, [...args, "--json-stream-data=file", "out.json",
      ...(selected ? [`--json-key=${version === 1 ? "objects" : "qpdf"}`, `--json-object=${ref.split(" ").slice(0, 2).join(",")}`] : [])]);
    const objects = version === 1 ? json.objects : json.qpdf[1], key = version === 1 ? ref : `obj:${ref}`;
    assert.ok(objects[key]);
    if (selected) {
      assert.deepEqual(Object.keys(objects), [key]);
      assert.deepEqual(Object.keys(json).sort(), [version === 1 ? "objects" : "qpdf", "parameters", "version"].sort());
    }
    if (version === 1) assert.deepEqual([...files.keys()].sort(), ["in.pdf", "out.json"]);
    else {
      const stream = objects[key].stream;
      assert.deepEqual(Buffer.from(files.get(stream.datafile)!), Buffer.from([17, 23]));
      const sidecars = Object.values(objects).flatMap(value => {
        const stream = (value as { stream?: { datafile?: string } }).stream;
        return stream?.datafile ? [stream.datafile] : [];
      });
      assert.deepEqual([...files.keys()].sort(), ["in.pdf", "out.json", ...sidecars].sort());
    }
  });
}

for (const api of ["sync", "async", "command"]) for (const mode of ["on", "off", "below-threshold"]) {
  it(`${api} v1 JSON retains physical stream lengths with externalization ${mode}`, async () => {
    const args = mode === "off" ? [] : ["--externalize-inline-images", `--ii-min-bytes=${mode === "on" ? 1 : 1024}`];
    const { json } = await report(api, [...args, "--json=1", "--json-stream-data=inline"]);
    const { json: raw } = await report(api, [...args, "--json=2", "--json-stream-data=inline", "--decode-level=none"]);
    const { json: info } = await report(api, [...args, "--json=1", "--json-key=objectinfo"]);
    const page = json.pages[0];
    for (const ref of [...page.contents, ...page.images.map((image: { object: string }) => image.object)]) {
      const stream = raw.qpdf[1][`obj:${ref}`].stream;
      const length = Buffer.from(stream.data, "base64").length;
      assert.ok(length > 0);
      assert.equal(json.objects[ref]["/Length"], length);
      assert.equal(json.objectinfo[ref].stream.length, length);
      assert.equal(info.objectinfo[ref].stream.length, length);
      assert.equal(stream.dict["/Length"], undefined);
    }
    if (mode === "on") {
      assert.equal(json.objects[page.contents[0]]["/Filter"], "/FlateDecode");
      const image = json.objects[page.images[0].object];
      assert.equal(image["/Filter"], undefined);
      assert.equal(image["/Length"], 2);
    }
  });
}
