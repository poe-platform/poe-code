import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file"] as const) {
  for (const [name, pages] of [["odt-body-pagecount", 1], ["odt-rtf-two-pagecount", 2]] as const) {
    it(`retains total-page fields and page breaks in ${name} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.odt`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
      let diagnostic = "";
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const output = await readFuseFile(fs, "/output/input.rtf"), rtf = new TextDecoder().decode(output);
      assert.equal(rtf.split("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt ").length - 1, pages);
      assert.equal(rtf.split("\\page\n").length - 1, pages - 1);
      let visible = "";
      for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
      assert.deepEqual(visible.split("\n").map(line => line.trim()).filter(Boolean), Array.from({length: pages}, () => "Total: 1"));
    });
  }
}
