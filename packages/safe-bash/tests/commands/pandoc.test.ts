import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import type {FilterRequest} from "safe-bash-command-pandoc";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {agentCommands} from "../../src/plugins/index.js";
import {FsError, readBytes} from "../../src/contracts/index.js";
import {createPandocCommand, createPandocCommands, pandocCommands} from "../../src/commands/pandoc/index.js";

import {fixture} from "./pandoc-fixture.js";
test("pandoc forwards explicitly supplied filters through actual Shell execution", async () => {
  const {shell, volume} = await fixture();
  const requests: FilterRequest[] = [];
  shell.use(pandocCommands({replace: true, filters: {async apply(document, request, context) {
    requests.push(request);
    assert.equal(context.to, "html");
    return {...document, blocks: [{t: "Para", c: [{t: "Str", c: "FILTERED"}]}]};
  }}}));
  try {
    const result = await shell.exec("pandoc -fcommonmark -thtml -Ffirst.py --lua-filter=second.lua -C b.md -oout");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(requests, [{kind: "json", path: "first.py"}, {kind: "lua", path: "second.lua"}, {kind: "citeproc"}]);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "<p>FILTERED</p>\n");
  } finally {await shell.dispose();}
});

test("pandoc filter failure leaves the existing output unchanged", async () => {
  const {shell, volume} = await fixture();
  shell.use(pandocCommands({replace: true, filters: {async apply() {throw new Error("Filter failed");}}}));
  try {
    const result = await shell.exec("pandoc -fcommonmark -thtml -Fbroken.py b.md -oout");
    assert.equal(result.exitCode, 9, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose();}
});

test("pandoc accepts native aliases, attached values and bare metadata through Shell", async () => {
  const {shell, volume} = await fixture();
  try {
    for (const args of ["-r commonmark -w html", "--read=commonmark --write=html", "-fcommonmark -thtml", "-rcommonmark -whtml"]) {
      const result = await shell.exec(`pandoc ${args} b.md`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "<p>Beta</p>\n");
    }
    const result = await shell.exec("pandoc -fcommonmark -tjson -M draft --metadata=review -Mempty= b.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).meta, {draft: {t: "MetaBool", c: true}, review: {t: "MetaBool", c: true}, empty: {t: "MetaString", c: ""}});
    const output = await shell.exec("pandoc -fcommonmark -tplain b.md -oout");
    assert.equal(output.exitCode, 0, output.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Beta\n");
    assert.equal((await shell.exec("pandoc -v")).stdout, (await shell.exec("pandoc --version")).stdout);
    const alias = await shell.exec("pandoc -fcommonmark -tplain b.md -ob.md");
    assert.equal(alias.exitCode, 9, alias.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/b.md")).toString("utf8"), "Beta");
  } finally {await shell.dispose();}
});
test("pandoc opt-in registration preflights collisions and supports replacement", async () => {
  const shell = new Shell({fs: (createMemoryFuseFileSystem())});
  try {
    assert.equal(shell.commands.has("pandoc"), false);
    assert.equal(createPandocCommand().name, "pandoc");
    assert.deepEqual(createPandocCommands().map(command => command.name), ["pandoc"]);
    shell.use(pandocCommands());
    await shell.exec("pandoc --version");
    await assert.rejects(async () => pandocCommands().setup(shell), /already registered/);
    shell.use(pandocCommands({replace: true}));
    assert.equal((await shell.exec("pandoc --version")).exitCode, 0);
  } finally {await shell.dispose();}
});
test("pandoc uses literal quoted operands, ordered stdin, -- names, pipes and redirection", async () => {
  const {shell, volume} = await fixture();
  try {
    const result = await shell.exec("printf 'Middle' | pandoc -f commonmark -t plain 'a b.md' - b.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Alpha\n\nMiddle\n\nBeta\n");
    const redirected = await shell.exec("pandoc -f commonmark -t plain -- -name.md > rendered");
    assert.equal(redirected.exitCode, 0, redirected.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/rendered")).toString("utf8"), "Dash\n");
    await writeFuseFile(volume, "/work/--help", Buffer.from("Literal help filename"));
    const literal = await shell.exec("pandoc -f commonmark -t plain -- --help");
    assert.equal(literal.exitCode, 0, literal.stderr);
    assert.equal(literal.stdout, "Literal help filename\n");
  } finally {await shell.dispose();}
});
test("pandoc help/version/invalid arguments never acquire input or publish -o", async () => {
  const {shell, volume} = await fixture();
  try {
    for (const command of ["pandoc --help", "pandoc --version", "pandoc --list-output-formats", "pandoc --help -o out", "pandoc -f commonmark -t plain - - -o out", "pandoc --pdf-engine tex -o out"])
      await shell.exec(command, {stdin: {async *[Symbol.asyncIterator]() {assert.fail("input acquired"); yield new Uint8Array();}}});
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose();}
});
test("pandoc refuses lexical, hardlink and symlink output aliases", async () => {
  const {shell, volume} = await fixture();
  await linkFusePath(volume, "/work/b.md", "/work/hard");
  await symlinkFusePath(volume, "/work/b.md", "/work/link");
  try {
    for (const output of ["b.md", "../work/b.md", "hard", "link"]) {
      const result = await shell.exec(`pandoc -f commonmark -t plain b.md -o ${output}`);
      assert.notEqual(result.exitCode, 0);
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/b.md")).toString("utf8"), "Beta");
    }
  } finally {await shell.dispose();}
});
test("pandoc refuses redirected output aliases after shell redirection has occurred", async () => {
  const {shell, volume} = await fixture();
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain b.md > b.md");
    assert.equal(result.exitCode, 9, result.stderr);
    // Shell owns redirection and has already truncated the destination.
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/b.md")).toString("utf8"), "");
  } finally {await shell.dispose();}
});
test("pandoc binary EPUB/PDF stdout equals command -o bytes", async () => {
  const {shell, volume} = await fixture();
  try {
    for (const format of ["epub", "pdf"]) {
      const args = `pandoc -f commonmark -t ${format} -M title=Book -M lang=en -M identifier=id b.md`;
      const result = await shell.exec(`${args} -o -`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(result.stdoutBytes).subarray(0, format === "pdf" ? 5 : 2).toString(), format === "pdf" ? "%PDF-" : "PK");
      const file = await shell.exec(`${args} -o 'binary ${format}'`);
      assert.equal(file.exitCode, 0, file.stderr);
      assert.deepEqual(new Uint8Array(Buffer.from(await readFuseFile(volume, `/work/binary ${format}`)) as Buffer), result.stdoutBytes);
    }
  } finally {await shell.dispose();}
});
test("pandoc retains RTF bytes for its codepage decoder", async () => {
  const {shell} = await fixture();
  try {
    const result = await shell.exec("pandoc -f rtf -t plain", {stdin: Buffer.concat([Buffer.from("{\\rtf1\\ansi\\ansicpg1252 "), Buffer.from([0x80]), Buffer.from("}")])});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "€\n");
  } finally {await shell.dispose();}
});
test("pandoc media search and extraction use the same memfs VFS", async () => {
  const {shell, volume} = await fixture();
  await mkdirFusePath(volume, "/work/assets");
  await writeFuseFile(volume, "/work/assets/p.png", Buffer.from(new Uint8Array([137, 80, 78, 71])));
  await writeFuseFile(volume, "/work/image.md", Buffer.from("![picture](p.png)"));
  try {
    const result = await shell.exec("pandoc -f commonmark -t html --resource-path assets --extract-media media image.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /src="\/work\/media\/p.png"/);
    assert.deepEqual(new Uint8Array(Buffer.from(await readFuseFile(volume, "/work/media/p.png")) as Buffer), new Uint8Array([137, 80, 78, 71]));
  } finally {await shell.dispose();}
});
test("pandoc resource reads cannot bypass the shared input byte budget", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/image.md", Buffer.from("![picture](p.png)"));
  await writeFuseFile(volume, "/work/p.png", Buffer.from(new Uint8Array(100)));
  try {
    const result = await shell.exec("pandoc -f commonmark -t html --extract-media media image.md", {limits: {maxInputBytes: 64}}).catch(() => undefined);
    assert.ok(result === undefined || result.exitCode !== 0);
    assert.equal(await statFusePath(volume, "/work/media/p.png").then(() => true, error => { if(error.code === "ENOENT") return false; throw error; }), false);
  } finally {await shell.dispose();}
});
test("pandoc preserves broken-pipe status when its stdout consumer closes", async () => {
  const {shell} = await fixture();
  const consumer = new AbortController();
  const write = async () => {
    const reason = new FsError("EPIPE");
    consumer.abort(reason);
    throw reason;
  };
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain b.md", {
      stdout: {write, ownedOutput: {consumerClosed: consumer.signal, write}}
    });
    assert.equal(result.exitCode, 141, result.stderr);
  } finally {await shell.dispose();}
});
test("pandoc preserves consumer closure while the SDK acquires input", async () => {
  const {fs, shell: initial} = await fixture();
  const consumer = new AbortController();
  const shell = new Shell({cwd: "/work", fs: new Proxy(fs, {get(target, key) {
    if (key === "read") return async () => {
      consumer.abort(new FsError("EPIPE"));
      return new TextEncoder().encode("Beta");
    };
    return Reflect.get(target, key);
  }})}).use(pandocCommands());
  const write = async () => {assert.fail("closed consumer received output");};
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain b.md", {
      stdout: {write, ownedOutput: {consumerClosed: consumer.signal, write}}
    });
    assert.equal(result.exitCode, 141, result.stderr);
  } finally {await shell.dispose(); await initial.dispose();}
});

