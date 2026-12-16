import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { renderMermaidSvg, runMmdc, parseMmdcArguments } from './index.js';
import { prepareSceneSteps } from './command.js';
import { drainWork } from './work.js';

const sequence = 'sequenceDiagram\nA->>B: Hello\nB-->>A: Reply';
const gantt = 'gantt\n dateFormat YYYY-MM-DD\n section Work\n First :a, 2026-01-01, 2d\n Second :b, after a, 1d';

it('applies sequence geometry and numbering from SDK, frontmatter, and init directives', () => {
  const config = { sequence: { actorMargin: 180, width: 160, height: 64, messageMargin: 60, mirrorActors: false, showSequenceNumbers: true } };
  const normal = drainWork(prepareSceneSteps(sequence)).scene;
  const configured = drainWork(prepareSceneSteps(sequence, { mermaidConfig: config })).scene;
  assert.equal(configured.nodes.length, 2);
  assert.equal(configured.nodes[0]!.width, 160);
  assert.equal(configured.nodes[0]!.height, 64);
  assert.ok(configured.edges[1]!.sourcePort.y - configured.edges[0]!.sourcePort.y > normal.edges[1]!.sourcePort.y - normal.edges[0]!.sourcePort.y);
  assert.ok(configured.width > normal.width);
  assert.equal(configured.edges[0]!.labelPill!.lines[0]!.text, '1: Hello');
  const sdk = renderMermaidSvg(sequence, { mermaidConfig: config }).svg;
  assert.equal(renderMermaidSvg(`---\nconfig: ${JSON.stringify(config)}\n---\n${sequence}`).svg, sdk);
  assert.equal(renderMermaidSvg(`%%{init: ${JSON.stringify(config)}}%%\n${sequence}`).svg, sdk);
});

it('applies Gantt bar dimensions and spacing without changing task dates', () => {
  const normal = drainWork(prepareSceneSteps(gantt)).scene;
  const scene = drainWork(prepareSceneSteps(gantt, { mermaidConfig: { gantt: { barHeight: 40, barGap: 12, topPadding: 80, leftPadding: 240, fontSize: 18 } } })).scene;
  const first = scene.nodes.find(node => node.id === 'a')!;
  const second = scene.nodes.find(node => node.id === 'b')!;
  assert.equal(first.height, 40);
  assert.equal(second.y - first.y, 52);
  assert.ok(first.x > normal.nodes.find(node => node.id === 'a')!.x);
  assert.equal(scene.nodes.find(node => node.id === 'label_a')!.lines[0]!.fontSize, 18);
  assert.equal(first.width, normal.nodes.find(node => node.id === 'a')!.width);
});

it('applies fonts, additional palette variables, and flowchart diagram padding', () => {
  const source = 'flowchart TD\nsubgraph Group\nA-->B\nend';
  const scene = drainWork(prepareSceneSteps(source, { mermaidConfig: {
    fontFamily: 'Example Sans', flowchart: { diagramPadding: 60 },
    themeVariables: { fontSize: '20px', clusterBkg: '#fedcba', clusterBorder: '#123456', edgeLabelBackground: '#abcdef' }
  } })).scene;
  assert.equal(scene.padding, 60);
  assert.equal(scene.theme.fontSize, 20);
  assert.equal(scene.theme.fontFamily, 'Example Sans');
  assert.equal(scene.groups[0]!.fill, '#fedcba');
  assert.equal(scene.groups[0]!.stroke, '#123456');
});

async function run(source: string, config: Record<string, unknown>, fromFile = true) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/config.json', new TextEncoder().encode(JSON.stringify(config)));
  await writeFuseFile(fs, '/output.svg', new TextEncoder().encode('existing output'));
  const chunks: Uint8Array[] = [];
  const argv = ['-i', '-', '-o', '/output.svg', ...(fromFile ? ['-c', '/config.json'] : [])];
  const args = createCommandArguments(argv);
  const context = { fs, cwd: '/', command: 'mmdc', args: args.args, argumentValues: args, env: {},
    signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode(source); })(),
    stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { chunks.push(bytes); } }, registerCleanup() {}
  } as unknown as CommandContext;
  const result = await runMmdc(context, fromFile ? {} : { input: '-', output: '/output.svg', mermaidConfig: config });
  const output = new TextDecoder().decode(await readFuseFile(fs, '/output.svg'));
  const stderr = chunks.map(bytes => new TextDecoder().decode(bytes)).join('');
  await fs.destroy();
  return { ...result, output, stderr };
}

it('uses the same merged config for files and the SDK, retaining neighboring flowchart controls', async () => {
  for (const [source, config] of [
    [sequence, { sequence: { mirrorActors: false, actorMargin: 120 } }],
    [gantt, { gantt: { barHeight: 36, barGap: 16 } }],
    ['flowchart TD\nA-->B', { flowchart: { rankSpacing: 90 }, themeVariables: { primaryColor: '#abcdef' } }]
  ] as const) {
    const expected = renderMermaidSvg(source, { mermaidConfig: config }).svg;
    for (const file of [true, false]) {
      const result = await run(source, config, file);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output, expected);
    }
  }
  const source = `%%{init: {"sequence":{"actorMargin":180,"mirrorActors":true}}}%%\n${sequence}`;
  const config = { sequence: { mirrorActors: false } };
  assert.equal((await run(source, config)).output, renderMermaidSvg(source, { mermaidConfig: config }).svg);
});

it('rejects unsupported or malformed source settings instead of silently dropping them', async () => {
  for (const config of [{ sequence: { actorMargin: -1 } }, { gantt: { barHeight: 'large' } },
    { sequence: { mirrorActors: 'false' } }, { flowchart: { curve: 'invented' } }, { themeVariables: { unknownColor: 'red' } }, { unknown: true }]) {
    const source = `%%{init: ${JSON.stringify(config)}}%%\n${sequence}`;
    assert.throws(() => renderMermaidSvg(source), (error: unknown) => (error as { code: string }).code === 'E_CONFIG');
    const result = await run(source, {});
    assert.equal(result.exitCode, 2);
    assert.equal(result.output, 'existing output');
  }
});

it('keeps browser injection boundaries and rendering budgets with family config', () => {
  for (const flag of ['--cssFile', '--iconPacks', '--iconPacksNamesAndUrls', '--puppeteerConfigFile']) {
    assert.throws(() => parseMmdcArguments([flag, 'external']), /not supported/);
  }
  assert.throws(() => renderMermaidSvg(sequence, { mermaidConfig: { sequence: { actorMargin: 120 } }, limits: { maxNodes: 1 } }),
    (error: unknown) => (error as { code: string }).code === 'E_LIMIT');
});

it('rejects malformed frontmatter config and non-object SDK config', () => {
  for (const config of [null, [], true, 'dark']) {
    assert.throws(() => renderMermaidSvg(`---\nconfig: ${JSON.stringify(config)}\n---\n${sequence}`), /config.*object|config.*mapping/i);
    assert.throws(() => renderMermaidSvg(sequence, { mermaidConfig: config as unknown as Record<string, unknown> }), /JSON object/);
  }
});

it('keeps lifelines inside the viewport when actor footers are hidden', () => {
  const scene = drainWork(prepareSceneSteps(sequence, { mermaidConfig: { sequence: { mirrorActors: false } } })).scene;
  for (const lifeline of scene.lifelines) assert.ok(lifeline.y2 <= scene.viewBox.height - scene.padding);
});
