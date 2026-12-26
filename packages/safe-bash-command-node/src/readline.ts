/** Nonterminal line processing stays inside the guest with its streams and decoder. */
export const readlineSource = String.raw`
function ReadlineInterface(options) {
  if (!(this instanceof ReadlineInterface)) return new ReadlineInterface(options);
  const {input, output, terminal = !!output?.isTTY, crlfDelay = 100} = options;
  if (terminal) throw new TypeError('Terminal readline is not supported');
  builtins.events.EventEmitter.call(this);
  this.input = input; this.output = output; this.terminal = false;
  this.crlfDelay = Math.max(100, crlfDelay);
  const decoder = new builtins.string_decoder.StringDecoder('utf8');
  let pending = '', carriageReturn;
  const consume = text => {
    if (carriageReturn !== undefined) {
      if (text[0] === '\n' && Date.now() - carriageReturn <= this.crlfDelay) text = text.slice(1);
      carriageReturn = undefined;
    }
    if (!text.length) return;
    const endings = /\r\n|[\r\n]/g;
    let start = 0, match;
    while ((match = endings.exec(text))) {
      const line = pending + text.slice(start, match.index);
      pending = ''; start = match.index + match[0].length;
      if (match[0] === '\r' && start === text.length) carriageReturn = Date.now();
      this.emit('line', line);
      if (this.closed) return;
    }
    pending += text.slice(start);
  };
  const onData = chunk => consume(typeof chunk === 'string' ? chunk : decoder.write(chunk));
  const onEnd = () => {
    if (pending.length && !this.closed) this.emit('line', pending);
    this.close();
  };
  const onError = error => this.emit('error', error);
  this.once('close', () => {
    input.removeListener('data', onData);
    input.removeListener('end', onEnd);
    input.removeListener('error', onError);
    pending = '';
  });
  input.on('error', onError);
  input.on('data', onData);
  input.on('end', onEnd);
  input.resume();
}
Object.setPrototypeOf(ReadlineInterface.prototype, builtins.events.EventEmitter.prototype);
Object.setPrototypeOf(ReadlineInterface, builtins.events.EventEmitter);
Object.assign(ReadlineInterface.prototype, {
  close() {
    if (!this.closed) { this.pause(); this.closed = true; this.emit('close'); }
  },
  pause() {
    if (!this.paused) { this.input.pause(); this.paused = true; this.emit('pause'); }
    return this;
  },
  resume() {
    if (this.paused) { this.input.resume(); this.paused = false; this.emit('resume'); }
    return this;
  },
  [Symbol.asyncIterator]() {
    if (this._iterator) return this._iterator;
    const rl = this;
    const lines = new builtins.stream.Readable({
      objectMode: true, highWaterMark: 1024,
      read() { rl.resume(); },
      destroy(error, callback) {
        rl.removeListener('line', onLine); rl.removeListener('close', onClose);
        rl.close(); callback(error);
      }
    });
    const onLine = line => { if (!lines.push(line)) rl.pause(); };
    const onClose = () => lines.push(null);
    this.on('line', onLine); this.once('close', onClose);
    if (this.closed) onClose();
    this._iterator = lines[Symbol.asyncIterator]();
    return this._iterator;
  }
});
builtins.readline = {Interface: ReadlineInterface, createInterface: options => new ReadlineInterface(options)};
`;
