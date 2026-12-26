import { dirname, resolvePath } from '@poe-code/safe-fs/core';

export interface TypstArguments {
  action: 'compile' | 'query'; input: string; output: string; root: string;
  format: 'pdf' | 'svg' | 'png';
  stdin: boolean; inputs: [string, string][]; fontPaths: string[];
  selector?: string; field?: string; one: boolean;
}

export const help = `Usage: typst compile [OPTIONS] INPUT [OUTPUT]
       typst query [OPTIONS] INPUT SELECTOR

Compile PDF, SVG or PNG documents or query document elements using Typst 0.14.2.
INPUT and OUTPUT may be - for stdin/stdout. Default output uses the selected format.

  --root DIR          Project root (default: input file directory)
  --font-path PATH    Additional local font file or directory; repeatable
  --input KEY=VALUE   Set sys.inputs; repeatable
  --field FIELD       Query one field from each matching element
  --one               Require exactly one query result
  --format FORMAT    pdf, svg or png for compile, json for query
  -h, --help          Show this supported command subset
  -V, --version       Show the embedded engine version

PNG uses 144 pixels per inch. Multi-page image export, remote packages,
watch mode and other CLI options are unsupported.
`;

export function parseTypstArguments(args: readonly string[], cwd: string): TypstArguments {
  const action = args[0];
  if (action !== 'compile' && action !== 'query') throw new Error('Expected compile or query; use typst --help');
  let root: string | undefined, field: string | undefined, one = false, positional = false;
  let format: TypstArguments['format'] | undefined;
  const inputs: [string, string][] = [], fontPaths: string[] = [], files: string[] = [];
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]!;
    if (!positional && arg === '--') { positional = true; continue; }
    if (positional || arg === '-' || !arg.startsWith('-')) { files.push(arg); continue; }
    if (arg === '--one') { if (action !== 'query') throw new Error('--one requires query'); one = true; continue; }
    const equal = arg.indexOf('=');
    const name = equal < 0 ? arg : arg.slice(0, equal);
    if (!['--root', '--font-path', '--input', '--field', '--format'].includes(name)) throw new Error(`Unsupported option: ${name}`);
    const value = equal < 0 ? args[++index] : arg.slice(equal + 1);
    if (value === undefined || !value.length) throw new Error(`Missing value for ${name}`);
    if (name === '--root') root = resolvePath(cwd, value);
    if (name === '--font-path') fontPaths.push(resolvePath(cwd, value));
    if (name === '--field') { if (action !== 'query') throw new Error('--field requires query'); field = value; }
    if (name === '--format') {
      if (action === 'query' ? value !== 'json' : value !== 'pdf' && value !== 'svg' && value !== 'png') throw new Error(`Unsupported ${action} format: ${value}`);
      if (value === 'pdf' || value === 'svg' || value === 'png') format = value;
    }
    if (name === '--input') {
      const separator = value.indexOf('=');
      if (separator <= 0) throw new Error('--input requires KEY=VALUE');
      inputs.push([value.slice(0, separator), value.slice(separator + 1)]);
    }
  }
  if (!files.length || files.length > 2 || action === 'query' && files.length !== 2) throw new Error(`Invalid ${action} operands; use typst --help`);
  const stdin = files[0] === '-';
  const input = resolvePath(cwd, stdin ? '.typst-stdin.typ' : files[0]!);
  if (format === undefined && action === 'compile') {
    const output = files[1]?.toLowerCase();
    if (output?.endsWith('.svg')) format = 'svg';
    if (output?.endsWith('.png')) format = 'png';
  }
  format ??= 'pdf';
  let output = '-';
  if (action === 'compile') {
    if (files[1]) output = files[1] === '-' ? '-' : resolvePath(cwd, files[1]);
    else {
      if (stdin) throw new Error('An output path or - is required when reading stdin');
      const dot = input.lastIndexOf('.');
      output = (dot > input.lastIndexOf('/') + 1 ? input.slice(0, dot) : input) + '.' + format;
    }
  }
  return { action, input, output, format, root: root ?? dirname(input), stdin, inputs, fontPaths, one,
    ...(field === undefined ? {} : { field }), ...(action === 'query' ? { selector: files[1]! } : {}) };
}
