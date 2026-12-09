import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { statFusePath } from "@poe-code/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import { createDocxInspectionCommandEngine, packDocumentArchive } from "../../src/sdk.js";
import { textContext } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const type of ["application/xml;", "application/xml; charset=", 'application/xml; charset="open', "application /xml", "text/xml; a=x\r\nInjected:yes", ...["core-properties+xml", "digital-signature-certificate", "digital-signature-origin", "digital-signature-xmlsignature+xml", "relationships+xml"].map(suffix => "application/vnd.openxmlformats-package." + suffix + "; audit=native")])
for (const route of ["sdk", "shell"] as const)
it(`${route} rejects invalid MIME metadata ${JSON.stringify(type)} before payload reads; ${kind} strict=${strict}`, async () => {
  const payload = Uint8Array.of(1), digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", payload))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const inventory = {version: 1, kind, dialect: strict ? "strict" : "transitional", entries: [{part: "/audit/payload.bin", path: "payload.bin", contentType: type, bytes: 1, sha256: digest}]};
  const memory = Volume.fromJSON({"/tree/payload.bin": Buffer.from(payload), "/out": ""}), reads: string[] = [];
  const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await mkdirFusePath(fs, "/tree"); await writeFuseFile(fs, "/tree/payload.bin", payload);
  await writeFuseFile(fs, "/tree/manifest.json", new TextEncoder().encode(JSON.stringify(inventory)));
  const core = fs, open = core.open.bind(core), manifest = await statFusePath(core, "/tree/manifest.json");
  core.open = async (...args) => { if ((await core.getattr(args[0])).ino !== manifest.ino) reads.push("payload"); return open(...args); };
  if (route === "sdk") {

    await expect(packDocumentArchive(inventory, {output: "-"}, {...textContext, inventoryDirectory: "/tree", filesystem: core, stdout: {async write(bytes) {memory.appendFileSync("/out", bytes);}}})).rejects.toMatchObject({code: "invalid-package"});
  } else {

    const output = await new Shell({fs}).use(docxCommands({engine: createDocxInspectionCommandEngine({limits: textContext.limits})})).exec("docx pack /tree/manifest.json --output - > /out"); expect(output.exitCode).not.toBe(0); expect(output.stderr).toContain("invalid-package"); expect(await readFuseFile(fs, "/tree/payload.bin")).toEqual(payload); memory.writeFileSync("/out", await readFuseFile(fs, "/out"));
  }
  expect(reads).toEqual([]); expect(memory.readFileSync("/tree/payload.bin")).toEqual(Buffer.from(payload)); expect(memory.readFileSync("/out").length).toBe(0);
});
