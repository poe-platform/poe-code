import { BytePattern, type Match } from 'safe-bash-regex-engine';
import { ProgramError } from 'safe-bash-regex-engine/text/budget';
import type { Arguments } from './argv.js';
import { Budget, XanError } from './budget.js';
import { cellText } from './cells.js';

export async function byteString(bytes: Uint8Array, budget: Budget): Promise<string> {
  let text = '';
  for (const byte of bytes) {
    budget.work(); text += String.fromCharCode(byte);
    const pending = budget.checkpoint(); if (pending) await pending;
  }
  return text;
}

function urlParts(text: string): string[] | undefined {
  try {
    const url = new URL(text.includes('://') ? text : `http://${text}`);
    const host = url.hostname.toLowerCase().split('.').reverse();
    if (host.at(-1) === 'www') host.pop();
    return [...host.map(part => `h:${part}`), ...url.pathname.split('/').filter(Boolean).map(part => `p:${part}`), ...(url.search ? [`q:${url.search}`] : [])];
  } catch { return undefined; }
}

async function distance(left: string, right: string, transpositions: boolean, budget: Budget): Promise<number> {
  budget.hold((left.length + right.length + 3) * 32);
  try {
    const a = [...left], b = [...right];
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    let older = previous.slice(), current = previous.slice();
    for (let i = 1; i <= a.length; i++) {
      current[0] = i;
      for (let j = 1; j <= b.length; j++) {
        budget.work();
        current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + Number(a[i - 1] !== b[j - 1]));
        if (transpositions && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) current[j] = Math.min(current[j]!, older[j - 2]! + 1);
        const pending = budget.checkpoint(); if (pending) await pending;
      }
      [older, previous, current] = [previous, current, older];
    }
    return previous[b.length]!;
  } finally { budget.release((left.length + right.length + 3) * 32); }
}

export interface SearchPattern { text: string; name: string; replacement?: string }
export interface SearchMatch extends Match { pattern: number }

