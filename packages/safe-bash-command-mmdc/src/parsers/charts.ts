import { MermaidError, type MermaidBudget, type MermaidDocument, type ChartData } from '../contracts.js';
import { checkSafeLabelText, unquoteText, type ScannedStatement } from '../scanner.js';
import { indexOfChar, splitArguments } from '../parser-utils.js';

export function* parseChart(statements: readonly ScannedStatement[], budget: MermaidBudget, family: 'xy' | 'quadrant'): Generator<void, MermaidDocument, void> {
  const chart: ChartData = { horizontal: statements[0]!.text.endsWith(' horizontal'), xLabels: [], yLabel: '', xLabel: '', quadrants: ['', '', '', ''], points: [], series: [] };
  let title: string | undefined;
  const label = (raw: string, statement: ScannedStatement): string => checkSafeLabelText(unquoteText(raw), budget, statement);
  const number = (raw: string): number => {
    const value = Number(raw);
    if (!raw.trim() || !Number.isFinite(value)) throw new MermaidError('E_SYNTAX', 'Chart values must be finite numbers');
    return value;
  };
  const values = (raw: string): number[] => {
    if (!raw.startsWith('[') || !raw.endsWith(']')) throw new MermaidError('E_SYNTAX', 'Expected chart value array');
    return splitArguments(raw.slice(1, -1)).map(number);
  };
  for (const statement of statements.slice(1)) {
    yield;
    const text = statement.text;
    budget.chargeWork(text.length);
    if (text.startsWith('title ')) { title = label(text.slice(6), statement); continue; }
    const axis = text.startsWith('x-axis ') ? 'x' : text.startsWith('y-axis ') ? 'y' : undefined;
    if (axis) {
      let raw = text.slice(7).trim();
      if (family === 'quadrant') {
        const parts = raw.split('-->');
        if (parts.length > 2) throw new MermaidError('E_SYNTAX', 'Invalid quadrant axis');
        if (axis === 'x') chart.xLabels = parts.map(value => label(value, statement));
        else chart.yLabels = parts.map(value => label(value, statement));
        continue;
      }
      if (raw.startsWith('"') || raw.startsWith("'")) {
        const quote = raw[0];
        let end = 1;
        while (end < raw.length && !(raw[end] === quote && raw[end - 1] !== '\\')) end++;
        chart[axis === 'x' ? 'xLabel' : 'yLabel'] = label(raw.slice(0, end + 1), statement);
        raw = raw.slice(end + 1).trim();
      }
      if (!raw) continue;
      if (axis === 'x' && raw.startsWith('[') && raw.endsWith(']')) {
        chart.xLabels = splitArguments(raw.slice(1, -1)).map(value => label(value, statement));
      } else {
        const parts = raw.split('-->');
        if (parts.length !== 2) throw new MermaidError('E_SYNTAX', 'Expected chart axis range');
        const range: [number, number] = [number(parts[0]!), number(parts[1]!)];
        if (range[0] >= range[1] || !Number.isFinite(range[1] - range[0])) throw new MermaidError('E_SYNTAX', 'Invalid chart axis range');
        chart[axis === 'x' ? 'xRange' : 'yRange'] = range;
      }
      continue;
    }
    if (family === 'quadrant') {
      if (text.startsWith('quadrant-')) {
        const index = Number(text[9]) - 1;
        if (!Number.isInteger(index) || index < 0 || index > 3 || text[10] !== ' ') throw new MermaidError('E_SYNTAX', 'Invalid quadrant heading');
        chart.quadrants[index] = label(text.slice(11), statement);
        continue;
      }
      const colon = indexOfChar(text, ':');
      if (colon < 1) throw new MermaidError('E_SYNTAX', 'Expected quadrant point');
      const point = values(text.slice(colon + 1).trim());
      if (point.length !== 2 || point.some(value => value < 0 || value > 1)) throw new MermaidError('E_SYNTAX', 'Quadrant coordinates must be in [0, 1]');
      budget.chargeNodes();
      chart.points.push({ label: label(text.slice(0, colon), statement), x: point[0]!, y: point[1]! });
    } else {
      const space = text.indexOf(' ');
      const kind = text.slice(0, space);
      if (kind !== 'bar' && kind !== 'line') throw new MermaidError('E_SYNTAX', 'Expected bar or line series', { span: statement });
      const data = values(text.slice(space + 1).trim());
      budget.chargeNodes(data.length);
      if (kind === 'line') budget.chargeEdges(Math.max(0, data.length - 1));
      chart.series.push({ kind, values: data });
    }
  }
  if (family === 'xy') {
    const length = chart.series[0]?.values.length;
    if (!length || chart.series.some(series => series.values.length !== length) || (chart.xLabels.length && chart.xLabels.length !== length)) throw new MermaidError('E_SYNTAX', 'Chart series and categories must have matching lengths');
    if (!chart.yRange) {
      let min = 0, max = 0;
      for (const series of chart.series) for (const value of series.values) { yield; budget.chargeWork(); min = Math.min(min, value); max = Math.max(max, value); }
      chart.yRange = [min, max === min ? min + 1 : max];
      if (!Number.isFinite(chart.yRange[1] - chart.yRange[0])) throw new MermaidError('E_SYNTAX', 'Chart range exceeds numeric range');
    }
  } else if (!chart.points.length) throw new MermaidError('E_SYNTAX', 'Quadrant chart requires points');
  return { family, direction: 'LR', title, chart, nodes: [], edges: [], groups: [], notes: [] };
}
