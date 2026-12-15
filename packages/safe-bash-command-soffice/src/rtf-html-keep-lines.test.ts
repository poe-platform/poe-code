import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// These exact inputs were read by LibreOffice WASM 2.7.2 as RTF and as HTML
// with page-break-inside corrected. Both reads produced these 18 paragraph flags.
// Custom @page rendering/raster parity is outside this property comparison.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/rtf-keep-lines.json", import.meta.url), "utf8")) as {name: string; input: string}[];
const encode = (value: string) => new TextEncoder().encode(value);

function paragraphs(bytes: Uint8Array) {
  const result: {text: string; inside: string; before: string; after: string}[] = [];
  const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node && node.tagName === "p") {
      const style = Object.fromEntries((node.attrs.find(attr => attr.name === "style")?.value ?? "").split(";").filter(Boolean).map(entry => entry.split(":").map(value => value.trim())));
      result.push({text: text(node), inside: style["page-break-inside"] ?? "auto", before: style["page-break-before"] ?? "auto", after: style["page-break-after"] ?? "auto"});
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(new TextDecoder().decode(bytes)));
  return result;
}

for (const route of ["sync", "file"] as const) for (const fixture of fixtures) it(`preserves recorded RTF HTML keep-lines ownership (${route}, ${fixture.name})`, async context => {
  const input = encode(fixture.input), original = input.slice();
  const args = ["--headless", "--convert-to", "html", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/input.html")!;
    if (fixture.name === "group") {
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(paragraphs(files.get("/output/input.html")!), paragraphs(output));
    }
    assert.deepEqual(files.get("/input.rtf"), original);
  } else {
    const fs = createMemoryFuseFileSystem();
    const reads = context.mock.method(PagedStorage.prototype, "read");
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
      output = await readFuseFile(fs, "/output/input.html");
      if (fixture.name === "reset") {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/output/input.html"), output);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.html"]);
      assert.ok(reads.mock.calls.length > 0);
      assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
    } finally { await fs.destroy(); }
  }
  const texts = [...Array.from({length: 16}, (_, index) => `Before ${String(index + 1).padStart(2, "0")}`), "Target paragraph starts here and continues onto its second line.", "After"];
  assert.deepEqual(paragraphs(output), texts.map((text, index) => ({text,
    inside: (fixture.name === "reset" ? index < 16 : (fixture.name === "on" || fixture.name === "group") && index === 16) ? "avoid" : "auto",
    before: "auto", after: "auto"
  })));
});

for (const failure of ["cancel", "input-limit", "output-limit"] as const) it(`preserves RTF HTML source, sentinel and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel RTF HTML");
  const input = encode(fixtures.find(fixture => fixture.name === "on")!.input), previous = encode("previous HTML");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.html", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(reason);
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.rtf"], {
      filesystem, signal: controller.signal,
      limits: failure === "output-limit" ? {maxOutputBytes: 100} : failure === "input-limit" ? {maxInputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  } finally { await fs.destroy(); }
});
