import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

// WinAnsi Helvetica: café résumé € & < >, with accented and escaped metadata.
const doc = PdfDocument.load(new Uint8Array(readFileSync(new URL("./fixtures/html-encoding.pdf", import.meta.url))));
const outline = doc.cos.allocateObject(cosDict({ Title: cosString("Résumé & <Guide>"), Dest: cosArray([doc.getPage(0).ref, cosName("Fit")]) }));
dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", cosDict({ First: outline, Last: outline }));
const input = doc.save();

for (const route of ["retained", "sync"]) for (const encoding of ["Latin1", "UTF-8", "ASCII7", "UTF-16"]) {
  for (const flags of [["-noframes"], ["-xml", "-noframes"], [], ["-c"], ["-s"]]) {
    test(`HTML files honor ${encoding} bytes, metadata and geometry (${route}, ${flags.join(" ")})`, async () => {
      const files = new Map([["/input.pdf", input]]);
      const args = ["-i", "-q", "-enc", encoding, ...flags, "/input.pdf", flags.includes("-xml") ? "/out.xml" : "/out.html"];
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand({ limits: { maxInputBytes: input.length } }).execute({
          command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
          stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } }
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        for (const entry of await readFuseDirectory(fs, "/")) {
          const name = new TextDecoder().decode(entry.name);
          if (name.endsWith(".html") || name.endsWith(".xml")) files.set("/" + name, await readFuseFile(fs, "/" + name));
        }
      } else {
        assert.deepEqual(runPdftohtmlCliSync(args, files), { exitCode: 0, stdout: "", stderr: "" });
      }
      const xml = flags.includes("-xml"), complex = flags.includes("-c"), single = flags.includes("-s");
      const expectedFiles = xml ? ["/out.xml"] : complex ? ["/out.html", "/out_ind.html", "/out-1.html", "/out-outline.html"]
        : single ? ["/out-html.html", "/outs.html"] : flags.length ? ["/out.html"] : ["/out.html", "/out_ind.html", "/outs.html"];
      assert.deepEqual([...files.keys()].sort(), ["/input.pdf", ...expectedFiles].sort());
      const charset = encoding === "Latin1" ? "ISO-8859-1" : encoding === "UTF-16" ? "UTF-16BE" : "UTF-8";
      const decode = (bytes: Uint8Array) => new TextDecoder(encoding === "Latin1" ? "iso-8859-1" : encoding === "UTF-16" ? "utf-16be" : "utf-8", { fatal: true }).decode(bytes);
      const body = files.get(xml ? "/out.xml" : complex ? "/out-1.html" : single ? "/out-html.html" : !flags.length ? "/outs.html" : "/out.html")!;
      const cafe = encoding === "UTF-16" ? Buffer.from([0, 0x63, 0, 0x61, 0, 0x66, 0, 0xe9])
        : Buffer.from(encoding === "ASCII7" ? "cafe" : "café", encoding === "Latin1" ? "latin1" : "utf8");
      assert.ok(Buffer.from(body).includes(cafe), `Missing ${cafe.toString("hex")} in saved bytes`);
      const content = decode(body);
      assert.ok(content.includes(encoding === "ASCII7" ? "cafe resume" : "café résumé"), content);
      assert.equal(content.includes("€"), encoding === "UTF-8" || encoding === "UTF-16");
      assert.ok(content.includes("&amp; &lt; &gt;"), content);
      for (const path of expectedFiles) {
        const bytes = files.get(path)!, text = decode(bytes);
        if (encoding === "ASCII7") assert.ok(bytes.every(byte => byte < 128));
        assert.ok(xml ? text.includes(`encoding="${charset}"`) : text.toLowerCase().includes(`charset=${charset.toLowerCase()}`) || text.toLowerCase().includes(`charset="${charset.toLowerCase()}"`), `${path}: ${text}`);
      }
      if (xml) {
        // Compact geometry recorded from Poppler 24.02.0 for this PDF.
        assert.ok(content.includes('height="240" width="450"'), content);
        assert.ok(content.includes('<text top="75" left="30" width="189" height="19"'), content);
      } else {
        assert.ok(content.includes(`<title>${encoding === "ASCII7" ? "Resume" : "Résumé"} &amp; &lt;Guide&gt; &quot;Q&quot;</title>`), content);
        assert.ok(content.includes(`<meta name="author" content="${encoding === "ASCII7" ? "Andre" : "André"} &amp; &quot;A&quot;"/>`), content);
        assert.ok(content.includes(`<meta name="subject" content="${encoding === "ASCII7" ? "cafe" : "café"}"/>`), content);
        if (complex) assert.ok(decode(files.get("/out-outline.html")!).includes(`${encoding === "ASCII7" ? "Resume" : "Résumé"} &amp; &lt;Guide&gt;`));
      }
    });
  }
}

test("async HTML wrapper saves Latin1 bytes and preserves its Unicode stdout contract", async () => {
  const files = new Map([["input.pdf", input]]);
  assert.deepEqual(await runPdftohtmlCli(["-i", "-noframes", "-enc", "Latin1", "input.pdf", "out.html"], files), { exitCode: 0, stdout: "", stderr: "" });
  const result = await runPdftohtmlCli(["-i", "-stdout", "-enc", "Latin1", "input.pdf"], files);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("café résumé"));
  assert.deepEqual(files.get("out.html"), new Uint8Array(Buffer.from(result.stdout, "latin1")));
});
