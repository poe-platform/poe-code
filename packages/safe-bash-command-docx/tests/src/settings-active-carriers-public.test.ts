import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import * as api from "../../src/sdk.js";
import { textContext, textFixture, w } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { readPackage } from "../../../safe-bash-docx-engine/tests/assertions.js";

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const carrier of ["direct", "choice", "fallback", "process", "ignored", "inactive"] as const)
for (const value of ["1", "0", "invalid"] as const) for (const route of ["sdk", "cli"] as const)
  it(`${route} reads active settings booleans ${value} in ${carrier}; ${kind}; strict=${strict}`, async () => {
    const declaration = `<w:updateFields w:val="${value}"/><w:embedTrueTypeFonts w:val="${value}"/><w:embedSystemFonts w:val="${value}"/><w:saveSubsetFonts w:val="${value}"/><w:compat><w:compatSetting w:name="layoutMode" w:uri="urn:original:layout" w:val="15"/></w:compat>`;
    const body = carrier === "direct" ? declaration : carrier === "process" || carrier === "ignored" ? `<u:${carrier === "process" ? "bridge" : "ignored"}>${declaration}</u:${carrier === "process" ? "bridge" : "ignored"}>` : `<mc:AlternateContent><mc:Choice Requires="${carrier === "fallback" ? "u" : "w"}">${carrier === "choice" ? declaration : ""}</mc:Choice><mc:Fallback>${carrier === "choice" ? "" : declaration}</mc:Fallback></mc:AlternateContent>`;
    const input = await textFixture('<w:p><w:r><w:t>Retained body</w:t></w:r></w:p>', { settings: { kind: "settings", xml: `<w:settings xmlns:w="${w}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:u="urn:original:settings-carrier" mc:Ignorable="u" mc:ProcessContent="u:bridge">${body}<!--retain--><?audit exact?></w:settings>` } }, strict, { kind });
    const memory = Volume.fromJSON({ "/input": Buffer.from(input), "/output": "" });
    let data: api.SettingsListData;
    let resource: api.SettingsResourceListData | undefined;
    if (route === "sdk") {
      data = await api.inspectDocumentSettings(input, {}, textContext);
      await api.replaceDocumentText(input, { find: "Retained body", with: "Changed body", first: true, output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } });
    } else {
      const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input);
      const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
      try {
        const read = await shell.exec("docx settings list /input --json");
        expect(read.exitCode, read.stdout + read.stderr).toBe(0); resource = JSON.parse(read.stdout).data; data = await api.inspectDocumentSettings(input, {}, textContext);
        const result = await shell.exec("docx text replace /input --find 'Retained body' --with 'Changed body' --first --output /output --json");
        expect(result.exitCode, result.stdout + result.stderr).toBe(0);
        memory.writeFileSync("/output", await readFuseFile(fs, "/output"));
        expect(await readFuseFile(fs, "/input")).toEqual(input);
      } finally { await shell.dispose(); }
    }
    const hidden = carrier === "ignored" || carrier === "inactive";
    const expected = hidden || value === "invalid" ? null : value === "1";
    if (resource) {
      expect(Object.hasOwn(resource.items[0]!, "details")).toBe(false);
      for (const name of ["updateFields", "embedTrueTypeFonts", "embedSystemFonts", "saveSubsetFonts"]) expect(resource.items[0]!.properties).toContainEqual({ name, type: "boolean", value: expected, writable: false, cached: false });
    }
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.details).toMatchObject({ updateFields: expected, fontEmbedding: { embedTrueTypeFonts: expected, embedSystemFonts: expected, saveSubsetFonts: expected } });
    const xml = new api.DocumentXmlEditor(readPackage(input).get("word/settings.xml")!);
    const entries = data.items[0]!.details.entries.filter(entry => ["updateFields", "embedTrueTypeFonts", "embedSystemFonts", "saveSubsetFonts", "compat", "compatSetting"].includes(entry.localName));
    expect(entries).toHaveLength(6);
    for (const entry of entries) {
      expect(entry.status).toBe(hidden ? "opaque" : "stored");
      let node = xml.root; for (const index of entry.path) node = node.children[index]!;
      expect(node.localName).toBe(entry.localName); expect(node.namespace).toBe(entry.namespace);
      if (resource) {
        const prefix = `settings[${entry.path.join(".")}]`;
        for (const field of ["namespace", "localName", "status"] as const) expect(resource.items[0]!.properties).toContainEqual({ name: prefix + "." + field, type: "string", value: entry[field], writable: false, cached: false });
        for (const [index, attribute] of entry.attributes.entries()) for (const [field, value] of Object.entries(attribute)) expect(resource.items[0]!.properties).toContainEqual({ name: `${prefix}.attributes[${index}].${field}`, type: "string", value, writable: false, cached: false });
      }
    }
    const before = readPackage(input), after = readPackage(new Uint8Array(memory.readFileSync("/output") as Buffer));
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, bytes] of before) if (name !== "word/document.xml") expect(after.get(name), name).toEqual(bytes);
    expect(memory.readFileSync("/input")).toEqual(Buffer.from(input));
  });

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const duplicate of [false, true]) for (const route of ["sdk", "cli"] as const)
  it(`${route} distinguishes active duplicates from inactive settings lookalikes; duplicate=${duplicate}; ${kind}; strict=${strict}`, async () => {
    const input = await textFixture("<w:p/>", { settings: { kind: "settings", xml: `<w:settings xmlns:w="${w}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:updateFields w:val="1"/><mc:AlternateContent><mc:Choice Requires="w">${duplicate ? '<w:updateFields w:val="0"/>' : ""}</mc:Choice><mc:Fallback><w:updateFields w:val="0"/></mc:Fallback></mc:AlternateContent></w:settings>` } }, strict, { kind });
    const memory = Volume.fromJSON({ "/input": Buffer.from(input) });
    let data: api.SettingsListData;
    let resource: api.SettingsResourceListData | undefined;
    if (route === "sdk") data = await api.inspectDocumentSettings(input, {}, textContext);
    else {
      const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input);
      const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
      try {
        const result = await shell.exec("docx settings list /input --json");
        expect(result.exitCode, result.stdout + result.stderr).toBe(0);
        resource = JSON.parse(result.stdout).data; data = await api.inspectDocumentSettings(input, {}, textContext); expect(await readFuseFile(fs, "/input")).toEqual(input);
      } finally { await shell.dispose(); }
    }
    expect(data.items[0]!.details.updateFields).toBe(duplicate ? null : true);
    if (resource) { expect(Object.hasOwn(resource.items[0]!, "details")).toBe(false); expect(resource.items[0]!.properties).toContainEqual({ name: "updateFields", type: "boolean", value: duplicate ? null : true, writable: false, cached: false }); }
    expect(memory.readFileSync("/input")).toEqual(Buffer.from(input));
  });
