const server = require('react-dom/server.edge');
const { Readable } = require('node:stream');

function renderToPipeableStream(children, options = {}) {
  const controller = new AbortController();
  const ready = server.renderToReadableStream(children, { ...options, signal: controller.signal });
  let hasPiped = false;
  ready.then(stream => {
    stream.allReady.then(() => options.onAllReady?.(), () => {});
    options.onShellReady?.();
  }, error => options.onShellError?.(error));
  return {
    pipe(destination) {
      if (hasPiped) throw new Error('React currently only supports piping to one writable stream.');
      hasPiped = true;
      let readable;
      destination.on('error', () => controller.abort(new Error('The destination stream errored while writing data.')));
      destination.on('close', () => {
        controller.abort(new Error('The destination stream closed early.'));
        readable?.destroy();
      });
      ready.then(stream => {
        readable = Readable.from(stream, { objectMode: false });
        readable.on('error', error => destination.destroy(error));
        if (destination.destroyed) readable.destroy();
        else readable.pipe(destination);
      }, error => destination.destroy(error));
      return destination;
    },
    abort(reason) { controller.abort(reason); },
  };
}

module.exports = { ...server, renderToPipeableStream };
