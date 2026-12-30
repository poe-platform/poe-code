/** Virtual child-process APIs executed inside the guest. */
export const childProcessSource = String.raw`
const childResult = (command, args, options = {}) => {
  for (const key of Object.keys(options)) if (!['encoding','input','cwd','env'].includes(key)) throw new Error('Unsupported child_process option: ' + key);
  const enc = options.encoding === 'buffer' ? undefined : encoding(options.encoding);
  let input = options.input;
  if (input === undefined) input = [];
  else if (typeof input === 'string') input = Array.from(Buffer.from(input, enc));
  else if (ArrayBuffer.isView(input)) input = Array.from(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  else throw new TypeError('Child input must be a string or ArrayBuffer view');
  const env = options.env === undefined ? process.env : options.env;
  if (env === null || typeof env !== 'object' || Array.isArray(env)) throw new TypeError('Child environment must be an object');
  const environment = Object.fromEntries(Object.entries(env).filter(([,value]) => value !== undefined).map(([key,value]) => [key,String(value)]));
  const result = call('exec', command, args, input, options.cwd === undefined ? process.cwd() : options.cwd, environment);
  const output = result.output.map(bytes => { const data = Buffer.from(bytes); return enc ? data.toString(enc) : data; });
  const [stdout, stderr] = output;
  if (stderr.length) process.stderr.write(stderr);
  if (result.launchFailure) throw Object.assign(new Error('spawnSync ' + command + ' ENOENT'), {code:'ENOENT', errno:-2, syscall:'spawnSync ' + command, path:command, spawnargs:args, status:null, signal:null, stdout, stderr, output:[null, stdout, stderr]});
  if (result.status !== 0) throw Object.assign(new Error('Command failed: ' + command), {status: result.status, signal: null, stdout, stderr, output: [null, stdout, stderr]});
  return stdout;
};
Object.assign(child, {
  execSync(command, options) { return childResult('sh', ['-c', command], options); },
  execFileSync(command, args = [], options) { if (!Array.isArray(args)) { options = args; args = []; } return childResult(command, args, options); },
});
const children = new Map();
const childOptions = (command, args, options) => {
  if (typeof command !== 'string' || !command || command.includes('\0')) throw new TypeError('Expected command');
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new TypeError('Expected string argv');
  if (options === null || typeof options !== 'object') throw new TypeError('Expected child options');
  for (const key of Object.keys(options)) if (!['cwd','env','encoding','shell','stdio','timeout','killSignal','maxBuffer','signal'].includes(key)) throw new Error('Unsupported child_process option: ' + key);
  const env = options.env === undefined ? process.env : options.env;
  if (env === null || typeof env !== 'object' || Array.isArray(env)) throw new TypeError('Expected child environment');
  const environment = Object.fromEntries(Object.entries(env).filter(([,value]) => value !== undefined).map(([key,value]) => [key,String(value)]));
  const stdio = options.stdio ?? 'pipe';
  const streams = Array.isArray(stdio) ? [0,1,2].map(i => stdio[i] ?? 'pipe') : [stdio,stdio,stdio];
  if (streams.some(mode => !['pipe','ignore','inherit'].includes(mode))) throw new TypeError('Unsupported child stdio');
  if (options.timeout !== undefined && (!Number.isInteger(options.timeout) || options.timeout < 0)) throw new RangeError('Invalid child timeout');
  if (options.maxBuffer !== undefined && (typeof options.maxBuffer !== 'number' || options.maxBuffer < 0)) throw new RangeError('Invalid maxBuffer');
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new TypeError('Expected AbortSignal');
  if (options.shell !== undefined && typeof options.shell !== 'boolean' && typeof options.shell !== 'string') throw new TypeError('Invalid shell');
  if (options.shell) { args = ['-c', [command,...args].join(' ')]; command = typeof options.shell === 'string' ? options.shell : 'sh'; }
  const killSignal = options.killSignal ?? 'SIGTERM';
  if (!['SIGTERM','SIGKILL','SIGINT'].includes(killSignal)) throw new TypeError('Unsupported virtual child signal');
  return {command,args,cwd:options.cwd ?? process.cwd(),env:environment,stdio:streams,timeout:options.timeout ?? 0,killSignal};
};
class ChildProcess extends builtins.events.EventEmitter {
  constructor(command, args, options) {
    super();
    const request = childOptions(command, args, options);
    this.spawnfile = request.command; this.spawnargs = [request.command,...request.args];
    this.exitCode = null; this.signalCode = null; this.killed = false;
    this.id = call('childStart', request);
    children.set(this.id, this);
    this.stdin = request.stdio[0] === 'pipe' ? new builtins.stream.Writable({
      write: (chunk, enc, done) => { try { call('childInput', this.id, Array.from(chunk)); done(); } catch(error) { done(error); } },
      final: done => { try { call('childInput', this.id, null); done(); } catch(error) { done(error); } },
      destroy: (error, done) => { call('childInput', this.id, null); done(error); },
    }) : null;
    this.stdout = request.stdio[1] === 'pipe' ? new builtins.stream.Readable({read(){}}) : null;
    this.stderr = request.stdio[2] === 'pipe' ? new builtins.stream.Readable({read(){}}) : null;
    this.stdio = [this.stdin,this.stdout,this.stderr];
    if (options.signal) {
      const abort = () => {
        this.kill(request.killSignal);
        this.emit('error', abortTimerError(options.signal));
      };
      if (options.signal.aborted) process.nextTick(abort);
      else options.signal.addEventListener('abort', abort, {once:true});
      this.once('close', () => options.signal.removeEventListener('abort', abort));
    }
  }
  kill(signal = 'SIGTERM') {
    if (!['SIGTERM','SIGKILL','SIGINT'].includes(signal)) throw new TypeError('Unsupported virtual child signal');
    const killed = call('childKill', this.id, signal);
    if (killed) this.killed = true;
    return killed;
  }
}
const deliverChildEvents = () => {
  for (const event of call('childPoll')) {
    const child = children.get(event.id);
    if (!child) continue;
    if (event.type === 'spawn') child.emit('spawn');
    else if (event.type === 'stdout' || event.type === 'stderr') child[event.type]?.push(Buffer.from(event.bytes));
    else {
      children.delete(event.id);
      child.exitCode = event.code; child.signalCode = event.signal;
      child.stdin?.destroy();
      if (event.error) child.emit('error', Object.assign(new Error(event.error.message), {code:event.error.code}));
      else child.emit('exit', event.code, event.signal);
      let pending = 0;
      const close = () => { if (--pending === 0) child.emit('close', event.code, event.signal); };
      for (const stream of [child.stdout,child.stderr]) if (stream && !stream.destroyed) {
        pending++;
        stream.once('end', close);
        stream.push(null);
        stream.resume();
      }
      if (!pending) process.nextTick(() => child.emit('close', event.code, event.signal));
    }
  }
};
globalThis.__childEvents(() => runCallback(deliverChildEvents, []));
delete globalThis.__childEvents;
child.ChildProcess = ChildProcess;
child.spawn = (command, args = [], options = {}) => {
  if (!Array.isArray(args)) { options = args; args = []; }
  return new ChildProcess(command, args, options);
};
child.execFile = (command, args, options, callback) => {
  if (!Array.isArray(args)) { callback = options; options = args; args = []; }
  if (typeof options === 'function') { callback = options; options = {}; }
  options ??= {};
  if (callback !== undefined && typeof callback !== 'function') throw new TypeError('Expected callback');
  const enc = options.encoding === 'buffer' ? undefined : encoding(options.encoding ?? 'utf8');
  const child = new ChildProcess(command, args, {...options,stdio:'pipe'});
  const chunks = [[],[]], totals = [0,0];
  let failure;
  for (const [index,stream] of [child.stdout,child.stderr].entries()) stream.on('data', chunk => {
    const remaining = (options.maxBuffer ?? 1024 * 1024) - totals[index];
    if (chunk.length > remaining && !failure) {
      failure = Object.assign(new RangeError('child output exceeded maxBuffer'), {code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'});
      child.kill(options.killSignal);
    }
    const kept = chunk.subarray(0, Math.max(0, remaining));
    chunks[index].push(kept); totals[index] += kept.length;
  });
  child.on('error', error => { failure ??= error; });
  child.on('close', (code, signal) => {
    const [stdout,stderr] = chunks.map(parts => { const bytes = Buffer.concat(parts); return enc ? bytes.toString(enc) : bytes; });
    if (!failure && (code !== 0 || signal)) failure = Object.assign(new Error('Command failed: ' + command), {code,signal,killed:child.killed,cmd:[command,...args].join(' ')});
    if (failure) Object.assign(failure, {stdout,stderr});
    callback?.(failure ?? null, stdout, stderr);
  });
  return child;
};
child.exec = (command, options, callback) => {
  if (typeof options === 'function') { callback = options; options = {}; }
  return child.execFile(command, [], {...options,shell:options?.shell || true}, callback);
};
`;
