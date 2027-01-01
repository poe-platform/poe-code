import dayjs from 'dayjs';
import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { checkSafeLabelText, type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';
import { ganttDate } from './gantt-date.js';
import { readWord } from '../parser-utils.js';
import { interactionHref } from '../styles.js';

const day = 86_400_000;

function duration(raw: string, start: number | undefined): number | undefined {
  const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: day, w: 7 * day };
  let index = 0;
  while (index < raw.length && ((raw[index]! >= '0' && raw[index]! <= '9') || raw[index] === '.')) index++;
  const name = raw.slice(index);
  const count = Number(raw.slice(0, index));
  if (!index || !Number.isFinite(count) || count < 0) return undefined;
  if (name === 'M' || name === 'y') {
    return start === undefined ? undefined : dayjs.utc(start).add(count, name).valueOf() - start;
  }
  const unit = units[name];
  if (!unit) return undefined;
  const value = name === 'w' ? Math.round(count * 7) * day : name === 'd' ? Math.round(count) * day : count * unit;
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function* parseGantt(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const document = new CoreDocument('gantt', budget);
  const tasks: NonNullable<MermaidDocument['tasks']>[number][] = [];
  const byId = new Map<string, NonNullable<MermaidDocument['tasks']>[number]>();
  let dateFormat = 'YYYY-MM-DD';
  let inclusiveEndDates = false;
  let description: string | undefined;
  const gantt: NonNullable<MermaidDocument['gantt']> = {};
  const excludes: string[] = [], includes: string[] = [];
  let weekend = 6;
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const taskStatements: ScannedStatement[] = [];
  const links: ScannedStatement[] = [];
  for (const statement of statements.slice(1)) {
    yield;
    const { word, next } = readWord(statement.text, 0);
    const value = statement.text.slice(next).trim();
    switch (word) {
      case 'dateFormat':
        if (!value) throw new MermaidError('E_SYNTAX', 'Gantt dateFormat requires a format', { span: statement });
        dateFormat = value;
        break;
      case 'axisFormat':
        gantt.axisFormat = checkSafeLabelText(value, budget, statement);
        break;
      case 'inclusiveEndDates':
        inclusiveEndDates = true;
        break;
      case 'tickInterval': {
        let index = 0;
        while (value[index] && '0123456789'.includes(value[index]!)) index++;
        const count = Number(value.slice(0, index)), unit = value.slice(index);
        if (!Number.isSafeInteger(count) || count < 1 || !['millisecond', 'second', 'minute', 'hour', 'day', 'week', 'month'].includes(unit)) throw new MermaidError('E_SYNTAX', 'Invalid Gantt tickInterval', { span: statement });
        gantt.tickInterval = { count, unit };
        break;
      }
      case 'excludes': case 'includes':
        (word === 'excludes' ? excludes : includes).push(...value.split(',').flatMap(part => part.split(' ')).map(part => part.trim()).filter(Boolean));
        break;
      case 'weekend':
        if (!['friday', 'saturday'].includes(value)) throw new MermaidError('E_SYNTAX', 'Gantt weekend must be friday or saturday', { span: statement });
        weekend = weekdays.indexOf(value);
        break;
      case 'weekday':
        if (!weekdays.includes(value)) throw new MermaidError('E_SYNTAX', 'Invalid Gantt weekday', { span: statement });
        gantt.weekday = weekdays.indexOf(value);
        break;
      case 'todayMarker':
        if (value !== 'off') throw new MermaidError('E_UNSUPPORTED', 'Clock-dependent Gantt today markers are unsupported; use todayMarker off', { span: statement });
        break;
      case 'click': links.push(statement); break;
      case 'accTitle:': document.title = checkSafeLabelText(value, budget, statement); break;
      case 'accDescr:': description = checkSafeLabelText(value, budget, statement); break;
      default: taskStatements.push(statement);
    }
  }
  const calendar = (tokens: readonly string[]): { weekdays: Set<number>; dates: Set<number> } => {
    const days = new Set<number>(), dates = new Set<number>();
    for (const token of tokens) {
      budget.chargeWork(1);
      if (token.toLowerCase() === 'weekends') { days.add(weekend); days.add((weekend + 1) % 7); }
      else if (weekdays.includes(token.toLowerCase())) days.add(weekdays.indexOf(token.toLowerCase()));
      else {
        const date = ganttDate(token, dateFormat) ?? ganttDate(token, 'YYYY-MM-DD');
        if (date === undefined) throw new MermaidError('E_SYNTAX', `Invalid Gantt calendar date '${token}'`);
        dates.add(Math.floor(date / day));
      }
    }
    return { weekdays: days, dates };
  };
  const excluded = calendar(excludes), included = calendar(includes);
  if (excluded.weekdays.size === 7 && included.weekdays.size === 0) throw new MermaidError('E_SYNTAX', 'Gantt calendar excludes every weekday');
  const isExcluded = (time: number): boolean => {
    const weekday = new Date(time).getUTCDay(), date = Math.floor(time / day);
    return !included.weekdays.has(weekday) && !included.dates.has(date) && (excluded.weekdays.has(weekday) || excluded.dates.has(date));
  };
  for (const statement of taskStatements) {
    yield;
    if (document.heading(statement)) continue;
    const colon = statement.text.indexOf(':');
    if (colon < 1) throw new MermaidError('E_SYNTAX', 'Gantt task requires a label and schedule', { span: statement });
    const label = statement.text.slice(0, colon).trim();
    const fields = statement.text.slice(colon + 1).split(',').map(value => value.trim());
    const tags: string[] = [];
    while (['done', 'active', 'crit', 'milestone', 'vert'].includes(fields[0]!)) tags.push(fields.shift()!);
    let id: string | undefined;
    if (fields.length === 3 || (fields.length === 2 && ganttDate(fields[0]!, dateFormat) === undefined && !fields[0]!.startsWith('after '))) id = fields.shift();
    if (fields.length < 1 || fields.length > 2 || fields.some(field => !field)) throw new MermaidError('E_SYNTAX', 'Invalid Gantt schedule', { span: statement });
    let start: number | undefined;
    if (fields.length === 2) {
      const raw = fields.shift()!;
      if (raw.startsWith('after ')) {
        const dependencies = raw.slice(6).split(' ').filter(Boolean);
        if (!dependencies.length || dependencies.some(dependency => !byId.has(dependency))) throw new MermaidError('E_SYNTAX', 'Unknown Gantt dependency', { span: statement });
        start = Math.max(...dependencies.map(dependency => byId.get(dependency)!.end));
      } else start = ganttDate(raw, dateFormat);
    } else start = tasks.at(-1)?.end;
    const rawEnd = fields[0]!;
    let length = duration(rawEnd, start);
    if (start !== undefined && length !== undefined && length > 0) {
      while (isExcluded(start)) {
        yield;
        budget.chargeWork(1);
        start += day;
        if (!Number.isFinite(new Date(start).getTime())) throw new MermaidError('E_SYNTAX', 'Gantt schedule exceeds the date range', { span: statement });
        length = duration(rawEnd, start);
      }
    }
    let end = length === undefined ? ganttDate(rawEnd, dateFormat) : start === undefined ? undefined : start + length;
    if (inclusiveEndDates && length === undefined && end !== undefined) end += day;
    if (rawEnd.startsWith('until ')) {
      end = Infinity;
      for (const dependency of rawEnd.slice(6).split(' ').filter(Boolean)) {
        yield;
        budget.chargeWork(1);
        const task = byId.get(dependency);
        if (!task) throw new MermaidError('E_SYNTAX', 'Unknown Gantt dependency', { span: statement });
        end = Math.min(end, task.start);
      }
    }
    if (start !== undefined && end !== undefined && length !== undefined && excludes.length) {
      for (let current = start; current < end; current += day) {
        yield;
        budget.chargeWork(1);
        if (isExcluded(current)) end += day;
        if (!Number.isFinite(new Date(end).getTime())) throw new MermaidError('E_SYNTAX', 'Gantt schedule exceeds the date range', { span: statement });
      }
    }
    if (start === undefined || end === undefined || end < start || !Number.isFinite(end) || Math.abs(end) > 8.64e15) throw new MermaidError('E_SYNTAX', 'Gantt requires valid dates, dependencies, and nonnegative durations', { span: statement });
    const nodeId = document.node(label, statement, 'rect', id);
    const task = { id: nodeId, start, end, milestone: tags.includes('milestone'), status: tags.join(', ') || undefined };
    tasks.push(task);
    byId.set(nodeId, task);
  }
  if (excludes.length) {
    let first = Infinity, last = -Infinity;
    for (const task of tasks) {
      first = Math.min(first, task.start);
      last = Math.max(last, task.end);
    }
    gantt.excludedDays = [];
    for (let time = Math.floor(first / day) * day; time < last; time += day) {
      yield;
      budget.chargeWork(1);
      if (isExcluded(time)) {
        budget.chargeMemoryBytes(8);
        gantt.excludedDays.push(time);
      }
    }
  }
  for (const statement of links) {
    const target = readWord(statement.text, 6);
    const index = document.nodes.findIndex(node => node.id === target.word);
    if (index < 0) throw new MermaidError('E_SYNTAX', 'Unknown Gantt click target', { span: statement });
    const href = interactionHref(statement.text.slice(target.next).trim());
    document.nodes[index] = { ...document.nodes[index]!, href };
  }
  return { ...document.finish(), tasks, gantt, description };
}
