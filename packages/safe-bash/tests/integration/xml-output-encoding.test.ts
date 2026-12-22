import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";

// Recorded with xmllint/libxml2 2.9.14. Legacy encoders substitute even in
// markup where XML does not interpret character references; preserve CLI parity.
for (const [input, ascii, latin1] of [
  ["<é/>", "<&#233;/>", "<é/>"],
  ["<漢/>", "<&#28450;/>", "<&#28450;/>"],
  ['<r é="é😀">é😀</r>', '<r &#233;="&#233;&#128512;">&#233;&#128512;</r>', '<r é="é&#128512;">é&#128512;</r>'],
  ['<r><!--é😀--><?p é😀?><![CDATA[é😀]]></r>', '<r><!--&#233;&#128512;--><?p &#233;&#128512;?><![CDATA[&#233;&#128512;]]></r>', '<r><!--é&#128512;--><?p é&#128512;?><![CDATA[é&#128512;]]></r>'],
] as const) for (const [encoding, body] of [["US-ASCII", ascii], ["ISO-8859-1", latin1], ["UTF-8", input]] as const) {
  test(`recorded output encoding ${encoding}: ${input}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(xmllintCommands());
    try {
      const result = await shell.exec(`xmllint --encode ${encoding} -o /out.xml`, { stdin: Buffer.from(input) });
      const expected = `<?xml version="1.0" encoding="${encoding}"?>\n${body}\n`;
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["out.xml"]);
      assert.deepEqual(await readFuseFile(fs, "/out.xml"), encoding === "UTF-8"
        ? new TextEncoder().encode(expected)
        : Uint8Array.from(expected, character => character.charCodeAt(0)));
    } finally { await shell.dispose(); }
  });
}


test("xmllint serialization controls pass through the shell plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xmllintCommands());
  try {
    const result = await shell.exec("XMLLINT_INDENT='....' xmllint --pretty 1 --nsclean", {
      stdin: Buffer.from('<r xmlns:p="urn:p"><a xmlns:p="urn:p"/></r>')
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '<?xml version="1.0"?>\n<r xmlns:p="urn:p">\n....<a/>\n</r>\n');
    assert.equal(result.stderr, "");
    const encoded = await shell.exec("xmllint --encode WINDOWS-1252 -o /encoded.xml", { stdin: Buffer.from('<r>€</r>') });
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.deepEqual(await readFuseFile(fs, "/encoded.xml"), Uint8Array.from([
      ...Buffer.from('<?xml version="1.0" encoding="WINDOWS-1252"?>\n<r>'), 128, ...Buffer.from('</r>\n')
    ]));
  } finally { await shell.dispose(); }
});

test("xmllint reuses legacy encoders and preserves supplementary JIS output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xmllintCommands());
  try {
    for (const [encoding, input, bytes] of [
      ["EUC-JP", "日丂😀", [0xc6, 0xfc, 0x8f, 0xb0, 0xa1]],
      ["SHIFT_JIS", "日😀", [0x93, 0xfa]],
      ["WINDOWS-1252", "€😀", [0x80]],
    ] as const) {
      for (let use = 0; use < 2; use++) {
        const result = await shell.exec(`xmllint --encode ${encoding} -o /out.xml`, { stdin: Buffer.from(`<r>${input}</r>`) });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.deepEqual(await readFuseFile(fs, "/out.xml"), Uint8Array.from([
          ...Buffer.from(`<?xml version="1.0" encoding="${encoding}"?>\n<r>`),
          ...bytes, ...Buffer.from('&#128512;</r>\n'),
        ]));
      }
    }
  } finally { await shell.dispose(); }
});
