const assert = require('node:assert/strict');

// Native Node 22/24 keep overwritten stacks hidden, but deletion followed by
// assignment creates an ordinary enumerable property. Stack text is engine-specific.
for (const Type of [Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError, AggregateError]) {
  assert.equal(Object.getPrototypeOf(Type), Type === Error ? Function.prototype : Error);
  for (const withCause of [false, true]) {
    for (const mode of ['replace', 'assign', 'initial', 'read', 'delete-replace', 'define', 'enumerable']) {
      const cause = { source: true }, inner = new Error('inner');
      const args = Type === AggregateError ? [[inner], 'message'] : ['message'];
      if (withCause) args.push({ cause });
      const error = new Type(...args);
      assert.equal(error instanceof Type, true);
      assert.equal(error instanceof Error, true);
      assert.equal(Object.getPrototypeOf(error), Type.prototype);
      assert.equal(error.constructor, Type);
      assert.equal(error.name, Type.name);
      assert.equal(error.message, 'message');
      assert.equal(error.cause, withCause ? cause : undefined);
      if (Type === AggregateError) assert.deepEqual(error.errors, [inner]);
      if (mode === 'read') assert.equal(typeof error.stack, 'string');
      if (mode === 'replace') error.stack = 'stable';
      if (mode === 'assign') Object.assign(error, { stack: 'stable' });
      if (mode === 'delete-replace') {
        assert.equal(delete error.stack, true);
        assert.equal(Object.hasOwn(error, 'stack'), false);
        error.stack = 'stable';
      }
      if (mode === 'define' || mode === 'enumerable') {
        Object.defineProperty(error, 'stack', { value: 'stable', enumerable: mode === 'enumerable' });
      }
      const enumerable = mode === 'delete-replace' || mode === 'enumerable';
      assert.deepEqual(Object.keys(error), enumerable ? ['stack'] : [], Type.name + '/' + mode);
      assert.equal(JSON.stringify(error), enumerable ? '{"stack":"stable"}' : '{}');
      assert.equal(typeof error.stack, 'string');
      if (mode !== 'initial' && mode !== 'read') assert.equal(error.stack, 'stable');
      assert.equal(Object.getOwnPropertyDescriptor(error, 'stack').configurable, true);
    }
  }
  const args = Type === AggregateError ? [[], 'called'] : ['called'];
  const called = Type(...args);
  called.stack = 'stable';
  assert.equal(called instanceof Type, true);
  assert.deepEqual(Object.keys(called), []);
  class Derived extends Type {}
  const derived = new Derived(...args);
  derived.stack = 'stable';
  assert.equal(derived instanceof Derived, true);
  assert.equal(derived instanceof Type, true);
  assert.equal(derived.constructor, Derived);
  assert.equal(derived.message, 'called');
  assert.deepEqual(Object.keys(derived), []);
  class CustomStack extends Type {
    get stack() { throw new Error('inherited stack getter must stay hidden'); }
  }
  assert.equal(typeof new CustomStack(...args).stack, 'string');
}
console.log('ok');
