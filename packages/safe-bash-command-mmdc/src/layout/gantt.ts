import { utcFormat } from 'd3-time-format';
import { utcMillisecond, utcSecond, utcMinute, utcHour, utcDay, utcSunday, utcMonday, utcTuesday, utcWednesday, utcThursday, utcFriday, utcSaturday, utcMonth, type CountableTimeInterval } from 'd3-time';
import { admitMermaidLimits, MermaidBudget, MermaidError, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type SceneNode, type SceneActivation, type SceneLifeline } from '../contracts.js';
import { resolveMermaidTheme, uiFont } from '../theme.js';
import { measureLineWidth } from '../text.js';

export function* layoutGantt(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const padding = options?.padding ?? theme.padding;
  const config = options?.gantt;
  const fontSize = config?.fontSize ?? theme.fontSize;
  const barHeight = config?.barHeight ?? 24;
  const barGap = config?.barGap ?? 72;
  const tasks = document.tasks!;
  const labels = new Map(document.nodes.map(node => [node.id, node]));
  let start = Infinity, end = -Infinity, labelWidth = 120, hasMarkers = false;
  for (const task of tasks) {
    yield;
    budget.chargeWork(1);
    start = Math.min(start, task.start);
    end = Math.max(end, task.end);
    const node = labels.get(task.id)!;
    budget.chargeWork(node.label.length);
    labelWidth = Math.max(labelWidth, measureLineWidth(node.label, fontSize, uiFont(theme), 400) + 16);
    if (task.status?.includes('vert')) hasMarkers = true;
  }
  const groups = new Map(document.groups.map(group => [group.id, group.label]));
  const plotX = padding + Math.max(labelWidth + 32, config?.leftPadding ?? 0);
  const plotWidth = 600;
  const width = plotX + plotWidth + padding + 8;
  const nodes: SceneNode[] = [];
  const addText = (id: string, text: string, x: number, y: number, available: number, align: 'left' | 'center' | 'right' = 'left'): void => {
    nodes.push({ id, shape: 'rect', x, y, width: available, height: 24, rx: 0, fill: 'transparent', stroke: 'transparent', strokeWidth: 0, shadow: false, dividers: [], badges: [],
      lines: [{ text, width: measureLineWidth(text, fontSize, uiFont(theme), 400), x: align === 'left' ? x : align === 'right' ? x + available : x + available / 2, y: y + Math.round(fontSize * 1.3), color: theme.text, fontSize, fontWeight: 400, fontFamily: uiFont(theme), align }] });
  };
  const timeLabel = (time: number): string => new Date(time).toISOString().slice(0, end - start < 86400000 ? 19 : 10);
  const axisLabel = document.gantt?.axisFormat ? utcFormat(document.gantt.axisFormat) : (date: Date): string => timeLabel(date.getTime());
  const ticks: number[] = [];
  if (document.gantt?.tickInterval) {
    const { count, unit } = document.gantt.tickInterval;
    const weekdays = [utcSunday, utcMonday, utcTuesday, utcWednesday, utcThursday, utcFriday, utcSaturday];
    const intervals: Record<string, CountableTimeInterval> = { millisecond: utcMillisecond, second: utcSecond, minute: utcMinute, hour: utcHour, day: utcDay, week: weekdays[document.gantt.weekday ?? 0]!, month: utcMonth };
    const interval = intervals[unit]?.every(count);
    if (!interval) throw new MermaidError('E_SYNTAX', 'Invalid Gantt tickInterval');
    let lastLabelRight = -Infinity;
    for (let tick = interval.ceil(new Date(start)); tick.getTime() <= end; tick = interval.offset(tick, 1)) {
      yield;
      budget.chargeWork(1);
      budget.chargeMemoryBytes(128);
      const time = tick.getTime();
      if (ticks.length && time <= ticks.at(-1)!) throw new MermaidError('E_SYNTAX', 'Gantt tickInterval does not advance');
      ticks.push(time);
      const text = axisLabel(tick);
      budget.chargeWork(text.length);
      budget.checkLabelBytes(new TextEncoder().encode(text).byteLength);
      const x = plotX + (time - start) / Math.max(1, end - start) * plotWidth;
      const align = time === start ? 'left' : time === end ? 'right' : 'center';
      const labelWidth = measureLineWidth(text, fontSize, uiFont(theme), 400);
      const left = align === 'left' ? x : align === 'right' ? x - labelWidth : x - labelWidth / 2;
      if (left >= lastLabelRight + 8) {
        addText(`gantt_tick_${ticks.length - 1}`, text, left, padding, labelWidth, align);
        lastLabelRight = left + labelWidth;
      }
    }
  } else {
    addText('gantt_start', axisLabel(new Date(start)), plotX, padding, plotWidth / 2 - 16);
    addText('gantt_end', axisLabel(new Date(end)), plotX + plotWidth / 2 + 16, padding, plotWidth / 2 - 16, 'right');
  }
  let y = padding + (config?.topPadding ?? 48);
  let previousGroup: string | undefined;
  for (const task of tasks) {
    yield;
    budget.chargeWork(1);
    if (task.status?.includes('vert')) continue;
    const node = labels.get(task.id)!;
    if (node.groupId && node.groupId !== previousGroup) {
      addText(`heading_${node.groupId}`, groups.get(node.groupId)!, padding, y, width - padding * 2);
      y += 48;
    }
    previousGroup = node.groupId;
    addText(`label_${task.id}`, node.label, padding, y, labelWidth);
    const span = Math.max(1, end - start);
    const time = task.milestone ? task.start + (task.end - task.start) / 2 : task.start;
    const x = plotX + (time - start) / span * plotWidth;
    const barWidth = task.milestone ? 16 : Math.max(1, (task.end - task.start) / span * plotWidth);
    const fill = task.status?.includes('crit') ? '#dc2626' : task.status?.includes('done') ? '#64748b' : theme.accent;
    nodes.push({ id: task.id, href: node.href, shape: task.milestone ? 'diamond' : 'rect', x: task.milestone ? x - 8 : x, y, width: barWidth, height: barHeight, rx: 3, fill, stroke: theme.border, strokeWidth: 1, shadow: false, dividers: [], badges: [], lines: [] });
    const schedule = `${timeLabel(task.start)} → ${timeLabel(task.end)}${task.status ? ` · ${task.status}` : ''}`;
    if (barGap >= fontSize * 3) addText(`schedule_${task.id}`, schedule, plotX, y + barHeight + 24, plotWidth);
    y += barHeight + barGap;
  }
  const height = y + padding + (hasMarkers ? 24 : 0);
  for (const task of tasks) {
    yield;
    budget.chargeWork(1);
    if (!task.status?.includes('vert')) continue;
    const node = labels.get(task.id)!;
    const x = plotX + (task.start - start) / Math.max(1, end - start) * plotWidth;
    const top = padding + 28;
    const fill = task.status.includes('crit') ? '#dc2626' : task.status.includes('done') ? '#64748b' : theme.accent;
    nodes.push({ id: task.id, classes: ['gantt-vert'], href: node.href, shape: 'rect', x, y: top, width: barHeight * 0.08, height: y - top, rx: 0, fill, stroke: theme.border, strokeWidth: 1, shadow: false, dividers: [], badges: [], lines: [] });
    const textWidth = measureLineWidth(node.label, fontSize, uiFont(theme), 400);
    const labelX = Math.max(padding, Math.min(x - textWidth / 2, width - padding - textWidth));
    addText(`label_${task.id}`, node.label, labelX, y, textWidth, 'center');
  }
  const bands: SceneActivation[] = [];
  for (const time of document.gantt?.excludedDays ?? []) {
    yield;
    budget.chargeWork(1);
    budget.chargeMemoryBytes(256);
    const from = Math.max(start, time), to = Math.min(end, time + 86_400_000);
    if (to <= from) continue;
    const x = plotX + (from - start) / (end - start) * plotWidth;
    bands.push({ participantId: `gantt_excluded_${time}`, x, y: padding + 28, width: (to - from) / (end - start) * plotWidth, height: y - padding - 28,
      fill: theme.border, stroke: 'transparent' });
  }
  const lifelines: SceneLifeline[] = [];
  for (const [index, time] of ticks.entries()) {
    yield;
    budget.chargeWork(1);
    const x = plotX + (time - start) / Math.max(1, end - start) * plotWidth;
    lifelines.push({ participantId: `gantt_grid_${index}`, x, y1: padding + 28, y2: height - padding, stroke: theme.border });
  }
  return { family: 'gantt', direction: 'LR', width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height }, padding, theme, backgroundColor, title: document.title, description: document.description, nodes, groups: [], edges: [], notes: [], lifelines, activations: bands };
}
