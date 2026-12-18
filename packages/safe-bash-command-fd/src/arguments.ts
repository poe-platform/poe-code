import { FdUsageError } from './errors.js';
import { fdTemplate } from './templates.js';
export interface FdArguments {
  patterns: string[]; roots: string[]; mode: 'regex' | 'glob' | 'fixed'; caseMode: 'smart' | 'sensitive' | 'insensitive';
  showErrors: boolean; prune: boolean; ignoreFiles: string[]; hidden: boolean; ignore: boolean; ignoreVcs: boolean; ignoreGlobal: boolean; requireGit: boolean; ignoreParent: boolean; follow: boolean;
  color: 'always' | 'auto' | 'never'; hyperlink: 'always' | 'auto' | 'never';
  fullPath: boolean; absolute: boolean; print0: boolean; quiet: boolean; details: boolean;
  minDepth: number; maxDepth: number; maxResults: number; extensions: string[]; types: string[]; excludes: string[];
  owner: string | undefined; oneFileSystem: boolean;
  sizes: string[]; within: string | undefined; before: string | undefined; format: string | undefined;
  baseDirectory: string | undefined; pathSeparator: string | undefined; stripCwdPrefix: boolean; exec: string[][]; batch: boolean; batchSize: number; threads: number; help: boolean; version: boolean;
}
const aliases: Record<string, string> = { o:'owner', c:'color', C:'base-directory', H:'hidden', I:'no-ignore', u:'unrestricted', L:'follow', g:'glob', F:'fixed-strings', s:'case-sensitive', i:'ignore-case', p:'full-path', a:'absolute-path', '0':'print0', q:'quiet', l:'list-details', d:'max-depth', e:'extension', t:'type', E:'exclude', S:'size', '1':'one', h:'help', V:'version', x:'exec', X:'exec-batch', j:'threads' };
const longAliases: Record<string, string> = { literal:'fixed-strings', dereference:'follow', maxdepth:'max-depth', 'change-newer-than':'changed-within', newer:'changed-within', 'changed-after':'changed-within', 'change-older-than':'changed-before', older:'changed-before', mount:'one-file-system', xdev:'one-file-system' };
const values = new Set(['owner','threads','batch-size','search-path','ignore-file','path-separator','and','extension','type','exclude','max-depth','min-depth','exact-depth','max-results','size','changed-within','changed-before','format','color','base-directory']);
export function parseFdArguments(argv: readonly string[]): FdArguments {
  const a: FdArguments = { owner:undefined, oneFileSystem:false, patterns:[], roots:[], showErrors:false, prune:false, ignoreFiles:[], mode:'regex', caseMode:'smart', hidden:false, ignore:true, ignoreVcs:true, ignoreGlobal:true, requireGit:true, ignoreParent:true, follow:false, fullPath:false, absolute:false, print0:false, quiet:false, details:false, minDepth:1, maxDepth:Infinity, maxResults:Infinity, extensions:[], types:[], excludes:[], sizes:[], within:undefined, before:undefined, format:undefined, baseDirectory:undefined, pathSeparator:undefined, stripCwdPrefix:false, color:'auto', hyperlink:'never', exec:[], batch:false, batchSize:0, threads:globalThis.navigator?.hardwareConcurrency ?? 2, help:false, version:false };
  let stripCwd: 'always' | 'auto' | 'never' = 'auto';
  let exactDepthSet = false; let depthRangeSet = false;
  const operands: string[] = []; let ended = false; let unrestricted = 0; let batchSizeSet = false; let resultLimitSet = false;
  const number = (value: string): number => { if (!value || [...value].some(c => c < '0' || c > '9') || !Number.isSafeInteger(Number(value))) throw new FdUsageError(`invalid count '${value}'`); return Number(value); };
  for (let i=0;i<argv.length;i++) {
    const arg=argv[i]!;
    if (ended || !arg.startsWith('-') || arg === '-') { operands.push(arg); continue; }
    if (arg === '--') { ended=true; continue; }
    const long=arg.startsWith('--'); const eq=arg.indexOf('=');
    const flags=long ? [eq < 0 ? arg.slice(2) : arg.slice(2,eq)] : [...arg.slice(1)];
    for (let j=0;j<flags.length;j++) {
      const flag=long ? longAliases[flags[j]!] ?? flags[j]! : aliases[flags[j]!] ?? flags[j]!;
      if (flag==='exec' || flag==='exec-batch') {
        if (a.exec.length && a.batch !== (flag==='exec-batch')) throw new FdUsageError('execution modes cannot be combined');
        a.batch=flag==='exec-batch';
        const command: string[] = [];
        if (long && eq>=0) command.push(arg.slice(eq+1));
        else if (!long && j+1<flags.length) command.push(arg.slice(j+2));
        while (++i<argv.length && argv[i]!==';') command.push(argv[i]!);
        if (!command.length || !command[0]) throw new FdUsageError('execution command is required');
        a.exec.push(command);
        break;
      }
      let value='';
      if (flag==='hyperlink' || flag==='hyper' || flag==='strip-cwd-prefix') {
        value=eq>=0 ? arg.slice(eq+1) : flag==='strip-cwd-prefix' ? 'always' : 'auto';
      } else if (values.has(flag)) {
        if (long && eq>=0) value=arg.slice(eq+1);
        else if (!long && j+1<flags.length) { value=arg.slice(j+2); j=flags.length; }
        else { value=argv[++i] ?? ''; if (i >= argv.length || (!value && flag !== 'path-separator')) throw new FdUsageError(`option --${flag} requires a value`); }
      } else if (long && eq>=0) throw new FdUsageError(`option --${flag} does not take a value`);
      switch(flag) {
        case 'threads':
          a.threads=number(value);
          if (a.threads===0) throw new FdUsageError('--threads must be greater than zero');
          break;
        case 'batch-size': a.batchSize=number(value); batchSizeSet=true; break;
        case 'search-path': a.roots.push(value); break;
        case 'ignore-file': a.ignoreFiles.push(value); break;
        case 'show-errors': a.showErrors=true; break;
        case 'prune': a.prune=true; break;
        case 'hidden': a.hidden=true; break;
        case 'no-hidden': a.hidden=false; unrestricted=0; break;
        case 'ignore': a.ignore=true; unrestricted=0; break;
        case 'no-ignore': a.ignore=false; break;
        case 'require-git': a.requireGit=true; break;
        case 'no-require-git': a.requireGit=false; break;
        case 'ignore-vcs': a.ignoreVcs=true; break;
        case 'no-ignore-vcs': a.ignoreVcs=false; break;
        case 'no-global-ignore-file': a.ignoreGlobal=false; break;
        case 'no-ignore-parent': a.ignoreParent=false; break;
        case 'unrestricted': unrestricted++; break;
        case 'no-follow': a.follow=false; break;
        case 'one-file-system': a.oneFileSystem=true; break;
        case 'regex': a.mode='regex'; break;
        case 'follow': a.follow=true; break;
        case 'glob':
          if (a.mode==='fixed') throw new FdUsageError('--glob and --fixed-strings cannot be combined');
          a.mode='glob'; break;
        case 'fixed-strings':
          if (a.mode==='glob') throw new FdUsageError('--glob and --fixed-strings cannot be combined');
          a.mode='fixed'; break;
        case 'case-sensitive': a.caseMode='sensitive'; break;
        case 'ignore-case': a.caseMode='insensitive'; break;
        case 'full-path': a.fullPath=true; break;
        case 'base-directory': a.baseDirectory=value; break;
        case 'path-separator': a.pathSeparator=value; break;
        case 'strip-cwd-prefix':
          if (value!=='always' && value!=='auto' && value!=='never') throw new FdUsageError('invalid strip-cwd-prefix mode');
          stripCwd=value; break;
        case 'relative-path': a.absolute=false; break;
        case 'absolute-path': a.absolute=true; break;
        case 'print0': a.print0=true; break;
        case 'quiet': case 'has-results': a.quiet=true; break;
        case 'list-details': a.details=true; break;
        case 'one': a.maxResults=1; resultLimitSet=true; break;
        case 'max-depth': a.maxDepth=number(value); depthRangeSet=true; break;
        case 'min-depth': a.minDepth=number(value); depthRangeSet=true; break;
        case 'exact-depth': a.minDepth=a.maxDepth=number(value); exactDepthSet=true; break;
        case 'max-results':
          a.maxResults=number(value) || Infinity;
          resultLimitSet=true;
          break;
        case 'and': a.patterns.push(value); break;
        case 'extension': {
          let start = 0;
          while (value[start] === '.') start++;
          a.extensions.push(value.slice(start));
          break;
        }
        case 'type': {
          const type=({b:'block', 'block-device':'block', c:'character', 'char-device':'character', s:'socket', socket:'socket', p:'fifo', pipe:'fifo', f:'file',file:'file',d:'directory',dir:'directory',directory:'directory',l:'symlink',symlink:'symlink',x:'executable',executable:'executable',e:'empty',empty:'empty'} as Record<string,string>)[value];
          if (!type) throw new FdUsageError(`invalid file type '${value}'`); a.types.push(type); break;
        }
        case 'exclude': a.excludes.push(value); break;
        case 'owner': a.owner=value; break;
        case 'size': a.sizes.push(value); break;
        case 'changed-within': a.within=value; break;
        case 'changed-before': a.before=value; break;
        case 'format': a.format=value; break;
        case 'help': a.help=true; break;
        case 'version': a.version=true; break;
        case 'color': case 'hyperlink': case 'hyper':
          if (value!=='always' && value!=='auto' && value!=='never') throw new FdUsageError(`invalid ${flag} mode`);
          if (flag==='color') a.color=value; else a.hyperlink=value;
          break;
        default: throw new FdUsageError(`unrecognized option '--${flag}'`);
      }
    }
  }
  if (exactDepthSet && depthRangeSet) throw new FdUsageError('--exact-depth cannot be combined with --min-depth or --max-depth');
  if (a.prune && (a.sizes.length || exactDepthSet)) throw new FdUsageError('--prune cannot be combined with --size or --exact-depth');
  if (a.types.includes('empty') && !a.types.some(type => type === 'file' || type === 'directory' || type === 'executable')) {
    a.types.push('file', 'directory');
  }
  if (unrestricted) { a.hidden ||= unrestricted >= 2; a.ignore=false; }
  a.patterns.unshift(operands.shift() ?? '');
  if (a.roots.length && operands.length) throw new FdUsageError('search-path cannot be combined with positional roots');
  if (!a.roots.length) a.roots=operands.length ? operands : ['.'];
  if (a.caseMode==='smart') a.caseMode=a.patterns.some(pattern=>[...pattern].some(c=>c.toUpperCase()===c && c.toLowerCase()!==c)) ? 'sensitive' : 'insensitive';
  if ((a.exec.length || a.details) && (a.quiet || resultLimitSet)) throw new FdUsageError('execution cannot be combined with quiet or result limits');
  if (a.exec.length && (a.format!==undefined || a.details)) throw new FdUsageError('execution cannot be combined with formatting');
  if (a.details && (a.format!==undefined || a.print0 || a.absolute)) throw new FdUsageError('--list-details cannot be combined with --format, --print0 or --absolute-path');
  if (batchSizeSet && !a.batch) throw new FdUsageError('--batch-size requires --exec-batch');
  if (a.batch) for (const command of a.exec) {
    if (command.reduce((count,token)=>count+fdTemplate(token).count,0)>1) throw new FdUsageError('batch execution accepts only one placeholder');
    if (fdTemplate(command[0]!).count) throw new FdUsageError('batch execution requires a fixed command');
  }
  a.stripCwdPrefix=stripCwd==='always' || (stripCwd==='auto' && !a.exec.length && !a.print0 && !a.details);
  return a;
}
