import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const link = (url: string, label = "OpenA") => String.raw`{\field{\*\fldinst HYPERLINK ${url}}{\fldrslt ${label}}}`;
const url = "https://example.test/a";
const longUrl = url + "?q=" + "a&".repeat(9000);
const cases = [
  {name: "plain", body: "OpenA", text: "OpenA", links: []},
  {name: "quoted", body: link(`"${url}?x=1&y=2"`), text: "OpenA", links: [[url + "?x=1&y=2", "OpenA"]]},
  {name: "unquoted", body: link(url), text: "OpenA", links: [[url, "OpenA"]]},
  {name: "split label", body: link(`"${url}"`, String.raw`Open{\b A}`), text: "OpenA", links: [[url, "OpenA"]]},
  {name: "two links", body: link(`"${url}"`) + " middle " + link('"https://example.test/b"', "OpenB"), text: "OpenA middle OpenB", links: [[url, "OpenA"], ["https://example.test/b", "OpenB"]]},
  {name: "empty URL", body: link('""'), text: "OpenA", links: []},
  {name: "repeated labels", body: link(url) + " OpenA " + link("https://example.test/b") + link(url), text: "OpenA OpenA OpenAOpenA", links: [[url, "OpenA"], ["https://example.test/b", "OpenA"], [url, "OpenA"]]},
  {name: "escaped and paged", body: "a".repeat(4094) + link(`"${url}?x=&quot;&y=2"`, String.raw`<&\u233?OpenA>`), text: "a".repeat(4094) + "<&éOpenA>", links: [[url + "?x=&quot;&y=2", "<&éOpenA>"]]},
  {name: "long URL", body: link(`"${longUrl}"`), text: "OpenA", links: [[longUrl, "OpenA"]]},
  {name: "other field", body: String.raw`{\field{\*\fldinst DATE}{\fldrslt OpenA}}`, text: "OpenA", links: []}
];

for (const route of ["async", "file"] as const) for (const sample of cases) it(`retains RTF HTML hyperlink ownership (${route}, ${sample.name})`, async () => {
  // The first six controls reproduce the reduced source RTF and recorded URL/label pairs.
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 Before ${sample.body} After}`);
  const original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.rtf"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    assert.equal((await runSofficeCli(args, files)).exitCode, 0);
    output = files.get("/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "two links") {
      const syncFiles = new Map([["/input.rtf", input]]);
      assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 0);
      assert.deepEqual(syncFiles.get("/input.html"), output);
      assert.deepEqual(syncFiles.get("/input.rtf"), original);
    }
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    output = await readFuseFile(fs, "/input.html");
    if (sample.name === "two links") {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), output);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
  const links: string[][] = [];
  let text = "";
  function visit(node: DefaultTreeAdapterMap["node"], inBody = false, anchor?: string[]) {
    if ("tagName" in node) {
      inBody ||= node.tagName === "body";
      if (node.tagName === "a") {
        assert.equal(anchor, undefined, "anchors must not nest");
        anchor = [node.attrs.find(attr => attr.name === "href")!.value, ""];
        links.push(anchor);
      }
    }
    if (node.nodeName === "#text" && "value" in node) {
      if (inBody) text += node.value;
      if (anchor) anchor[1] += node.value;
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, inBody, anchor);
  }
  visit(parse(new TextDecoder().decode(output)));
  assert.equal(text.trim(), `Before ${sample.text} After`);
  assert.deepEqual(links, sample.links);
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps hyperlink HTML output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new TextEncoder().encode(String.raw`{\rtf1 Before ${link(`"${longUrl}"`)} After}`), saved = new TextEncoder().encode("saved");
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
  await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.rtf"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 1000} : {},
    stdout: {async write() {}}, stderr: {async write() {assert.fail("unexpected diagnostic");}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
});
