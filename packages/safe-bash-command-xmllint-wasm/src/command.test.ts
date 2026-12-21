import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createXmllintCommand, preloadXmllintWasm, type XmllintCommandsOptions } from './index.js';

before(() => preloadXmllintWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], stdin = '', options: XmllintCommandsOptions = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createXmllintCommand(options).execute({ command: 'xmllint', args, fs, cwd: '/work', env: {},
    stdin: toByteSource(stdin), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('upstream XPath evaluates namespaces, axes and Unicode from stdin', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    const result = await run(fs, ['--xpath', 'string(//*[local-name()="item"][2]/preceding-sibling::*[1])', '-'],
      '<r xmlns="urn:qa"><item>żółć Ελληνικά</item><item>two</item></r>');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'żółć Ελληνικά\n');
    assert.equal(result.stderr, '');
  } finally { await fs.destroy(); }
});

test('relative XInclude and canonical output use SafeFS without changing sources', async () => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode('<r xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="part.xml"/></r>');
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/main.xml', source);
    await writeFuseFile(fs, '/work/part.xml', new TextEncoder().encode('<item z="2" a="1">&amp;</item>'));
    const result = await run(fs, ['--xinclude', '--c14n', 'main.xml']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '<r xmlns:xi="http://www.w3.org/2001/XInclude"><item a="1" z="2">&amp;</item></r>');
    assert.deepEqual(await readFuseFile(fs, '/work/main.xml'), source);
  } finally { await fs.destroy(); }
});

test('XSD validation preserves success and invalid-document exit codes', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/value.xsd', new TextEncoder().encode('<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="value" type="xs:integer"/></xs:schema>'));
    const valid = await run(fs, ['--noout', '--schema', 'value.xsd', '-'], '<value>42</value>');
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, '');
    const invalid = await run(fs, ['--noout', '--schema', 'value.xsd', '-'], '<value>oops</value>');
    assert.equal(invalid.exitCode, 3);
    assert.ok(invalid.stderr.includes('fails to validate'), invalid.stderr);
  } finally { await fs.destroy(); }
});

test('parse errors, empty XPath results and recovery preserve native behavior', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    const malformed = await run(fs, ['--noout', '-'], '<r>');
    assert.equal(malformed.exitCode, 4);
    assert.ok(malformed.stderr.includes('parser error'), malformed.stderr);
    assert.equal((await run(fs, ['--xpath', '/missing', '-'], '<r/>')).exitCode, 11);
    const recovery = await run(fs, ['--format', '-'], '<r><item>ok</item></r>');
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, '<?xml version="1.0"?>\n<r>\n  <item>ok</item>\n</r>\n');
  } finally { await fs.destroy(); }
});

test('format writes a relative output file and HTML mode parses imperfect markup', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    const result = await run(fs, ['--format', '--output', 'pretty.xml', '-'], '<r><x/></r>');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/pretty.xml')), '<?xml version="1.0"?>\n<r>\n  <x/>\n</r>\n');
    const html = await run(fs, ['--html', '--xpath', 'string(//p)', '-'], '<p>Hello &amp; goodbye');
    assert.equal(html.exitCode, 0, html.stderr);
    assert.equal(html.stdout, 'Hello & goodbye\n');
  } finally { await fs.destroy(); }
});

test('DTD entities and Relax NG read local resources through SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/value.dtd', new TextEncoder().encode('<!ELEMENT value (#PCDATA)><!ENTITY text "local">'));
    const dtd = await run(fs, ['--valid', '--noent', '-'], '<!DOCTYPE value SYSTEM "value.dtd"><value>&text;</value>');
    assert.equal(dtd.exitCode, 0, dtd.stderr);
    assert.ok(dtd.stdout.includes('<value>local</value>'), dtd.stdout);
    await writeFuseFile(fs, '/work/value.rng', new TextEncoder().encode('<element xmlns="http://relaxng.org/ns/structure/1.0" name="value"><text/></element>'));
    const rng = await run(fs, ['--noout', '--relaxng', 'value.rng', '-'], '<value>ok</value>');
    assert.equal(rng.exitCode, 0, rng.stderr);
  } finally { await fs.destroy(); }
});

test('cancellation during XML output releases the memory reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('stop XML');
  let reserved = 0;
  try {
    await mkdirFusePath(fs, '/work');
    await assert.rejects(Promise.resolve(createXmllintCommand().execute({ command: 'xmllint', args: ['--format', '-'], fs,
      cwd: '/work', env: {}, stdin: toByteSource('<r>' + '<item>value</item>'.repeat(2000) + '</r>'),
      signal: controller.signal, stdout: { async write() { controller.abort(reason); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    })), error => error === reason);
    assert.equal(reserved, 0);
    assert.equal((await run(fs, ['--noout', '-'], '<r/>')).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('CPU-only XPath cancellation releases its worker and permits recovery', { timeout: 2000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('stop XPath');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let consumed = false;
  let reserved = 0;
  try {
    await assert.rejects(Promise.resolve(createXmllintCommand().execute({ command: 'xmllint',
      args: ['--xpath', 'count(//x[count(preceding-sibling::x)>10])', '-'], fs, cwd: '/', env: {},
      stdin: (async function* () {
        yield new TextEncoder().encode('<r>' + '<x/>'.repeat(100000) + '</r>');
        consumed = true;
        timer = setTimeout(() => controller.abort(reason), 25);
      })(), signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    })), error => error === reason);
    assert.equal(consumed, true);
    assert.equal(reserved, 0);
    await mkdirFusePath(fs, '/work');
    assert.equal((await run(fs, ['--noout', '-'], '<r/>')).exitCode, 0);
  } finally { clearTimeout(timer); await fs.destroy(); }
});

test('output limits stop serialization and leave the next invocation usable', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    const result = await run(fs, ['-', '--format'], '<r>' + '<item/>'.repeat(1000) + '</r>', { limits: { maxOutputBytes: 512 } });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes('output limit exceeded'), result.stderr);
    assert.equal((await run(fs, ['--noout', '-'], '<r/>')).exitCode, 0);
  } finally { await fs.destroy(); }
});
