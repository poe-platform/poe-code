import { unzipSync } from 'fflate';
import { mkdirFusePath, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';

/** Keep the CLI writer, but bypass its unsupported POSIX ZIP extraction. */
export function chunkedHtmlOutput(args: readonly string[]) {
  let format: string | undefined, output: string | undefined, outputIndex = -1;
  let outputPrefix = '';
  for (let index = 0; index < args.length && args[index] !== '--'; index++) {
    const argument = args[index]!;
    if (['-h', '--help', '-v', '--version', '--dump-args'].includes(argument)
      || argument.startsWith('--list-') || argument.startsWith('--print-')) return;
    const writer = /^(--to=|--write=|-t|-w)(.+)$/.exec(argument);
    const destination = /^(--output=|-o)(.+)$/.exec(argument);
    if (['-d', '--defaults'].includes(argument) || /^(--defaults=|-d).+/.test(argument)) {
      // Defaults can replace either setting; only adapt explicit overrides.
      format = output = undefined;
      if (['-d', '--defaults'].includes(argument)) index++;
    } else if (['-t', '-w', '--to', '--write'].includes(argument)) format = args[++index];
    else if (writer) format = writer[2];
    else if (['-o', '--output'].includes(argument)) {
      outputIndex = ++index; output = args[index]; outputPrefix = '';
    } else if (destination) {
      outputIndex = index; output = destination[2]; outputPrefix = destination[1]!;
    }
  }
  if (format !== 'chunkedhtml' || !output || output === '-' || output.split('/').at(-1)!.includes('.')) return;
  const converted = [...args];
  converted[outputIndex] = outputPrefix + '-';
  // Pandoc normally supplies this template variable from the output filename.
  const separator = converted.indexOf('--');
  converted.splice(separator < 0 ? converted.length : separator, 0, '--variable', `outputfile=${output}`);
  return { args: converted, path: output };
}

export async function extractChunkedHtml(parts: Uint8Array[], path: string, context: CommandContext,
  signal: AbortSignal, maxEntries: number, charge: (bytes: number) => void) {
  const releases: (() => void)[] = [];
  const reserve = (bytes: number) => {
    const release = context.memoryBudget?.reserve(bytes);
    if (release) releases.push(release);
  };
  try {
    signal.throwIfAborted();
    const destination = (path.startsWith('/') ? path : `${context.cwd}/${path}`).replace(/\/+$/, '') || '/';
    let exists = false;
    try { exists = (await statFusePath(context.fs, destination, { signal })).type === 'directory'; }
    catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error; }
    if (exists) throw new Error(`Output directory '${path}' already exists.`);
    const size = parts.reduce((total, part) => total + part.length, 0);
    reserve(size);
    const archive = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { archive.set(part, offset); offset += part.length; }
    let entries = 0;
    const files = unzipSync(archive, { filter(file) {
      signal.throwIfAborted();
      context.checkBudget?.();
      if (++entries > maxEntries) throw new Error('Pandoc directory entry limit exceeded');
      if (file.name.startsWith('/') || file.name.split('/').includes('..')) throw new Error('Unsafe Pandoc archive path');
      charge(file.originalSize);
      reserve(file.originalSize);
      return true;
    } });
    const parent = destination.slice(0, destination.lastIndexOf('/')) || '/';
    await mkdirFusePath(context.fs, parent, { recursive: true, signal });
    await mkdirFusePath(context.fs, destination, { signal });
    for (const [name, bytes] of Object.entries(files)) {
      signal.throwIfAborted();
      context.checkBudget?.();
      const target = `${destination}/${name}`;
      if (name.endsWith('/')) await mkdirFusePath(context.fs, target, { recursive: true, signal });
      else {
        await mkdirFusePath(context.fs, target.slice(0, target.lastIndexOf('/')), { recursive: true, signal });
        await writeFileOutputCounted(context, bytes, async () => {
          await writeFuseFile(context.fs, target, bytes, { signal });
          return bytes.length;
        });
      }
    }
  } finally { for (const release of releases) release(); }
}
