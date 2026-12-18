import { encodeFdPath, fdFilesystemPath } from './paths.js';
import type { CommandContext } from 'safe-bash-contracts';
import { FsError, type FuseStat } from '@poe-code/safe-fs/core';
import { statFusePath } from '@poe-code/safe-fs/runtime-core';
import type { FdArguments } from './arguments.js';
import type { FdMemory } from './memory.js';
import { fdTemplate, formatFdPath } from './templates.js';
import { defaultLsColors } from './output-colors.js';

export function createFdOutput(context: CommandContext, args: FdArguments, memory: FdMemory) {
  const template = args.format === undefined ? undefined : fdTemplate(args.format);
  // Command byte sinks have no terminal capability. Auto therefore stays plain.
  const color = args.color === 'always';
  const hyperlink = args.hyperlink === 'always' || (args.hyperlink === 'auto' && color);
  const styles = new Map<string, string>();
  const suffixes: [string, string][] = [];
  if (color) {
    const defaults = 'di=1;34:ln=1;36:pi=33:so=1;35:bd=1;33:cd=1;33:ex=1;32:su=37;41:sg=30;43:tw=30;42:ow=34;42:st=37;44';
    for (const entry of (defaults + ':' + (context.env.LS_COLORS ?? defaultLsColors)).split(':')) {
      const equal = entry.indexOf('=');
      if (equal < 0) continue;
      const key = entry.slice(0, equal), value = entry.slice(equal + 1);
      // Accept only SGR parameters, never arbitrary terminal control sequences.
      const parts = value.split(';');
      const valid = parts.every(part => part.length > 0 && [...part].every(c => c >= '0' && c <= '9') && Number(part) <= 255);
      const codes = valid ? parts.map(Number) : [];
      while (codes[0] === 0) codes.shift();
      const style = codes.join(';');
      if (key.startsWith('*')) suffixes.push([key.slice(1).toLowerCase(), style]);
      else styles.set(key, style);
    }
  }
  const paint = (text: string, style: string | undefined) => text && style ? `\x1b[${style}m${text}\x1b[0m` : text;
  const separator = args.pathSeparator ?? '/';
  const display = (path: string) => args.pathSeparator === undefined ? path : path.replaceAll('/', () => separator);
  return async (path: string, raw: string, type: FuseStat['type'], stat?: FuseStat): Promise<string> => {
    let text: string;
    if (template !== undefined) text = formatFdPath(template, raw, separator, memory);
    else if (!color) text = display(raw) + (type === 'directory' ? separator : '');
    else {
      let indicator = type === 'directory' ? 'di' : type === 'symlink' ? 'ln' : 'fi';
      if (type === 'file' || type === 'directory') {
        const mode = (stat ?? await statFusePath(context.fs, fdFilesystemPath(path), { signal: context.signal, followFinal: false })).mode ?? 0;
        const candidates: [string, boolean][] = type === 'file'
          ? [['su', !!(mode & 0o4000)], ['sg', !!(mode & 0o2000)], ['ex', !!(mode & 0o111)]]
          : [['tw', (mode & 0o1002) === 0o1002], ['ow', !!(mode & 0o2)], ['st', !!(mode & 0o1000)]];
        indicator = candidates.find(([key, matches]) => matches && styles.get(key))?.[0] ?? indicator;
      } else if (type === 'symlink' && styles.get('or')) {
        try { await statFusePath(context.fs, fdFilesystemPath(path), { signal: context.signal }); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error;
          indicator = 'or';
        }
      }
      const offset = raw.lastIndexOf('/') + 1, name = raw.slice(offset);
      let style = styles.get(indicator) ?? styles.get('no');
      if (indicator === 'fi') {
        for (let i = suffixes.length - 1; i >= 0; i--) {
          if (name.toLowerCase().endsWith(suffixes[i]![0])) { style = suffixes[i]![1]; break; }
        }
      }
      text = paint(display(raw.slice(0, offset)), styles.get('di')) + paint(name, style)
        + (type === 'directory' ? paint(separator, styles.get('di')) : '');
    }
    if (hyperlink) {
      let url = 'file://';
      for (const byte of encodeFdPath(path)) {
        const char = String.fromCharCode(byte);
        url += (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) || '/:-._~'.includes(char)
          ? char : '%' + byte.toString(16).toUpperCase().padStart(2, '0');
      }
      text = `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
    }
    return text;
  };
}
