import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
const root = new URL("../", import.meta.url);
const names = "zgrep zegrep zfgrep zdiff zcmp zless zmore col colrm sort cp bc fd sponge less more xxd od pandoc ssconvert op htmlq csvkit dd shuf yes xmllint apply-patch cmp column csplit du expr factor file getopt hexdump html-to-markdown iconv install pr split timeout tree truncate tsort which xan nl rev tac readlink realpath strings paste join comm expand unexpand date env printenv sleep touch egrep fgrep rgrep rg zip base64 md5sum sha1sum sha256sum".split(" ");
const manifest = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
test("admitted command profiles name exact published versions", () => {
  const shell = manifest("package.json");
  for (const [name, profile] of Object.entries(shell.poeCode.integration.privateWorkspaces)) {
    const directory = name.startsWith("@poe-code/") ? name.slice(10) : name;
    assert.equal(shell.devDependencies[name], "npm:@poe-platform/" + directory + "@" + profile.version, name);
  }
});

for (const name of [...names, "ls", "docx", "pptx", "pdfunite", "pdfseparate", "stdbuf"]) test(name + " uses one published portable command package", () => {
  const packageName = "safe-bash-command-" + name;
  const shell = manifest("package.json");
  assert.equal(shell.devDependencies[packageName], "npm:@poe-platform/" + packageName + "@" + shell.poeCode.integration.privateWorkspaces[packageName].version);
  assert.equal(shell.poeCode.integration.privateWorkspaces[packageName].portable, true);
  const adapter = name === "xmllint" ? "xml" : name;
  assert.ok(readFileSync(new URL("src/commands/" + adapter + "/index.ts", root), "utf8").includes('export * from "' + packageName + '";'));
});

for (const name of ["sort", "more", "xml", "pandoc", "ssconvert", "op", "htmlq", "csvkit", "docx", "pptx", "xan", "pdfunite", "pdfseparate"]) test(name + " core adapter contains only public re-exports", async () => {
  const { default: ts } = await import("typescript");
  const text = readFileSync(new URL("src/commands/" + name + "/index.ts", root), "utf8");
  const source = ts.createSourceFile("xml.ts", text, ts.ScriptTarget.Latest, true);
  assert.ok(source.statements.every(statement => ts.isExportDeclaration(statement)));
});

test("extracted command evaluators stay in their private owners", async () => {
  const { default: ts } = await import("typescript");
  const text = readFileSync(new URL("src/shell/runtime.ts", root), "utf8");
  const source = ts.createSourceFile("runtime.ts", text, ts.ScriptTarget.Latest, true);
  for (const name of ["evalSyncDd", "evalSyncXan"]) {
    assert.ok(!source.statements.some(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name), `${name} must be imported from its command owner`);
  }
});

for (const name of ["dd", "shuf", "yes", "yq", "xml", "csvkit", "pandoc", "htmlq"]) test(name + " has no leftover implementation modules", () => {
  assert.deepEqual(readdirSync(new URL("src/commands/" + name, root)).filter(file => file.endsWith(".ts")), ["index.ts"]);
});

test("ssconvert public subpaths remain thin package adapters", async () => {
  const { default: ts } = await import("typescript");
  for (const file of readdirSync(new URL("src/commands/ssconvert/", root), { recursive: true }).filter(file => file.endsWith(".ts"))) {
    const source = ts.createSourceFile(file, readFileSync(new URL("src/commands/ssconvert/" + file, root), "utf8"), ts.ScriptTarget.Latest, true);
    assert.ok(source.statements.every(statement => ts.isExportDeclaration(statement)), file);
  }
});

for (const name of ["csvkit", "pandoc"]) test(name + " is registered for portable integration", () => {
  const packageName = "safe-bash-command-" + name;
  const shell = manifest("package.json");
  assert.equal(shell.devDependencies[packageName], "npm:@poe-platform/" + packageName + "@" + shell.poeCode.integration.privateWorkspaces[packageName].version);
  assert.equal(shell.poeCode.integration.privateWorkspaces[packageName].portable, true);
});


test("SQLite is not part of the main command API or bundle", () => {
  const shell = manifest("package.json");
  assert.equal(shell.exports["./commands/sqlite3"], undefined);
  assert.equal(shell.devDependencies["safe-bash-command-sqlite3"], undefined);
  assert.equal(shell.poeCode.integration.privateWorkspaces["safe-bash-command-sqlite3"], undefined);
  const core = readFileSync(new URL("src/core.ts", root), "utf8");
  assert.ok(!core.includes("./commands/sqlite3/"));
});
