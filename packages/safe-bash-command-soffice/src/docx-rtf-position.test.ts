import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import recorded from "./fixtures/docx-rtf-position/wasm.json" with {type: "json"};

function characters(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const text: Extract<RtfTextStep, {kind: "text"}>[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text" && event.value !== "\n") text.push(event);
    step = parser.next(value);
  }
  return text;
}

for (const row of recorded.cases) it(`retains fixed RTF baseline offsets: ${row.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-position/${row.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const control = row.position ? `{\\*\\updnprop10000}\\${row.position > 0 ? "up" : "dn"}${Math.abs(row.position)}` : "";
  if (control) assert.ok(row.referenceRun.includes(control), "recorded WASM fixed offset and full-size proportion");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let commandOutput: Uint8Array | undefined;
    // The matrix exercises the renderer once; one signed story checks the file API.
    for (const route of row.story === "header" && row.position < 0 ? ["command", "file"] : ["command"]) {
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
      let diagnostic = "";
      const io = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, "/output/input.rtf"), rtf = new TextDecoder().decode(output);
      const runs = characters(output), text = runs.map(run => run.value).join("");
      assert.equal(text, row.story === "body" ? "HeaderMixed Case Normal" : "Mixed Case NormalBody");
      const start = text.indexOf("Mixed Case");
      for (const [index, run] of runs.slice(start, start + "Mixed Case Normal".length).entries()) {
        assert.equal(run.position ?? 0, index < "Mixed Case".length ? row.position : 0, "neighbor stays at its normal baseline");
        assert.equal(run.size, 18, "fixed offsets keep the original font size");
        assert.equal(run.script, 0, "fixed offsets do not become automatic scripts");
        assert.equal(run.font, 1);
      }
      assert.ok(rtf.includes("{\\f1\\fnil Arial;}"));
      if (control) assert.equal(rtf.split(control).length, 2, "one full-size fixed offset");
      else assert.ok(!rtf.includes("\\updnprop"));
      // Compare with supplied pixel-exact repairs and unchanged zero controls.
      // Normalize explicit defaults, equivalent zero-position run splits and
      // the delimiter before the manual repair's ignored updnprop destination.
      const section = (value: string) => value.slice(value.indexOf("\\sectd"))
        .replaceAll("\\expndtw0", "").replaceAll(" {\\*\\updnprop", "{\\*\\updnprop")
        .replaceAll("\\fs36 Mixed Case}{\\plain\\kerning0\\cf1\\f1\\fs36  Normal", "\\fs36 Mixed Case Normal")
        .replaceAll("\\plain\\kerning0\\fs20 ", "\\plain\\kerning0 ").replaceAll("\\cf0\\fs20 \\par", "\\cf0 \\par");
      assert.equal(section(rtf), section(row.expectedSection));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(input, original);
      if (route === "command") commandOutput = output;
      else assert.deepEqual(output, commandOutput);
    }
  } finally {await fs.destroy();}
});
