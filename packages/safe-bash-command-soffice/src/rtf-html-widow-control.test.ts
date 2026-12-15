import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice WASM 2.7.2 RTF/HTML -> ODT reads establish paragraph ownership:
// enabled Target has widows/orphans 2/2; disabled paragraphs have 0/0.
// CSS 1/1 expresses disabled protection legally. No page/raster parity claim.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/rtf-widow-control.json", import.meta.url), "utf8")) as {name: string; input: string}[];
const encode = (value: string) => new TextEncoder().encode(value);

function paragraphs(bytes: Uint8Array) {
  const result: {text: string; widows: string | undefined; orphans: string | undefined; inside: string; before: string; after: string}[] = [];
  const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node && node.tagName === "p") {
      const style = Object.fromEntries((node.attrs.find(attr => attr.name === "style")?.value ?? "").split(";").filter(Boolean).map(entry => entry.split(":").map(value => value.trim())));
      result.push({text: text(node), widows: style.widows, orphans: style.orphans, inside: style["page-break-inside"] ?? "auto", before: style["page-break-before"] ?? "auto", after: style["page-break-after"] ?? "auto"});
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(new TextDecoder().decode(bytes)));
  return result;
}

for (const route of ["sync", "file"] as const) for (const fixture of [...fixtures, {
  name: "scope",
  input: String.raw`{\rtf1\nowidctlpar Before\par {\widctlpar Enabled\par {\nowidctlpar Disabled\par}Restored\par}\nowidctlpar After\par\widctlpar\pard Reset\par\widctlpar\plain Plain\par}`
}]) it(`preserves RTF HTML widow/orphan protection (${route}, ${fixture.name})`, async context => {
  const input = encode(fixture.input), original = input.slice();
  const args = ["--headless", "--convert-to", "html", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/input.html")!;
    if (fixture.name === "15-3-1") {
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
      if (fixture.name === "15-3-1") {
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
  const [before, lines, enabled] = fixture.name.split("-").map(Number);
  const texts = fixture.name === "scope" ? ["Before", "Enabled", "Disabled", "Restored", "After", "Reset", "Plain"] : [
    ...Array.from({length: before!}, (_, index) => `Before ${String(index + 1).padStart(2, "0")}`),
    "Target paragraph starts here and continues onto its second line then finishes with a third line of text." + (lines === 4 ? " More words complete a fourth line." : ""), "After"
  ];
  assert.deepEqual(paragraphs(output), texts.map((text, index) => {
    const protectedParagraph = fixture.name === "scope" ? [1, 3, 6].includes(index) : enabled === 1 && index === before;
    return {text, widows: protectedParagraph ? "2" : "1", orphans: protectedParagraph ? "2" : "1", inside: "auto", after: "auto", before: "auto"};
  }));
});

for (const failure of ["cancel", "input-limit", "output-limit"] as const) it(`preserves protected RTF HTML source, sentinel and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel RTF HTML");
  const input = encode(fixtures.find(fixture => fixture.name === "15-3-1")!.input), previous = encode("previous HTML");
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