test("pandoc local defaults, templates, variables and includes use the configured filesystem", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/settings.yaml", Buffer.from("from: commonmark\nto: html\ntemplate: page.html\nvariables:\n  label: Audit\ninclude-before-body: [before.html]\ninclude-after-body: [after.html]\n"));
  await writeFuseFile(volume, "/work/page.html", Buffer.from("$label$\n$body$"));
  await writeFuseFile(volume, "/work/before.html", Buffer.from("<p>Before</p>\n"));
  await writeFuseFile(volume, "/work/after.html", Buffer.from("<p>After</p>\n"));
  try {
    const result = await shell.exec("pandoc -d settings.yaml b.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Audit\n<p>Before</p>\n<p>Beta</p>\n<p>After</p>\n");
    for (const path of ["settings.yaml", "page.html", "before.html", "after.html"]) {
      const original = Buffer.from(await readFuseFile(volume, `/work/${path}`)).toString("utf8");
      const alias = await shell.exec(`pandoc -d settings.yaml b.md -o ${path}`);
      assert.equal(alias.exitCode, 9, alias.stderr);
      assert.equal(Buffer.from(await readFuseFile(volume, `/work/${path}`)).toString("utf8"), original);
    }
    const output = await shell.exec("pandoc -d settings.yaml b.md -o result.html");
    assert.equal(output.exitCode, 0, output.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/result.html")).toString("utf8"), result.stdout);
  } finally {await shell.dispose();}
});
test("pandoc loads explicit YAML defaults through Shell and honors CLI overrides", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/defaults.yaml", Buffer.from("from: commonmark\nto: plain\ninput-files:\n  - b.md\noutput-file: out\n"));
  try {
    for (const defaults of ["--defaults defaults.yaml", "--defaults=defaults.yaml", "-d defaults.yaml", "-ddefaults.yaml"]) {
      const result = await shell.exec(`pandoc ${defaults} --to=html`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "<p>Beta</p>\n");
    }
  } finally {await shell.dispose();}
});
test("pandoc renders an explicit body-only HTML template without a document wrapper", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/body.html", Buffer.from("$body$\n"));
  try {
    const result = await shell.exec("pandoc -fcommonmark -thtml --template=body.html b.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trimEnd(), "<p>Beta</p>");
  } finally {await shell.dispose();}
});
test("pandoc supplies string and JSON variables to explicit templates", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/variables.html", Buffer.from("$label$|$short$|$audit$|$body$\n"));
  try {
    const result = await shell.exec("pandoc -fcommonmark -thtml --template variables.html --variable=label:Audit -Vshort=Pass --variable-json=audit:[1] b.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trimEnd(), "Audit|Pass|1|<p>Beta</p>");
  } finally {await shell.dispose();}
});
test("pandoc inserts VFS header and body includes in supplied order", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/head.html", Buffer.from('<meta name="audit" content="verified">'));
  await writeFuseFile(volume, "/work/before.html", Buffer.from("<aside>Before</aside>"));
  await writeFuseFile(volume, "/work/after.html", Buffer.from("<aside>After</aside>"));
  await writeFuseFile(volume, "/work/end.html", Buffer.from("<aside>End</aside>"));
  try {
    const result = await shell.exec("pandoc -fcommonmark -thtml -s -Hhead.html -B before.html -Aafter.html --include-after-body=end.html b.md");
    assert.equal(result.exitCode, 0, result.stderr);
    const header = result.stdout.indexOf('<meta name="audit" content="verified">');
    const before = result.stdout.indexOf("<aside>Before</aside>");
    const body = result.stdout.indexOf("<p>Beta</p>");
    const after = result.stdout.indexOf("<aside>After</aside>");
    const end = result.stdout.indexOf("<aside>End</aside>");
    assert.ok(header >= 0 && header < result.stdout.indexOf("</head>"), result.stdout);
    assert.ok(before >= 0 && before < body && body < after && after < end, result.stdout);
  } finally {await shell.dispose();}
});
test("pandoc file-scope controls cross-input references and sandbox accepts explicit VFS files", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/reference.md", Buffer.from("[Cross][target]"));
  await writeFuseFile(volume, "/work/definition.md", Buffer.from("[target]: https://example.test/"));
  await writeFuseFile(volume, "/work/body.html", Buffer.from("$body$\n"));
  try {
    const combined = await shell.exec("pandoc -fcommonmark -thtml reference.md definition.md");
    assert.equal(combined.exitCode, 0, combined.stderr);
    assert.equal(combined.stdout.trimEnd(), '<p><a href="https://example.test/">Cross</a></p>');
    const separate = await shell.exec("pandoc -fcommonmark -thtml --file-scope --sandbox --template body.html reference.md definition.md");
    assert.equal(separate.exitCode, 0, separate.stderr);
    assert.equal(separate.stdout.trimEnd(), "<p>[Cross][target]</p>");
  } finally {await shell.dispose();}
});
test("pandoc refuses output aliases of defaults and all defaults-referenced input files", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/body.html", Buffer.from("$body$\n"));
  await writeFuseFile(volume, "/work/head.html", Buffer.from("<meta name=\"audit\" content=\"verified\">"));
  await writeFuseFile(volume, "/work/before.html", Buffer.from("<aside>Before</aside>"));
  await writeFuseFile(volume, "/work/after.html", Buffer.from("<aside>After</aside>"));
  try {
    for (const source of ["defaults.json", "b.md", "body.html", "head.html", "before.html", "after.html"]) {
      for (const hardlink of [false, true]) {
        const output = hardlink ? "alias" : source;
        const defaults = {from: "commonmark", to: "html", "input-files": ["b.md"], template: "body.html", "include-in-header": ["head.html"], "include-before-body": ["before.html"], "include-after-body": ["after.html"], "output-file": output};
        await writeFuseFile(volume, "/work/defaults.json", Buffer.from(JSON.stringify(defaults)));
        if (hardlink) await linkFusePath(volume, `/work/${source}`, "/work/alias");
        const original = Buffer.from(await readFuseFile(volume, `/work/${source}`)).toString("utf8");
        const result = await shell.exec("pandoc -d defaults.json");
        assert.equal(result.exitCode, 9, `${source}: ${result.stderr}`);
        assert.equal(result.stdout, "");
        assert.equal(Buffer.from(await readFuseFile(volume, `/work/${source}`)).toString("utf8"), original);
        if (hardlink) await removeFusePath(volume, "/work/alias");
      }
    }
  } finally {await shell.dispose();}
});
test("pandoc missing option files preserve an existing output destination", async () => {
  const {shell, volume} = await fixture();
  try {
    for (const option of ["--defaults", "--template", "--include-in-header", "--include-before-body", "--include-after-body"]) {
      const result = await shell.exec(`pandoc -fcommonmark -thtml ${option} missing.html b.md -o out`);
      assert.equal(result.exitCode, 9, `${option}: ${result.stderr}`);
      assert.equal(result.stdout, "");
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    }
  } finally {await shell.dispose();}
});
test("pandoc defaults and includes obey the shared input budget before output publication", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/defaults.yaml", Buffer.from("from: commonmark\nto: html\ninput-files: [b.md]\noutput-file: out\n"));
  await writeFuseFile(volume, "/work/before.html", Buffer.from("<aside>" + "A".repeat(100) + "</aside>"));
  try {
    for (const command of ["pandoc -d defaults.yaml", "pandoc -fcommonmark -thtml -B before.html b.md -o out"]) {
      const accepted = await shell.exec(command);
      assert.equal(accepted.exitCode, 0, accepted.stderr);
      assert.notEqual(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
      await writeFuseFile(volume, "/work/out", Buffer.from("Keep"));
      const result = await shell.exec(command, {limits: {maxInputBytes: 32}}).catch(() => undefined);
      assert.ok(result === undefined || result.exitCode !== 0);
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    }
  } finally {await shell.dispose();}
});
test("pandoc rejects unsupported template loop separators before publishing output", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/loop.html", Buffer.from("$for(audit)$$audit$$sep$,$endfor$\n"));
  try {
    const result = await shell.exec("pandoc -fcommonmark -thtml --template loop.html --variable-json=audit:[1] b.md -o out");
    assert.equal(result.exitCode, 5, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose();}
});
test("pandoc merges reader and writer aliases across defaults layers", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/first.yaml", Buffer.from("from: commonmark\nto: html\ninput-files: [b.md]\n"));
  await writeFuseFile(volume, "/work/second.yaml", Buffer.from("reader: commonmark\nwriter: plain\n"));
  try {
    const result = await shell.exec("pandoc -dfirst.yaml -dsecond.yaml");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Beta\n");
  } finally {await shell.dispose();}
});
test("pandoc defaults can explicitly consume stdin", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/stdin.yaml", Buffer.from('from: commonmark\nto: html\ninput-files: ["-"]\n'));
  try {
    const result = await shell.exec("printf 'From defaults stdin' | pandoc -dstdin.yaml");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<p>From defaults stdin</p>\n");
  } finally {await shell.dispose();}
});
test("pandoc resolves table-of-contents aliases before defaults and CLI overrides", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/b.md", Buffer.from("# Heading"));
  await writeFuseFile(volume, "/work/toc.yaml", Buffer.from("from: commonmark\nto: html\nstandalone: true\ntable-of-contents: true\ninput-files: [b.md]\n"));
  await writeFuseFile(volume, "/work/no-toc.yaml", Buffer.from("toc: false\n"));
  try {
    for (const overrides of ["--toc=false", "-d no-toc.yaml"]) {
      const result = await shell.exec(`pandoc -d toc.yaml ${overrides}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes("Heading"), result.stdout);
      assert.ok(!result.stdout.includes("<nav"), result.stdout);
    }
  } finally {await shell.dispose();}
});

for (const profile of ["aggregate", "explicit"] as const) {
test(`pandoc ${profile} plugin profile executes local Lua filters, citeproc flags, and registered interpreter JSON filters`, async () => {
  // Lua backing storage needs handles and conditional removal on the same FS.
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({fs: fs, cwd: "/work"}).use(agentCommands());
  if (profile === "explicit") shell.use(pandocCommands({replace: true}));
  const encoder = new TextEncoder();
  await writeFuseFile(fs, "/work/sample.md", encoder.encode("Hello\n"));
  await writeFuseFile(fs, "/work/uppercase.lua", encoder.encode("function Str(el) el.text = string.upper(el.text); return el end\n"));
  await writeFuseFile(fs, "/work/identity.py", encoder.encode("#!/usr/bin/python3\nimport json, sys\njson.dump(json.load(sys.stdin),sys.stdout)\n"));
  try {
    for (const cmd of [
      "pandoc -f commonmark -t html --lua-filter=uppercase.lua sample.md",
      "pandoc -f commonmark -t html -L uppercase.lua sample.md"
    ]) {
      const result = await shell.exec(cmd);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "<p>HELLO</p>\n");
    }
    for (const cmd of [
      "pandoc -f commonmark -t html --citeproc sample.md",
      "pandoc -f commonmark -t html -C sample.md"
    ]) {
      const result = await shell.exec(cmd);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "<p>Hello</p>\n");
    }
    const denied = await shell.exec("pandoc -f commonmark -t html -F ./identity.py sample.md");
    assert.notEqual(denied.exitCode, 0);
    assert.ok(denied.stderr.includes("E_CAPABILITY"), denied.stderr);
    shell.commands.register({
      name: "python3",
      async execute(ctx) {
        assert.deepEqual(ctx.args, ["--", "/work/./identity.py", "html"]);
        for await (const chunk of readBytes(ctx.stdin, ctx.signal)) await ctx.stdout.write(chunk);
        return {exitCode: 0};
      }
    });
    for (const cmd of [
      "pandoc -f commonmark -t html --filter=./identity.py sample.md",
      "pandoc -f commonmark -t html -F ./identity.py sample.md"
    ]) {
      const result = await shell.exec(cmd);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "<p>Hello</p>\n");
    }
    const substitution = await shell.exec('rendered=$(pandoc -f commonmark -t html -F ./identity.py sample.md); printf "%s" "$rendered"');
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stdout, "<p>Hello</p>");
    shell.commands.unregister("python3");
    const revoked = await shell.exec("pandoc -f commonmark -t html -F ./identity.py sample.md");
    assert.notEqual(revoked.exitCode, 0);
    assert.ok(revoked.stderr.includes("E_CAPABILITY"), revoked.stderr);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["identity.py", "sample.md", "uppercase.lua"]);
    assert.deepEqual(await readFuseFile(fs, "/work/sample.md"), encoder.encode("Hello\n"));
  } finally {
    await shell.dispose();
  }
});
}

test("pandoc bounds native reads with finite requested sizes", async () => {
  for (const inputBytes of [Infinity, 100]) {
    const volume = createMemoryFuseFileSystem();
    await writeFuseFile(volume, "/input.md", new TextEncoder().encode("Hello"));
    const fs = { ...volume }, read = fs.read;
    const sizes: number[] = [];
    fs.read = async (...args) => {
      sizes.push(args[3]);
      assert.ok(Number.isSafeInteger(args[3]));
      return read(...args);
    };
    const shell = new Shell({ fs }).use(pandocCommands({ limits: { inputBytes } }));
    try {
      const result = await shell.exec("pandoc -f commonmark -t plain /input.md");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "Hello\n");
      assert.ok(sizes.length > 0);
      assert.ok(sizes.every(size => size <= 65536));
      if (Number.isFinite(inputBytes)) {
        await writeFuseFile(volume, "/input.md", new Uint8Array(inputBytes + 1).fill(65));
        const oversized = await shell.exec("pandoc -f commonmark -t plain /input.md");
        assert.notEqual(oversized.exitCode, 0);
        assert.equal(oversized.stdout, "");
      }
    } finally { await shell.dispose(); }
  }
});

test("pandoc embeds local VFS pictures in RTF without media extraction", async () => {
  const {shell, volume} = await fixture();
  // Original 8x1 grayscale JPEG with one DC coefficient and a complete EOI.
  const bytes = Buffer.from("ffd8ffdb004300" + "10".repeat(64) + "ffc0000b080001000801011100ffc40026000100000000000000000000000000000001100100000000000000000000000000000000ffda0008010100003f005fffd9", "hex");
  await mkdirFusePath(volume, "/work/assets");
  await writeFuseFile(volume, "/work/assets/p x.jpg", Buffer.from(bytes));
  await writeFuseFile(volume, "/work/image.md", Buffer.from("![picture](p%20x.jpg)"));
  try {
    const result = await shell.exec("pandoc -f commonmark -t rtf --resource-path assets image.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("\\jpegblip\\picw8\\pich1"));
    assert.ok(result.stdout.includes(bytes.toString("hex")));
    assert.deepEqual((await readFuseDirectory(volume, "/work/assets")).map(entry => Buffer.from(entry.name).toString("utf8")), ["p x.jpg"]);
    await writeFuseFile(volume, "/work/assets/p x.jpg", Buffer.from(bytes.subarray(0, -2)));
    const invalid = await shell.exec("pandoc -f commonmark -t rtf --resource-path assets image.md -o out");
    assert.notEqual(invalid.exitCode, 0);
    assert.equal(invalid.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose();}
});
