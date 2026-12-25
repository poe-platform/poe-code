// Keep CPython's task, timer and cancellation machinery without a socket-based
// wakeup pipe. Guest thread notifications use the interpreter's bounded locks.
export const defaultPythonAsyncio = `
import sys
_path = sys.path
sys.path = [sys.base_prefix + '/lib/python%d%d.zip' % sys.version_info[:2]]
try:
 import asyncio
finally:
 sys.path = _path
import threading

class _TimerSelector:
 def __init__(self):
  self.ready = threading.Event()

 def select(self, timeout=None):
  self.ready.wait(timeout)
  self.ready.clear()
  return []

class _EventLoop(asyncio.BaseEventLoop):
 def __init__(self):
  super().__init__()
  self._selector = _TimerSelector()

 def _process_events(self, events):
  pass

 def _write_to_self(self):
  self._selector.ready.set()

class _EventLoopPolicy(asyncio.DefaultEventLoopPolicy):
 _loop_factory = _EventLoop

asyncio.set_event_loop_policy(_EventLoopPolicy())
`;
