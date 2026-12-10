import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createXlsxWriter } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// Apache POI (Apache-2.0), BrNotClosed.xlsx at
// 52401ba0d834014c098a60873f24022ee401df3f. closed-br closes two VML br tags;
// printable also sets PrintObject=True; no-vml removes the legacy button.
for (const variant of ["closed-br", "printable", "no-vml", "notes"]) {
  for (const route of ["command", "file", "bytes"]) for (const format of ["xlsx", "pdf", "html"]) {
    it(`protects VML-only buttons (${variant}, ${route}, ${format})`, async () => {
      const input = variant === "notes" ? await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Notes", cells: [],
        unsupportedRecords: [{ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: {
          name: "Objects", attributes: {}, children: [{ name: "CellComment", attributes: { ObjectBound: "A1", Author: "Ada", Text: "Keep this note" }, children: [] }]
        } }]
      }] }, [], { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
        environment: { env: {}, locale: "C", timezone: "UTC" } }) : new Uint8Array(readFileSync(new URL(`./fixtures/vml-button-${variant}.xlsx`, import.meta.url)));
      const previous = new TextEncoder().encode("keep existing output"), path = `/out/input.${format}`;
      const files = new Map([["/input.xlsx", input], [path, previous]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      await mkdirFusePath(fs, "/out");
      await writeFuseFile(fs, path, previous);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
      let stderr = "";
      const streams = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file"
        ? await runSofficeFileCli(args, { filesystem:fs, ...streams })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams });
      const diagnostic = "stderr" in result ? result.stderr : stderr;
      assert.equal(result.exitCode, ["no-vml", "notes"].includes(variant) || format === "xlsx" || variant === "closed-br" && format === "pdf" ? 0 : 1, diagnostic);
      const output = route === "bytes" ? files.get(path) : await readFuseFile(fs, path);
      if (["no-vml", "notes"].includes(variant) || format === "xlsx" || variant === "closed-br" && format === "pdf") {
        assert.notDeepEqual(output, previous);
        if (format === "xlsx" && (variant === "closed-br" || variant === "printable")) {
          const parts = readZipArchiveEntries(output!);
          const vml = [...parts].find(([name]) => name.endsWith(".vml"));
          assert.ok(vml, "XLSX must retain the legacy drawing");
          const text = new TextDecoder().decode(vml[1]);
          assert.ok(text.includes('ObjectType="Button"'), text);
          assert.ok(text.includes("Multi") && text.includes("Line") && text.includes("Text"), text);
          assert.ok(text.includes("Anchor"), text);
          assert.ok(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml")).includes("legacyDrawing"));
        }
      }
      else {
        assert.ok(diagnostic.includes("Unsupported XLSX legacy form control"), diagnostic);
        assert.deepEqual(output, previous);
      }
      assert.deepEqual(route === "bytes" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
    });
  }
}
