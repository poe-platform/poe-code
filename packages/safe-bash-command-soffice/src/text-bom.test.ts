import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const encoding of ["utf8", "utf8-bom", "utf16le", "utf16be"] as const) {
  // The high surrogate ends at byte 4096, before the next retained input chunk.
  for (const source of ["Name,Count\nCafé,12\n", "a".repeat(2046) + "😀 & <café>\r\nSecond\n"]) {
    for (const route of ["command", "async", "sync"] as const) {
      it(`imports ${encoding} plain text into valid DOCX through ${route} (${source.length} characters)`, async () => {
        const encoded = encoding.startsWith("utf16") ? Buffer.from("\ufeff" + source, "utf16le")
          : Buffer.from((encoding === "utf8-bom" ? "\ufeff" : "") + source);
        if (encoding === "utf16be") encoded.swap16();
        const input = new Uint8Array(encoded);
        const original = input.slice(), files = new Map([["/input.txt", input]]);
        const fs = createMemoryFuseFileSystem();
        const args = ["--headless", "--convert-to", "docx", "/input.txt"];
        let diagnostic = "";
        try {
          await writeFuseFile(fs, "/input.txt", input);
          const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
            : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
              ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
              stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
          assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
          assert.deepEqual(files.get("/input.txt"), original);
          assert.deepEqual(await readFuseFile(fs, "/input.txt"), original);
          const output = route === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!;
          const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"));
          assert.ok(!xml.includes("\0"), "DOCX XML must not contain UTF-16 NUL bytes");
          const body = parseXml(xml).children.find(node => node.localName === "body")!;
          const paragraphs = body.children.filter(node => node.localName === "p").map(paragraph => {
            const pending = [...paragraph.children];
            let text = "";
            while (pending.length) {
              const node = pending.shift()!;
              if (node.localName === "t") text += node.text;
              else pending.unshift(...node.children);
            }
            return text;
          });
          assert.deepEqual(paragraphs, source.trimEnd().split(/\r?\n/));
        } finally { await fs.destroy(); }
      });
    }
  }
}
