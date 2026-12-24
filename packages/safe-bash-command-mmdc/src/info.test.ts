import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/info-mermaid-13.json' with { type: 'json' };
import { layoutMermaid, parseMermaid, renderMermaidSvg, renderMermaidSvgAsync } from './index.js';

for (const fixture of reference.cases) {
  test(`Mermaid 13 info reference: ${fixture.name}`, () => {
    if (!fixture.accepted) {
      assert.throws(() => parseMermaid(fixture.source), { code: 'E_SYNTAX' });
      return;
    }
    const document = parseMermaid(fixture.source);
    assert.equal(document.family, 'info');
    const scene = layoutMermaid(document);
    assert.deepEqual(scene.nodes.flatMap(node => node.lines.map(line => line.text)), fixture.text);
    assert.equal(scene.title ?? null, fixture.title);
    assert.equal(scene.description ?? null, fixture.description);
    assert.equal(`${scene.viewBox.x} ${scene.viewBox.y} ${scene.width} ${scene.height}`, fixture.viewBox);
    const { svg } = renderMermaidSvg(fixture.source);
    assert.ok(svg.includes('>v13.0.0</text>'));
    assert.ok(!svg.includes('NaN'));
  });
}

test('info parsing and SVG output retain resource budgets', () => {
  for (const limits of [{ maxSourceBytes: 1 }, { maxWork: 1 }, { maxLabelBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }]) {
    assert.throws(() => renderMermaidSvg('info', { limits }), { code: 'E_LIMIT' });
  }
  assert.throws(() => parseMermaid('info\naccTitle: <script>bad</script>'), { code: 'E_UNSUPPORTED' });
});

test('info async rendering is cancellable and matches sync output', async () => {
  assert.equal((await renderMermaidSvgAsync('info')).svg, renderMermaidSvg('info').svg);
  const controller = new AbortController();
  const pending = renderMermaidSvgAsync('info\n' + '%% comment\n'.repeat(2000), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('info CLI and SDK publish identical SVG and retain output on invalid input', async () => {
  const { createMemoryFuseFileSystem } = await import('@poe-code/safe-fs');
  const { readFuseFile, writeFuseFile } = await import('@poe-code/safe-fs/runtime-core');
  const { createCommandArguments } = await import('safe-bash-contracts/command');
  const { runMmdc } = await import('./index.js');
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const valid = reference.cases[0]!.source;
  const carrier = createCommandArguments(['-i', '-', '-o', '/info.svg']);
  await writeFuseFile(fs, '/info.svg', encoder.encode('original'));
  for (const source of [valid, 'info\nshowInfo\nshowInfo']) {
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
    assert.equal(decoder.decode(await readFuseFile(fs, '/info.svg')), renderMermaidSvg(valid).svg);
  }
});
