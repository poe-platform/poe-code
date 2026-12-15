import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// First four controls: LibreOffice WASM 2.7.2 RTF → ODT and corrected HTML →
// ODT effective before spacing, in points. This does not claim page/pixel parity.
const cases = [
  {name: "plain", body: String.raw`Before\par Target\par After`, before: [0, 0, 0]},
  {name: "on", body: String.raw`Before\par \sb360 Target\par \sb0 After`, before: [0, 18, 0]},
  {name: "group", body: String.raw`\sb120 Before\par {\sb360 Target\par }After`, before: [6, 18, 6]},
  {name: "pard", body: String.raw`\sb360 Before\par \pard Target\par After`, before: [18, 0, 0]},
  {name: "explicit zero", body: String.raw`\sb360 Before\par \sb0 Target\par After`, before: [18, 0, 0]},
  {name: "inline and paragraph properties", body: String.raw`Before\par \qr\li360\ri720\fi180\sa240\sl480\slmult1\keep\keepn\widctlpar \sb360 {\b Target}\par \pard After`, before: [0, 18, 0]},
  {name: "nested restoration", body: String.raw`\sb120 Before\par {\sb360 {\sb0 Target\par }}After`, before: [6, 0, 6]},
  {name: "plain keeps spacing", body: String.raw`Before\par \sb360\plain Target\par \sb0 After`, before: [0, 18, 0]}
];
const encode = (body: string) => new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\paperw12240\paperh15840\margl1800\margr1800\margt1440\margb1440\f0\fs24 ${body}}`);

function paragraphs(bytes: Uint8Array) {
  const result: {text: string; before: string | undefined; remaining: string}[] = [];
  const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node && node.tagName === "p") {
      const style = node.attrs.find(attr => attr.name === "style");
      const declarations = (style?.value ?? "").split(";").filter(Boolean);
      const before = declarations.find(entry => entry.startsWith("margin-top:"))?.slice("margin-top:".length);
      if (style) style.value = declarations.filter(entry => !entry.startsWith("margin-top:")).join(";");
      result.push({text: text(node), before, remaining: JSON.stringify(node.attrs) + serialize(node)});
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(new TextDecoder().decode(bytes)));
  return result;
}

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves RTF HTML space before paragraphs (${route}, ${sample.name})`, async context => {
  const input = encode(sample.body), original = input.slice();
  const args = ["--headless", "--convert-to", "html", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array, control: Uint8Array;
  // Removing only the authored before controls must leave all other HTML intact.
  const unspaced = encode(sample.body.replaceAll(String.raw`\sb120`, "").replaceAll(String.raw`\sb360`, "").replaceAll(String.raw`\sb0`, ""));
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "group") {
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
      if (sample.name === "group") {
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
  assert.deepEqual(actual.map(({text, before}) => ({text, before})), ["Before", "Target", "After"].map((text, index) => ({text, before: `${sample.before[index]}pt`})));
  assert.deepEqual(actual.map(p => p.remaining), paragraphs(control).map(p => p.remaining));
});

for (const failure of ["cancel", "input-limit", "output-limit", "destination"] as const) it(`preserves spaced RTF HTML source, destination and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel RTF HTML");
  const input = encode(cases[1]!.body), previous = new TextEncoder().encode("previous HTML");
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
