import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/packet-mermaid-13.json' with { type: 'json' };
import { layoutMermaid, parseMermaid, renderMermaidSvg, renderMermaidSvgAsync } from './index.js';

for (const fixture of reference.cases) {
  test(`packet Mermaid 13 reference: ${fixture.name}`, () => {
    if (!fixture.accepted) {
      assert.throws(() => parseMermaid(fixture.source), { code: 'E_SYNTAX' });
      return;
    }
    const document = parseMermaid(fixture.source);
    assert.equal(document.family, 'packet');
    const scene = layoutMermaid(document);
    const fields = scene.nodes.filter(node => node.id.startsWith('packet_'));
    assert.equal(fields.length, fixture.blocks!.length);
    const text = scene.nodes.flatMap(node => node.lines.map(line => line.text));
    for (const expected of fixture.text!) assert.ok(text.includes(expected), `Missing ${expected}`);
    for (let i = 1; i < fields.length; i++) {
      const previous = fields[i - 1]!, current = fields[i]!;
      const prevReference = fixture.blocks![i - 1]!, currReference = fixture.blocks![i]!;
      assert.equal(current.y > previous.y, currReference.y > prevReference.y);
      if (current.y === previous.y) assert.ok(current.x >= previous.x + previous.width);
    }
    const rendered = renderMermaidSvg(fixture.source);
    assert.ok(rendered.svg.includes('<rect') && rendered.svg.includes('<text'));
    assert.ok(!rendered.svg.includes('NaN'));
  });
}

test('packet fields retain their ranges and proportional widths', () => {
  const source = 'packet\n0-7: "Header"\n+16: "Payload"';
  const scene = layoutMermaid(parseMermaid(source));
  assert.equal(scene.nodes[1]!.width / scene.nodes[0]!.width, 2);
});

test('packet parsing, row expansion and output stay bounded', () => {
  const source = reference.cases[0]!.source;
  for (const limits of [{ maxNodes: 1 }, { maxWork: 10 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 100 }]) {
    assert.throws(() => renderMermaidSvg(source, { limits }), { code: 'E_LIMIT' });
  }
  assert.throws(() => renderMermaidSvg('packet\n+1000000000: "Huge"'), { code: 'E_LIMIT' });
  assert.throws(() => parseMermaid('packet\n+9007199254740992: "Huge"'), { code: 'E_SYNTAX' });
  assert.throws(() => parseMermaid('packet\n0: "<script>bad</script>"'), { code: 'E_UNSUPPORTED' });
});

test('packet async rendering cooperates with cancellation', async () => {
  const source = reference.cases[0]!.source;
  assert.equal((await renderMermaidSvgAsync(source)).svg, renderMermaidSvg(source).svg);
  const controller = new AbortController();
  const pending = renderMermaidSvgAsync('packet\n+32000: "Data"', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('packet CLI and SDK publish identical SVG and retain output on invalid input', async () => {
  const { createMemoryFuseFileSystem } = await import('@poe-code/safe-fs');
  const { readFuseFile, writeFuseFile } = await import('@poe-code/safe-fs/runtime-core');
  const { createCommandArguments } = await import('safe-bash-contracts/command');
  const { runMmdc } = await import('./index.js');
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const valid = reference.cases[0]!.source;
  const carrier = createCommandArguments(['-i', '-', '-o', '/packet.svg']);
  await writeFuseFile(fs, '/packet.svg', encoder.encode('original'));
  for (const source of [valid, 'packet\n+0: "Empty"']) {
    let stderr = '';
    const result = await runMmdc({
      command: 'mmdc', args: carrier.args, argumentValues: carrier, cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { yield encoder.encode(source); })(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } },
      registerCleanup() {}
    } as unknown as import('safe-bash-contracts/command').CommandContext);
    assert.equal(result.exitCode, source === valid ? 0 : 1, stderr);
    assert.equal(decoder.decode(await readFuseFile(fs, '/packet.svg')), renderMermaidSvg(valid).svg);
  }
});
