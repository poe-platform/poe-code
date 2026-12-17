import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";

test("published xmllint validates schemas and expands XIncludes through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries({
    "/rules.xsd": '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="root" type="xs:integer"/></xs:schema>',
    "/child.xml": "<root>42</root>"
  })) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const shell = new Shell({ fs }).use(xmllintCommands());
  try {
    const result = await shell.exec("xmllint --xinclude --schema /rules.xsd --xpath 'string(/root)' -", {
      stdin: Buffer.from('<xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="child.xml"/>')
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "42\n");
    assert.ok(result.stderr.includes("validates"));
    const invalid = await shell.exec("xmllint --noout --schema /rules.xsd -", { stdin: Buffer.from("<root>invalid</root>") });
    assert.equal(invalid.exitCode, 3, invalid.stderr);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("fails to validate"));
    const plain = await shell.exec("xmllint --noout -", { stdin: Buffer.from("<root/>") });
    assert.equal(plain.exitCode, 0, plain.stderr);
    assert.equal(plain.stdout, "");
  } finally { await shell.dispose(); }
});
