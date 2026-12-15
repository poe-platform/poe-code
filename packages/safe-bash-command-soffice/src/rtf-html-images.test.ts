import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { decodePngImage } from "@poe-code/image-ast";
import { encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// PNG bytes, paragraph tokens and RGB hash recorded from LibreOffice WASM 2.7.2
// importing the original RTF and equivalent HTML. Display size is 24pt (32px).
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda30000002d49444154789cedcdb10d000008c330e0ff9fe1864a8ccedebab7b2bab2c584ff71000000000000000000e0ab03917a023f55320bb40000000049454e44ae426082", "hex");
const picture = String.raw`{\pict\pngblip\picw32\pich32\picwgoal480\pichgoal480 ${png.toString("hex")}}`;
const inputFor = (body: string) => new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 ${body}}`);
const cases = [
  {name: "plain", body: "Before After", paragraphs: ["Before After"], count: 0},
  {name: "inline", body: `Before ${picture} After`, paragraphs: ["Before [image] After"], count: 1},
  {name: "paragraph", body: String.raw`Before\par ${picture}\par After`, paragraphs: ["Before", "[image]", "After"], count: 1},
  {name: "double", body: `Before ${picture}${picture} After`, paragraphs: ["Before [image][image] After"], count: 2},
  {name: "leading", body: `${picture} After`, paragraphs: ["[image] After"], count: 1},
  {name: "trailing", body: `Before ${picture}`, paragraphs: ["Before [image]"], count: 1},
  {name: "authored size", body: picture.replace("picwgoal480\\pichgoal480", "picwgoal960\\pichgoal240"), paragraphs: ["[image]"], count: 1},
  {name: "text page boundary", body: "a".repeat(4095) + picture + " After", paragraphs: ["a".repeat(4095) + "[image] After"], count: 1},
  {name: "breaks and escaping", body: String.raw`<&\u233?\line ${picture}\line After`, paragraphs: ["<&é\n[image]\nAfter"], count: 1}
];

function contents(output: Uint8Array) {
  const paragraphs: string[] = [], images: DefaultTreeAdapterMap["element"][] = [];
  function visit(node: DefaultTreeAdapterMap["node"], paragraph = -1) {
    if ("tagName" in node) {
      if (node.tagName === "p") { paragraph = paragraphs.length; paragraphs.push(""); }
      if (node.tagName === "img") { assert.ok(paragraph >= 0); images.push(node); paragraphs[paragraph] += "[image]"; }
      if (node.tagName === "br" && paragraph >= 0) paragraphs[paragraph] += "\n";
    }
    if (node.nodeName === "#text" && "value" in node && paragraph >= 0) paragraphs[paragraph] += node.value;
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, paragraph);
  }
  visit(parse(new TextDecoder().decode(output)));
  return {paragraphs, images};
}

for (const route of ["async", "file"] as const) for (const sample of cases) it(`retains PNG pictures in RTF HTML (${route}, ${sample.name})`, async () => {
  const input = inputFor(sample.body), original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.rtf"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "double") {
      const syncFiles = new Map([["/input.rtf", input]]);
      assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 0);
      assert.deepEqual(syncFiles.get("/input.html"), output);
    }
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    output = await readFuseFile(fs, "/input.html");
    if (sample.name === "double") {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), output);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
  const {paragraphs, images} = contents(output);
  assert.deepEqual(paragraphs, sample.paragraphs);
  assert.equal(images.length, sample.count);
  for (const image of images) {
    const attrs = Object.fromEntries(image.attrs.map(attr => [attr.name, attr.value]));
    assert.equal(attrs.width, sample.name === "authored size" ? "64" : "32");
    assert.equal(attrs.height, sample.name === "authored size" ? "16" : "32");
    assert.equal(attrs.src, `data:image/png;base64,${png.toString("base64")}`);
    const decoded = decodePngImage(Buffer.from(attrs.src.slice(attrs.src.indexOf(",") + 1), "base64"));
    assert.equal(decoded.width, 32); assert.equal(decoded.height, 32);
    assert.equal(createHash("sha256").update(decoded.data.filter((_, index) => index % 4 !== 3)).digest("hex"), "c62df8d85984bd8c951e258ac4fb11685ce4ea141fe9d78cb1801d9cb0e137b7");
  }
});

it("preserves large PNG bytes across base64 chunks and multiple retained inputs", async () => {
  const data = new Uint8Array(96 * 96 * 4);
  let state = 7;
  for (let index = 0; index < data.length; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[index] = state >>> 24;
  }
  const large = encodePng({width: 96, height: 96, data});
  assert.ok(large.length > 24576);
  const input = inputFor(String.raw`Before {\pict\pngblip\picwgoal480\pichgoal480 ${Buffer.from(large).toString("hex")}} After`);
  const args = ["--convert-to", "html", "/first.rtf", "/second.rtf"];
  for (const route of ["async", "file"] as const) {
    const files = new Map([["/first.rtf", input], ["/second.rtf", input]]), fs = createMemoryFuseFileSystem();
    if (route === "async") {
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
    } else {
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      assert.equal((await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}})).exitCode, 0);
    }
    for (const stem of ["first", "second"]) {
      const output = route === "async" ? files.get(`/${stem}.html`)! : await readFuseFile(fs, `/${stem}.html`);
      const {paragraphs, images} = contents(output);
      assert.deepEqual(paragraphs, ["Before [image] After"]);
      assert.equal(images.length, 1);
      assert.equal(images[0]!.attrs.find(attr => attr.name === "src")!.value, `data:image/png;base64,${Buffer.from(large).toString("base64")}`);
      assert.deepEqual(route === "async" ? files.get(`/${stem}.rtf`) : await readFuseFile(fs, `/${stem}.rtf`), input);
    }
  }
});

for (const mode of ["budget", "cancel", "write", "invalid"] as const) it(`keeps PNG HTML output atomic and releases storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = inputFor(`Before ${mode === "invalid" ? picture.replace("89504e47", "00504e47") : picture + picture} After`);
  const saved = new TextEncoder().encode("saved");
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.html", saved);
  const scratch = new Set<unknown>();
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {
      scratch.delete(args[1]); return target.release(...args);
    };
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      const source = (async function* () {
        for await (const bytes of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })();
      return target.publish!(parent, name, source, options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  let stderr = "";
  const conversion = runSofficeFileCli(["--convert-to", "html", "/input.rtf"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 400} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (mode === "invalid") {
    assert.equal((await conversion).exitCode, 1);
    assert.ok(stderr.includes("Invalid RTF PNG signature"), stderr);
  } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
});
