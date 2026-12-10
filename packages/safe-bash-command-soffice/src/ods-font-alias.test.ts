import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));
for (const alias of ["Arial1", "RenamedFace"]) it(`exports the declared Arial family for ${alias} through both APIs`, async () => {
  const entries = readZipArchiveEntries(original);
  for (const part of ["content.xml", "styles.xml"]) {
    let xml = new TextDecoder().decode(entries.get(part)!);
    // Remove only the drawing, keeping formula namespace declarations intact.
    if (part === "content.xml") {
      const start = xml.indexOf("<draw:frame "), end = xml.indexOf("</draw:frame>", start);
      assert.ok(start >= 0 && end > start);
      xml = xml.slice(0, start) + xml.slice(end + "</draw:frame>".length);
    }
    xml = xml.split('style:name="Arial1"').join(`style:name="${alias}"`)
      .split('style:font-name="Arial1"').join(`style:font-name="${alias}"`);
    entries.set(part, new TextEncoder().encode(xml));
  }
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
    const args = ["--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "buffered" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    if (reference) assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(reference));
    reference = output;
    const styles = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/styles.xml")!));
    const fonts = styles.children.find(node => node.localName === "fonts")!.children;
    const bold = fonts.filter(font => font.children.some(node => node.localName === "b" &&
      !node.attributes.some(attribute => attribute.localName === "val" && attribute.value === "0")));
    assert.ok(bold.length > 0);
    for (const font of bold) assert.equal(font.children.find(node => node.localName === "name")?.attributes
      .find(attribute => attribute.localName === "val")?.value, "Arial");
    assert.ok(!JSON.stringify(fonts).includes(alias));
  }
});