export class SearchMatcher {
  private readonly regexes: BytePattern[] = [];
  private readonly urls: (string[] | undefined)[] = [];
  private readonly encoded: string[] = [];
  private readonly regexBudget;
  private retained = 0;
  constructor(private readonly args: Arguments, readonly patterns: SearchPattern[], private readonly budget: Budget) {
    this.regexBudget = {
      step: (count = 1): void => budget.work(count),
      checkpoint: (): void | Promise<void> => budget.checkpoint(),
      get maxBufferBytes(): number { return budget.limits.maxRetainedBytes - budget.retained; },
    };
  }
  close(): void { this.budget.release(this.retained); this.retained = 0; }
  async prepare(): Promise<void> {
    const options = this.args.options!;
    for (const pattern of this.patterns) {
      this.budget.bound('maxSelectorBytes', await this.budget.textSize(pattern.text));
      const bytes = await this.budget.encode(pattern.text);
      try {
        this.budget.hold(bytes.length * 2 + 128); this.retained += bytes.length * 2 + 128;
        const text = await byteString(bytes, this.budget);
        this.encoded.push(text);
        if (options.has('regex') || options.has('ignore-case') && !['exact', 'url-prefix', 'levenshtein', 'damerau-levenshtein'].some(mode => options.has(mode))) {
          try {
            const available = this.budget.limits.maxRetainedBytes - this.budget.retained;
            const patternLimits = { maxPatternSource: this.budget.limits.maxSelectorBytes, maxPatternDepth: Math.min(128, this.budget.limits.maxSelectorDepth), maxPatternInstructions: Math.max(1, Math.min(this.budget.limits.maxWork, Math.floor(available / 256))) };
            const source = options.has('regex') ? (options.has('pattern-file') ? '(?x)' : '') + text : text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
            const regex = new BytePattern(source, true, options.has('ignore-case'), 'rust-regex', '', patternLimits);
            let steps = 0;
            await regex.prepare({ ...this.regexBudget, step: (count = 1) => { steps += count; this.budget.work(count); } });
            this.budget.hold(steps * 256); this.retained += steps * 256;
            this.regexes.push(regex);
          } catch (error) { if (error instanceof ProgramError) throw new XanError(error.message); throw error; }
        }
        this.urls.push(options.has('url-prefix') ? urlParts(pattern.text) : undefined);
      } finally { this.budget.release(bytes.length); }
    }
  }
  async *matches(bytes: Uint8Array, overlapping: boolean): AsyncGenerator<SearchMatch> {
    const options = this.args.options!, budget = this.budget;
    const storage = bytes.length * 16 + this.patterns.length * 64;
    budget.hold(storage);
    try {
      if (options.has('empty') || options.has('non-empty')) {
        if (options.has('empty') === (bytes.length === 0)) yield { start: 0, end: bytes.length, groups: [], pattern: 0 };
        return;
      }
      const text = await byteString(bytes, budget);
      const whole = options.has('url-prefix') || options.has('levenshtein') || options.has('damerau-levenshtein');
      const unicode = whole || options.has('ignore-case') && options.has('exact') ? cellText(bytes, budget) : '';
      const folded = options.has('ignore-case') ? unicode.toLowerCase() : unicode;
      const urls = options.has('url-prefix') ? urlParts(unicode) : undefined;
      const candidates: (SearchMatch | undefined)[] = this.patterns.map(() => undefined);
      const done = this.patterns.map(() => false);
      let offset = 0, previousEnd = -1;
      while (offset <= text.length) {
        let best: SearchMatch | undefined;
        for (let index = 0; index < this.patterns.length; index++) {
          if (done[index]) continue;
          if (!candidates[index] || candidates[index]!.start < offset) {
            const query = this.patterns[index]!;
            let found: Match | undefined;
            if (options.has('regex') || options.has('ignore-case') && !['exact', 'url-prefix', 'levenshtein', 'damerau-levenshtein'].some(mode => options.has(mode))) {
              try { found = await this.regexes[index]!.find(text, this.regexBudget, offset); }
              catch (error) { if (error instanceof ProgramError) throw new XanError(error.message); throw error; }
            } else if (whole) {
              if (offset === 0) {
                let match: boolean;
                if (options.has('url-prefix')) {
                  const prefix = this.urls[index];
                  budget.work(text.length + query.text.length);
                  // Host prefixes permit subdomains, then compare the URL path separately.
                  const host = prefix?.filter(part => part.startsWith('h:')) ?? [];
                  const path = prefix?.filter(part => !part.startsWith('h:')) ?? [];
                  const actualPath = urls?.filter(part => !part.startsWith('h:'));
                  match = !!prefix && !!urls && host.every((part, i) => urls[i] === part) && path.every((part, i) => actualPath?.[i] === part);
                } else {
                  const target = options.has('ignore-case') ? query.text.toLowerCase() : query.text;
                  const threshold = Number(options.get('levenshtein') ?? options.get('damerau-levenshtein'));
                  match = await distance(folded, target, options.has('damerau-levenshtein'), budget) <= threshold;
                }
                if (match) found = { start: 0, end: text.length, groups: [text] };
              }
            } else {
              const target = options.has('ignore-case') ? query.text.toLowerCase() : this.encoded[index]!;
              const subject = options.has('ignore-case') ? folded : text;
              if (options.has('exact')) {
                budget.work(subject.length + target.length);
                if (offset === 0 && subject === target) found = { start: 0, end: text.length, groups: [text] };

              } else {
                for (let start = offset; start <= subject.length - target.length; start++) {
                  let same = true;
                  for (let i = 0; i < target.length; i++) {
                    budget.work(); if (subject[start + i] !== target[i]) { same = false; break; }
                    const pending = budget.checkpoint(); if (pending) await pending;
                  }
                  budget.work(); const pending = budget.checkpoint(); if (pending) await pending;
                  if (same) { found = { start, end: start + target.length, groups: [text.slice(start, start + target.length)] }; break; }
                }
              }
            }
            candidates[index] = found ? { ...found, pattern: index } : undefined;
            if (!found) done[index] = true;
          }
          const candidate = candidates[index];
          if (candidate && (!best || (options.has('regex') ? candidate.start < best.start : candidate.end < best.end))) best = candidate;
        }
        if (!best) break;
        if (!overlapping && best.start === best.end && best.start === previousEnd) {
          candidates[best.pattern] = undefined; offset = best.end + 1; continue;
        }
        yield best;
        previousEnd = best.end;
        candidates[best.pattern] = undefined;
        if (whole || options.has('exact')) {
          done[best.pattern] = true;
          if (!overlapping && !options.has('levenshtein') && !options.has('damerau-levenshtein')) break;
          continue;
        }
        const next = overlapping ? best.start + 1 : Math.max(best.end, best.start + 1);
        if (overlapping) {
          // All queries at this position contribute before advancing.
          for (let i = 0; i < candidates.length; i++) if (candidates[i]?.start === best.start) { yield candidates[i]!; candidates[i] = undefined; }
        }
        offset = next;
      }
    } finally { budget.release(storage); }
  }
  replacement(match: SearchMatch, text: string, replacement: string): string {
    if (!this.args.options!.has('regex')) return replacement;
    const regex = this.regexes[match.pattern]!;
    let result = '';
    for (let i = 0; i < replacement.length;) {
      this.budget.work();
      if (replacement[i] !== '$') { result += replacement[i++]; continue; }
      if (replacement[i + 1] === '$') { result += '$'; i += 2; continue; }
      const start = i++, braced = replacement[i] === '{';
      if (braced) i++;
      const begin = i;
      while (i < replacement.length && (braced ? replacement[i] !== '}' : /[A-Za-z0-9_]/u.test(replacement[i]!))) i++;
      if (i === begin || braced && replacement[i] !== '}') { result += replacement.slice(start, i); continue; }
      const name = replacement.slice(begin, i);
      if (braced) i++;
      const index = /^\d+$/u.test(name) ? Number(name) : regex.groupNames.get(name);
      result += index === 0 ? text.slice(match.start, match.end) : index === undefined ? '' : match.groups[index] ?? '';
      this.budget.bound('maxRetainedBytes', this.budget.retained + result.length * 2);
    }
    return result;
  }
}
