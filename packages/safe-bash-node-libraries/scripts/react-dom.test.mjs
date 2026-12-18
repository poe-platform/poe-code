import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { PassThrough } from 'node:stream';
import { reactDom } from '../dist/index.js';

const require = createRequire(import.meta.url);
const modules = new Map();
for (const name of ['react', 'react-dom/server']) {
  const payload = await reactDom[name]();
  const module = { exports: {} };
  runInThisContext('(function(require,module,exports){' + payload.source + '\n})')(
    name => modules.get(name) ?? require(name), module, module.exports,
  );
  modules.set(name, module.exports);
}
const React = modules.get('react');
const server = modules.get('react-dom/server');

test('the React server bundle pipes escaped Unicode markup and preserves Web Streams', async () => {
  const element = React.createElement('h1', null, 'café & <tag> 😀');
  const destination = new PassThrough({ highWaterMark: 1 });
  const events = [];
  const rendering = server.renderToPipeableStream(element, {
    onShellReady() { events.push('shell'); rendering.pipe(destination); },
    onAllReady() { events.push('all'); },
  });
  let html = '';
  for await (const chunk of destination) html += chunk.toString();
  assert.equal(html, '<h1>café &amp; &lt;tag&gt; 😀</h1>');
  assert.deepEqual(events, ['shell', 'all']);
  assert.throws(() => rendering.pipe(new PassThrough()), /one writable stream/);
  const web = await server.renderToReadableStream(element);
  assert.equal(await new Response(web).text(), html);
});

test('a shell failure reaches both callbacks and the early pipe destination', async () => {
  const reason = new Error('component failed');
  const events = [];
  function Broken() { throw reason; }
  const destination = new PassThrough();
  const rendering = server.renderToPipeableStream(React.createElement(Broken), {
    onError(error) { assert.equal(error, reason); events.push('error'); },
    onShellError(error) { assert.equal(error, reason); events.push('shell-error'); },
    onShellReady() { assert.fail('failed shell became ready'); },
  });
  rendering.pipe(destination);
  await assert.rejects(async () => { for await (const chunk of destination) assert.fail(chunk); }, error => error === reason);
  assert.deepEqual(events, ['error', 'shell-error']);
  assert.ok(destination.destroyed);
});

test('aborting a suspended pipe completes its fallback with the supplied reason', async () => {
  const reason = new Error('stop suspended render');
  const pending = new Promise(() => {});
  function Pending() { return React.use(pending); }
  const destination = new PassThrough();
  let observed, allReady = false;
  const rendering = server.renderToPipeableStream(React.createElement('div', null, React.createElement(React.Suspense,
    { fallback: React.createElement('i', null, 'fallback') }, React.createElement(Pending))), {
    onShellReady() { rendering.pipe(destination); rendering.abort(reason); },
    onAllReady() { allReady = true; },
    onError(error) { observed = error; return 'cancelled-render'; },
  });
  let html = '';
  for await (const chunk of destination) html += chunk.toString();
  assert.equal(observed, reason);
  assert.ok(allReady);
  assert.match(html, /<i>fallback<\/i>/);
  assert.match(html, /cancelled-render/);
});

test('closing the destination cancels suspended rendering', async () => {
  const pending = new Promise(() => {});
  function Pending() { return React.use(pending); }
  const destination = new PassThrough();
  let observed;
  let finished;
  const completion = new Promise(resolve => { finished = resolve; });
  const rendering = server.renderToPipeableStream(React.createElement('div', null, React.createElement(React.Suspense,
    { fallback: React.createElement('i', null, 'fallback') }, React.createElement(Pending))), {
    onShellReady() { rendering.pipe(destination); },
    onAllReady() { finished(); },
    onError(error) { observed = error; },
  });
  destination.once('data', () => destination.destroy());
  await completion;
  assert.equal(observed.message, 'The destination stream closed early.');
  assert.ok(destination.destroyed);
});
