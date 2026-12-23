import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

for (const story of ["body", "header", "footer"] as const) {
  for (const threshold of [0, 25000, 75000, 100000, 50000, "gray", "plain"] as const) {
    it(`preserves DOCX ${story} picture threshold ${threshold} through the public command`, async () => {
      const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL(`./fixtures/docx-image-threshold/${story}.docx`, import.meta.url))));
      const path = [...parts.keys()].find(name => name.startsWith("word/") && name.endsWith(".xml") && decode(parts.get(name)).includes('<a:biLevel thresh="50000"/>'))!;
      const effect = threshold === "plain" ? "" : threshold === "gray" ? "<a:grayscl/>" : `<a:biLevel thresh="${threshold}"/>`;
      const xml = decode(parts.get(path));
      assert.ok(xml.includes('<a:biLevel thresh="50000"/>'));
      parts.set(path, new TextEncoder().encode(xml.replace('<a:biLevel thresh="50000"/>', effect)));
      const input = createStoredZipArchive(Object.fromEntries(parts)), original = input.slice();
      const source = [...parts].find(([name]) => name.startsWith("word/media/"))![1];
      const originalPixels = decodePngImage(source), fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        await writeFuseFile(fs, "/source.docx", input);
        const result = await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
          signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
        const output = readZipArchiveEntries(await readFuseFile(fs, "/source.odt"));
        const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(output.get(name))))]);
        const frames = nodes.filter(node => node.localName === "frame");
        assert.equal(frames.length, 1);
        const frame = frames[0]!;
        assert.equal(attr(frame, "width"), "48pt");
        assert.equal(attr(frame, "height"), "24pt");
        assert.equal(attr(frame, "anchor-type"), "as-char");
        assert.equal(attr(frame, "transform"), undefined);
        const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
        const properties = style.children.find(node => node.localName === "graphic-properties")!;
        assert.equal(attr(properties, "color-mode") ?? "standard", threshold === 50000 ? "mono" : threshold === "gray" ? "greyscale" : "standard");
        const image = frame.children.find(node => node.localName === "image")!;
        const bytes = output.get(attr(image, "href")!)!, pixels = decodePngImage(bytes);
        assert.equal(pixels.width, 80);
        assert.equal(pixels.height, 40);
        if (threshold === 50000 || typeof threshold === "string") assert.deepEqual(bytes, source);
        else {
          const blackColors: readonly string[] = threshold === 0 ? [] : threshold === 25000 ? ["0,0,255"]
            : threshold === 75000 ? ["255,0,0", "0,255,0", "0,0,255"] : ["255,0,0", "0,255,0", "0,0,255", "255,255,0"];
          let white = 0, black = 0, transparent = 0;
          for (let offset = 0; offset < pixels.data.length; offset += 4) {
            assert.equal(pixels.data[offset + 3], originalPixels.data[offset + 3], `alpha ${offset / 4}`);
            if (!pixels.data[offset + 3]) {transparent++; continue;}
            const sourceColor = [...originalPixels.data.subarray(offset, offset + 3)].join(",");
            const value = blackColors.includes(sourceColor) ? 0 : 255;
            const rgb = [...pixels.data.subarray(offset, offset + 3)];
            assert.deepEqual(rgb, [value, value, value], `pixel ${offset / 4}`);
            if (rgb.every(channel => channel === 255)) white++;
            else {assert.deepEqual(rgb, [0, 0, 0]); black++;}
          }
          // Decoded counts recorded from LibreOffice WASM 2.7.2; four opaque
          // quadrants surround an 800-pixel transparent hole.
          assert.deepEqual({white, black, transparent}, {
            white: threshold === 0 ? 2400 : threshold === 25000 ? 1800 : threshold === 75000 ? 600 : 0,
            black: threshold === 0 ? 0 : threshold === 25000 ? 600 : threshold === 75000 ? 1800 : 2400,
            transparent: 800
          });
        }
      } finally {await fs.destroy();}
    });
  }
}
