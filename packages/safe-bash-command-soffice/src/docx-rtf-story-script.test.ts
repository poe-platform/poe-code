import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import recorded from "./fixtures/docx-rtf-story-script/wasm.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function runProperties(rtf: string, text: string) {
  const at = rtf.indexOf(text);
  assert.ok(at >= 0, `missing authored text: ${text}`);
  const start = rtf.lastIndexOf("{", at);
  // Equivalent adjacent text can share this run; its payload is not part of the last control.
  return rtf.slice(start + 1, at).trim().split("\\").map(control => control.split(" ")[0]);
}
function letters(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let text = "", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text" && event.value !== "\n") text += event.value;
    step = parser.next(value);
  }
  return text;
}

for (const row of recorded.cases) it(`preserves editable RTF script: ${row.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-story-script/${row.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const enabled = row.mode === "on" || row.mode === "inherited";
  const script = row.property === "superscript" ? "super" : "sub";
  if (enabled) assert.ok(runProperties(row.referenceRun, "Mixed Case").includes(script));
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let commandOutput: Uint8Array | undefined;
    // Exercise the matrix once; the shared file API gets enabled story coverage.
    for (const route of enabled && row.story !== "body" ? ["command", "file"] : ["command"]) {
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/source.docx"];
      let diagnostic = "";
      const io = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, "/source.rtf"), rtf = decode(output);
      const target = runProperties(rtf, "Mixed Case"), normal = runProperties(rtf, "Normal");
      assert.equal(target.includes(script), enabled, "preserve script alignment");
      for (const properties of [target, normal]) {
        for (const property of ["f1", "fs36", "cf1", "kerning0"]) assert.ok(properties.includes(property), property);
      }
      assert.ok(!normal.includes("super") && !normal.includes("sub"), "neighbor remains at baseline");
      assert.equal(letters(output), row.story === "body" ? "HeaderMixed Case Normal" : "Mixed Case NormalBody");
      // Compare the entire section with the supplied pixel-exact property-only
      // repair (or unchanged baseline/body control). Normalize newer explicit
      // default spacing, empty-run font resets and equivalent reset run splits.
      assert.equal(rtf.slice(rtf.indexOf("\\sectd")).replaceAll("\\expndtw0", "")
        .replaceAll("{\\plain\\kerning0\\cf1\\f1\\fs36 Mixed Case}{\\plain\\kerning0\\cf1\\f1\\fs36  Normal}", "{\\plain\\kerning0\\cf1\\f1\\fs36 Mixed Case Normal}")
        .replaceAll("\\plain\\kerning0\\fs20 ", "\\plain\\kerning0 ").replaceAll("\\cf0\\fs20 \\par", "\\cf0 \\par"), row.expectedSection);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
      assert.deepEqual(input, original);
      if (route === "command") commandOutput = output;
      else assert.deepEqual(output, commandOutput);
    }
  } finally {await fs.destroy();}
});
