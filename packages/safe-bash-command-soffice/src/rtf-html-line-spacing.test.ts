import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Single, double, group, pard and minimum controls: LibreOffice WASM 2.7.2
// RTF → ODT and corrected HTML → ODT effective line height. Minimum height
// takes precedence over inherited proportional spacing; no page/pixel parity.
const cases = [
  {name: "single", body: String.raw`Before\par Target\par After`, heights: ["100%", "100%", "100%"]},
  {name: "double then zero", body: String.raw`Before\par \sl480\slmult1 Target\par \sl0 After`, heights: ["100%", "200%", "100%"]},
  {name: "group", body: String.raw`\sl360\slmult1 Before\par {\sl480\slmult1 Target\par }After`, heights: ["150%", "200%", "150%"]},
  {name: "pard", body: String.raw`\sl480\slmult1 Before\par \pard Target\par After`, heights: ["200%", "100%", "100%"]},
  {name: "explicit single", body: String.raw`\sl480\slmult1 Before\par \sl240 Target\par After`, heights: ["200%", "100%", "100%"]},
  {name: "inline and paragraph properties", body: String.raw`Before\par \qr\li360\ri720\fi180\sb240\sa360\keep\keepn\widctlpar \sl480\slmult1 {\b Target}\par \pard After`, heights: ["100%", "200%", "100%"]},
  {name: "nested restoration", body: String.raw`\sl360\slmult1 Before\par {\sl480 {\sl0 Target\par }}After`, heights: ["150%", "100%", "150%"]},
  {name: "plain keeps spacing", body: String.raw`Before\par \sl480\slmult1\plain Target\par \sl0 After`, heights: ["100%", "200%", "100%"]},
  {name: "minimum then zero", body: String.raw`Before\par \sl720\slmult0 Target\par \sl0 After`, heights: ["100%", "36pt", "100%"]},
  {name: "minimum group", body: String.raw`\sl480\slmult0 Before\par {\sl720 Target\par }After`, heights: ["24pt", "36pt", "24pt"]},
  {name: "minimum pard", body: String.raw`\sl720\slmult0 Before\par \pard Target\par After`, heights: ["36pt", "100%", "100%"]},
  {name: "minimum to proportional", body: String.raw`\sl720\slmult0 Before\par \sl240\slmult1 Target\par After`, heights: ["36pt", "100%", "100%"]},
  {name: "minimum nested restoration", body: String.raw`\sl480\slmult0 Before\par {\sl720 {\sl0 Target\par }}After`, heights: ["24pt", "100%", "24pt"]},
  {name: "minimum plain", body: String.raw`Before\par \sl720\slmult0\plain Target\par \sl0 After`, heights: ["100%", "36pt", "100%"]},
  {name: "minimum inline and paragraph properties", body: String.raw`Before\par \qr\li360\ri720\fi180\sb240\sa360\keep\keepn\widctlpar \sl720\slmult0 {\b Target}\par \pard After`, heights: ["100%", "36pt", "100%"]},
  {name: "minimum fractional points", body: String.raw`Before\par \sl721\slmult0 Target\par \sl0 After`, heights: ["100%", "36.05pt", "100%"]},
  {name: "exact stays separate", body: String.raw`Before\par \sl-480\slmult0 Target\par \sl0 After`, heights: ["100%", undefined, "100%"]}
];
const encode = (body: string) => new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\paperw12240\paperh15840\margl1800\margr1800\margt1440\margb1440\f0\fs24 ${body}}`);

function paragraphs(bytes: Uint8Array) {
  const result: {text: string; height: string | undefined; remaining: string}[] = [];
  const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node && node.tagName === "p") {
      const style = node.attrs.find(attr => attr.name === "style");
      const declarations = (style?.value ?? "").split(";").filter(Boolean);
      const height = declarations.find(entry => entry.startsWith("line-height:"))?.slice("line-height:".length);
      if (style) style.value = declarations.filter(entry => !entry.startsWith("line-height:")).join(";");
      result.push({text: text(node), height, remaining: JSON.stringify(node.attrs) + serialize(node)});
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(new TextDecoder().decode(bytes)));
  return result;
}

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves RTF HTML line spacing (${route}, ${sample.name})`, async context => {
  const input = encode(sample.body), original = input.slice();
  const args = ["--headless", "--convert-to", "html", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array, control: Uint8Array;
  // Removing only the line-spacing controls must leave all other HTML intact.
  const unspaced = encode([String.raw`\sl-480`, String.raw`\sl720`, String.raw`\sl721`, String.raw`\sl480`, String.raw`\sl360`, String.raw`\sl240`, String.raw`\sl0`, String.raw`\slmult1`, String.raw`\slmult0`].reduce((body, control) => body.replaceAll(control, ""), sample.body));
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "group" || sample.name === "minimum group") {
      assert.equal(runSofficeCliSync(args, files).exitCode, 0);
      assert.deepEqual(files.get("/output/input.html"), output);
    }
    files.set("/input.rtf", unspaced);
    assert.equal((await runSofficeCli(args, files)).exitCode, 0);
    control = files.get("/output/input.html")!;
  } else {
    const fs = createMemoryFuseFileSystem(), reads = context.mock.method(PagedStorage.prototype, "read");
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
      output = await readFuseFile(fs, "/output/input.html");
      if (sample.name === "group" || sample.name === "minimum group") {
        assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks})).exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/output/input.html"), output);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.html"]);
      await writeFuseFile(fs, "/input.rtf", unspaced);
      assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
      control = await readFuseFile(fs, "/output/input.html");
      assert.ok(reads.mock.calls.length > 0);
      assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
    } finally { await fs.destroy(); }
  }
  const actual = paragraphs(output);
  assert.deepEqual(actual.map(({text, height}) => ({text, height})), ["Before", "Target", "After"].map((text, index) => ({text, height: sample.heights[index]})));
  assert.deepEqual(actual.map(p => p.remaining), paragraphs(control).map(p => p.remaining));
});

for (const sample of [cases[1]!, cases.find(sample => sample.name === "minimum then zero")!]) for (const failure of ["cancel", "input-limit", "output-limit", "destination"] as const) it(`preserves RTF HTML source, destination and cleanup on ${failure} (${sample.name})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel RTF HTML");
  const input = encode(sample.body), previous = new TextEncoder().encode("previous HTML");
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    if (failure === "destination") await mkdirFusePath(fs, "/input.html");
    else await writeFuseFile(fs, "/input.html", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && failure === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(reason);
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const convert = () => runSofficeFileCli(["--convert-to", "html", "/input.rtf"], {
      filesystem, signal: controller.signal,
      limits: failure === "output-limit" ? {maxOutputBytes: 100} : failure === "input-limit" ? {maxInputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "destination") {
      await assert.rejects(convert, {code: "EISDIR"});
      assert.deepEqual(await readFuseDirectory(fs, "/input.html"), []);
    } else {
      await assert.rejects(convert, error => failure === "cancel" ? error === reason : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  } finally { await fs.destroy(); }
});
