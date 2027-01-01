import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg, renderMermaidSvgAsync } from './index.js';

// Mermaid's documented Gantt contract: https://mermaid.js.org/syntax/gantt.html
const schedule = `gantt
  dateFormat DD/MM/YYYY
  axisFormat %d %b
  tickInterval 1day
  excludes weekends
  todayMarker off
  section Delivery
  Build :build, 09/01/2026, 2d
  Ship :ship, after build, 1d`;

test('Gantt custom dates, exclusions, and directives produce working-day schedules', () => {
  const document = parseMermaid(schedule);
  assert.deepEqual(document.tasks?.map(({ start, end }) => [new Date(start).toISOString(), new Date(end).toISOString()]), [
    ['2026-01-09T00:00:00.000Z', '2026-01-13T00:00:00.000Z'],
    ['2026-01-13T00:00:00.000Z', '2026-01-14T00:00:00.000Z']
  ]);
  const svg = renderMermaidSvg(schedule).svg;
  for (const label of ['09 Jan', '10 Jan', '11 Jan', '12 Jan', '13 Jan', '14 Jan', 'Build', 'Ship']) assert.ok(svg.includes(label), label);
  assert.equal(document.nodes.length, 2);
});

test('Gantt accepts time-only and timestamp input without depending on the current date', () => {
  for (const [format, start, end, expected] of [
    ['HH:mm', '17:49', '17:51', 120000],
    ['YYYY/MM/DD HH:mm:ss', '2026/01/09 12:30:00', '2026/01/09 13:00:00', 1800000],
    ['x', '1767960000000', '1767960001000', 1000],
    ['DD MMM YYYY', '09 Jan 2026', '10 Jan 2026', 86400000]
  ] as const) {
    const task = parseMermaid(`gantt\ndateFormat ${format}\nTask :${start}, ${end}`).tasks![0]!;
    assert.equal(task.end - task.start, expected);
    if (format === 'HH:mm') assert.equal(task.start, Date.UTC(1970, 0, 1, 17, 49));
  }
  const svg = renderMermaidSvg('gantt\ndateFormat HH:mm\naxisFormat %H:%M\ntickInterval 1minute\nTask :17:49, 2m').svg;
  for (const label of ['17:49', '17:50', '17:51']) assert.ok(svg.includes(label));
});

test('Gantt includes override excluded days and alternate weekends delay dependent starts', () => {
  const tasks = parseMermaid('gantt\nexcludes weekends, 2026-01-12\nincludes 2026-01-10\nBuild :a, 2026-01-09, 2d\nNext :after a, 1d').tasks!;
  assert.equal(tasks[0]!.end, Date.UTC(2026, 0, 11));
  assert.equal(tasks[1]!.start, Date.UTC(2026, 0, 13));
  assert.equal(tasks[1]!.end, Date.UTC(2026, 0, 14));
  const alternate = parseMermaid('gantt\nexcludes weekends\nweekend friday\nWork :2026-01-08, 2d').tasks![0]!;
  assert.equal(alternate.end, Date.UTC(2026, 0, 12));
});

test('Gantt weekly ticks honor weekday and default ISO schedules still work', () => {
  const scene = layoutMermaid(parseMermaid('gantt\naxisFormat %Y-%m-%d\ntickInterval 1week\nweekday monday\nWork :2026-01-01, 14d'));
  assert.deepEqual(scene.nodes.filter(node => node.id.startsWith('gantt_tick_')).map(node => node.lines[0]!.text), ['2026-01-05', '2026-01-12']);
  const tasks = parseMermaid('gantt\nFirst :a, 2026-01-01, 2d\nSecond :after a, 3d').tasks!;
  assert.equal(tasks[1]!.start, tasks[0]!.end);
  assert.equal(tasks[1]!.end, Date.UTC(2026, 0, 6));
});

test('Gantt invalid dates, directives and work exhaustion fail explicitly', () => {
  for (const source of ['dateFormat DD/MM/YYYY\nWork :30/02/2026, 1d', 'tickInterval 0day\nWork :2026-01-01, 1d', 'weekday someday\nWork :2026-01-01, 1d', 'weekend monday\nWork :2026-01-01, 1d']) {
    assert.throws(() => renderMermaidSvg(`gantt\n${source}`), { code: 'E_SYNTAX' });
  }
  assert.throws(() => renderMermaidSvg('gantt\ntickInterval 1millisecond\nWork :2026-01-01, 1d', { limits: { maxWork: 5000 } }), { code: 'E_LIMIT' });
  assert.throws(() => parseMermaid('gantt\nexcludes weekends\nWork :2026-01-01, 100000d', { limits: { maxWork: 5000 } }), { code: 'E_LIMIT' });
});

test('Gantt directive rendering remains cooperative', async () => {
  assert.equal((await renderMermaidSvgAsync(schedule)).svg, renderMermaidSvg(schedule).svg);
});

test('Gantt non-task metadata and links remain static and safe', () => {
  const source = 'gantt\naccTitle: Release schedule\naccDescr: January delivery\ntodayMarker off\nWork :a, 2026-01-01, 1d\nclick a href "https://example.com"';
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('Release schedule'));
  assert.ok(svg.includes('January delivery'));
  assert.ok(svg.includes('href="https://example.com"'));
  assert.throws(() => renderMermaidSvg(source.replace('https://example.com', 'javascript:alert(1)')), { code: 'E_UNSUPPORTED' });
});

test('Gantt tick generation cooperates with cancellation', async () => {
  const controller = new AbortController();
  const rendering = renderMermaidSvgAsync('gantt\ntickInterval 1millisecond\nWork :2026-01-01, 1d', { signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(rendering, error => error === controller.signal.reason);
});

test('Gantt shades excluded days behind tasks and respects calendar overrides', () => {
  const source = `gantt
dateFormat DD/MM/YYYY
axisFormat %d %b
tickInterval 1day
excludes weekends
Weekend exclusion :a, 02/01/2026, 3d`;
  const scene = layoutMermaid(parseMermaid(source));
  const task = scene.nodes.find(node => node.id === 'a')!;
  const bands = scene.activations;
  assert.deepEqual(bands.map(node => [node.x - task.x, node.width]), [[120, 120], [240, 120]]);
  assert.ok(bands.every(node => node.y <= task.y && node.y + node.height > task.y + task.height));
  const control = source.replace('3d', '07/01/2026');
  assert.equal(layoutMermaid(parseMermaid(control.replace('excludes weekends', ''))).activations.length, 0);
  const custom = layoutMermaid(parseMermaid(control.replace('excludes weekends', 'weekend friday\nexcludes weekends\nincludes 02/01/2026')));
  assert.deepEqual(custom.activations.map(node => node.x - task.x), [120]);
});
