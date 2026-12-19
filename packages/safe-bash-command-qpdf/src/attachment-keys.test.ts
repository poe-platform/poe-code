import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Recorded qpdf 12.4.2 output for the five valid PDF 2.0 fixtures.
const metadata = JSON.parse(readFileSync(new URL("./fixtures/attachment-keys/attachments.json", import.meta.url), "utf8"));
const listing = "active/pricing.csv -> 9,0\narchive/pricing.csv -> 13,0\n";
const payloads = {
  "active/pricing.csv": "sku,quantity,unit_price,currency\r\n00017,2,39.95,USD\r\n00018,1,12.50,USD\r\n",
  "archive/pricing.csv": "sku,quantity,unit_price,currency\r\n00017,2,37.50,USD\r\n00018,1,11.25,USD\r\n"
};

for (const route of ["sync", "async", "command"]) {
  for (const variant of ["names-only", "catalog-af", "file-annotation", "page-af", "all-references"]) {
    it(`uses only EmbeddedFiles keys for ${variant} via ${route}`, async (t) => {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/attachment-keys/${variant}.pdf`, import.meta.url)));
      const original = input.slice(), files = new Map([["/in.pdf", input]]);
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in.pdf", input);
      async function run(options: string[]) {
        const args = ["/in.pdf", ...options];
        if (route !== "command") {
          const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
        }
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      }
      await t.test("listing", async () => {
        assert.deepEqual(await run(["--list-attachments"]), { exitCode: 0, stdout: listing, stderr: "" });
      });
      await t.test("JSON keys and metadata", async () => {
        const result = await run(["--json", "--json-key=attachments"]);
        assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), metadata);
      });
      await t.test("rejects the display filename", async () => {
        assert.deepEqual(await run(["--show-attachment=pricing.csv"]), {
          exitCode: 2, stdout: "", stderr: "qpdf: attachment pricing.csv not found\n"
        });
      });
      for (const [key, payload] of Object.entries(payloads)) await t.test(`extracts ${key}`, async () => {
        assert.deepEqual(await run([`--show-attachment=${key}`]), { exitCode: 0, stdout: payload, stderr: "" });
      });
      assert.deepEqual(input, original);
      assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/in.pdf")), original);
    });
  }
}
