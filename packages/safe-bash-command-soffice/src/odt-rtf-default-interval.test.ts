import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";
import { docxFontFamilies } from "./docx-run-font.js";

const encode = (value: string) => new TextEncoder().encode(value);
function source(distance: string | undefined, family = "Arial") {
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/><style:paragraph-properties fo:margin-bottom="12pt"${distance === undefined ? "" : ` style:tab-stop-distance="${distance}"`}/></style:default-style><style:style style:name="Base" style:family="paragraph"/></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="54pt" fo:margin-right="54pt" fo:margin-top="54pt" fo:margin-bottom="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`),
    "content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Active" style:family="paragraph" style:parent-style-name="Base"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Active">First<text:tab/>12.34</text:p><text:p text:style-name="Active">Second<text:tab/>5.67<text:tab/>89.01</text:p><text:p text:style-name="Active">Again<text:tab/>890.12</text:p></office:text></office:body></office:document-content>')
  });
}

// Recorded LibreOfficeDev 24.8.8.0.0 WASM (Matbee 2.7.2): RTF exports
// reread to DOCX retain these document defaultTabStop values for all three
// fonts. Omitted normalizes to 720, unlike the original ODT's 1134-twip grid.
// Courier 72pt has unchanged glyph x coordinates but still requires 1440.
for (const family of ["Arial", "Times New Roman", "Courier New"]) {
  for (const [distance, twips] of [["24pt", 480], ["36pt", 720], ["48pt", 960], ["72pt", 1440], [undefined, 720]] as const) {
    it(`preserves recorded RTF default interval ${distance ?? "omitted"} for ${family}`, async () => {
      const fs = createMemoryFuseFileSystem(), input = source(distance, family);
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem: fs,
          stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
        const bytes = await readFuseFile(fs, "/input.rtf"), rtf = new TextDecoder().decode(bytes);
        const header = rtf.slice(0, rtf.indexOf("{\\fonttbl"));
        assert.ok(header.endsWith(`\\deftab${twips}`) || twips === 720 && !rtf.includes("\\deftab"), header);
        assert.equal(rtf.includes("\\tx"), false);
        const groups = new Map<number, number>(), fonts = new Map<number, number>(), colors = new Map<number, number>();
        const parser = rtfTextSteps(bytes.length);
        let step = parser.next(), text = "";
        while (!step.done) {
          const event = step.value;
          let value: number | undefined;
          if (event.kind === "read") value = bytes[event.position];
          else if (event.kind === "group-write") groups.set(event.index, event.value);
          else if (event.kind === "group-read") value = groups.get(event.index);
          else if (event.kind === "font-write") fonts.set(event.index, event.value);
          else if (event.kind === "color-write") colors.set(event.index, event.value);
          else if (event.kind === "color-read") value = colors.get(event.index);
          else if (event.kind === "text") {
            text += event.value;
            if (event.value !== "\n") {
              assert.equal(docxFontFamilies[fonts.get(event.font) ?? 0], family === "Courier New" ? "Courier" : family);
              assert.equal(event.size, 18);
              assert.equal(event.color, 0x3466a3);
            }
          }
          step = parser.next(value);
        }
        assert.equal(text, "First\t12.34\nSecond\t5.67\t89.01\nAgain\t890.12\n");
      } finally {await fs.destroy();}
    });
  }
}

for (const failure of ["zero twips", "RTF range", "attribute bound", "output limit", "cancel publication"] as const) {
  it(`keeps the source and previous RTF atomic on ${failure}`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
    const input = source(failure === "zero twips" ? "0.01pt" : failure === "RTF range" ? "107374182.4pt" : failure === "attribute bound" ? "1".repeat(65) + "pt" : "48pt");
    const saved = encode("previous RTF"), scratch = new Set<unknown>();
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
        const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
      },
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
      async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
      async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
      async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
        if (failure === "cancel publication") controller.abort(reason);
        return backing.publish!(...args);
      }
    };
    try {
      await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.rtf", saved);
      let diagnostic = "";
      const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 100} : {},
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      if (failure === "cancel publication" || failure === "output limit") {
        await assert.rejects(pending, error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
      } else {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(failure === "zero twips" ? "Invalid ODT tab distance" : failure === "RTF range" ? "ODT tab distance exceeds RTF range" : "Invalid ODT tab attribute"), diagnostic);
      }
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
      assert.equal(scratch.size, 0);
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
    } finally {await backing.destroy();}
  });
}

for (const [distance, twips] of [["2cm", 1134], ["56.7pt", 1134], ["107374182.35pt", 2147483647]] as const) {
  it(`exports authored ${distance} without treating it as an omitted interval`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", source(distance));
      const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const rtf = new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
      assert.ok(rtf.slice(0, rtf.indexOf("{\\fonttbl")).endsWith(`\\deftab${twips}`));
    } finally {await fs.destroy();}
  });
}
