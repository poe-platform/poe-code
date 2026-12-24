//! Resumable Lua 5.3 bytecode execution. All threads share Runtime's heap and budget.
use crate::{Error, Frame, Function, Result, Runtime, Value, dump, first, numbers, syntax};

pub(crate) enum Thread {
    New(Value),
    Suspended {
        stack: Vec<Activation>,
        frames: Vec<Frame>,
        destination: (usize, i32),
    },
    Running,
    Dead,
}
pub(crate) struct Activation {
    function: usize,
    registers: Vec<usize>,
    args: Vec<Value>,
    pc: usize,
    top: usize,
    destination: (usize, i32),
}
enum Outcome {
    Return(Vec<Value>),
    Yield(Vec<Value>, (usize, i32)),
}
impl Runtime {
    pub fn run(&mut self, source: impl AsRef<[u8]>, path: &str) -> Result<Vec<Value>> {
        let mut body = syntax::parse(source.as_ref())?;
        let prototype = dump::compile(&mut body)?;
        let id = self.functions.len();
        self.functions.push(Function {
            prototype,
            captures: vec![self.environment_cell],
            source: path.into(),
        });
        self.call(Value::Function(id), Vec::new())
    }
    fn activation(
        &mut self,
        function: usize,
        args: Vec<Value>,
        destination: (usize, i32),
    ) -> Result<Activation> {
        self.tick()?;
        if self.frames.len() >= 200 {
            return Err(Error {
                fatal: true,
                ..Error::new("Lua call depth exceeded")
            });
        }
        let f = &self.functions[function];
        let parameters = f.prototype.parameters;
        let mut registers = Vec::new();
        for i in 0..f.prototype.registers {
            registers.push(self.cells.len());
            self.cells.push(if i < parameters {
                args.get(i).cloned().unwrap_or_default()
            } else {
                Value::Nil
            });
        }
        self.frames.push(Frame {
            source: Some(f.source.clone()),
            line: 1,
            tail: false,
        });
        Ok(Activation {
            function,
            top: registers.len(),
            registers,
            args,
            pc: 0,
            destination,
        })
    }
    pub fn call(&mut self, function: Value, mut args: Vec<Value>) -> Result<Vec<Value>> {
        self.tick()?;
        self.depth += 1;
        if self.depth > 200 {
            self.depth -= 1;
            return Err(Error {
                fatal: true,
                ..Error::new("Lua call depth exceeded")
            });
        }
        let base = self.frames.len();
        let result = (|| match function {
            Value::Function(id) => {
                let mut stack = vec![self.activation(id, args, (0, -1))?];
                match self.execute(&mut stack, false)? {
                    Outcome::Return(values) => Ok(values),
                    Outcome::Yield(..) => unreachable!(),
                }
            }
            Value::Native(name) => {
                self.frames.push(Frame {
                    source: None,
                    line: 1,
                    tail: false,
                });
                self.native(name, args)
            }
            _ => {
                let callback = self.meta(&function, "__call");
                if !matches!(callback, Value::Function(_) | Value::Native(_)) {
                    return Err(Error::unlocated("Expected Lua function"));
                }
                args.insert(0, function);
                self.call(callback, args)
            }
        })();
        self.frames.truncate(base);
        self.depth -= 1;
        result
    }
    pub(crate) fn resume(&mut self, id: usize, args: Vec<Value>) -> Result<Vec<Value>> {
        if matches!(self.threads[id], Thread::Running | Thread::Dead) {
            let message = if matches!(self.threads[id], Thread::Dead) {
                "cannot resume dead coroutine"
            } else {
                "cannot resume non-suspended coroutine"
            };
            return Ok(vec![Value::Bool(false), Value::String(message.into())]);
        }
        let state = std::mem::replace(&mut self.threads[id], Thread::Running);
        let base = self.frames.len();
        let mut stack = Vec::new();
        let result = (|| {
            match state {
                Thread::Running | Thread::Dead => unreachable!(),
                Thread::New(Value::Function(function)) => {
                    stack.push(self.activation(function, args, (0, -1))?)
                }
                Thread::New(Value::Native("coroutine.yield")) => {
                    return Ok(Outcome::Yield(args, (0, -1)));
                }
                Thread::New(function) => return self.call(function, args).map(Outcome::Return),
                Thread::Suspended {
                    stack: saved,
                    frames,
                    destination,
                } => {
                    if self.frames.len() + frames.len() > 200 {
                        return Err(Error {
                            fatal: true,
                            ..Error::new("Lua call depth exceeded")
                        });
                    }
                    stack = saved;
                    self.frames.extend(frames);
                    if let Some(frame) = stack.last_mut() {
                        self.deliver(frame, destination, args);
                    } else {
                        return Ok(Outcome::Return(args));
                    }
                }
            }
            self.execute(&mut stack, true)
        })();
        let frames = self.frames.split_off(base);
        match result {
            Ok(Outcome::Yield(mut values, destination)) => {
                self.threads[id] = Thread::Suspended {
                    stack,
                    frames,
                    destination,
                };
                values.insert(0, Value::Bool(true));
                Ok(values)
            }
            Ok(Outcome::Return(mut values)) => {
                self.threads[id] = Thread::Dead;
                values.insert(0, Value::Bool(true));
                Ok(values)
            }
            Err(error) => {
                self.threads[id] = Thread::Dead;
                if error.fatal {
                    Err(error)
                } else {
                    Ok(vec![
                        Value::Bool(false),
                        error
                            .script_value
                            .clone()
                            .unwrap_or_else(|| Value::String(error.to_string().into())),
                    ])
                }
            }
        }
    }
    fn register(&self, frame: &Activation, index: usize) -> Value {
        frame
            .registers
            .get(index)
            .map(|&cell| self.cells[cell].clone())
            .unwrap_or_default()
    }
    fn store(&mut self, frame: &mut Activation, index: usize, value: Value) {
        while frame.registers.len() <= index {
            frame.registers.push(self.cells.len());
            self.cells.push(Value::Nil);
        }
        self.cells[frame.registers[index]] = value;
        frame.top = frame.top.max(index + 1);
    }
    fn operand(&self, frame: &Activation, index: usize) -> Value {
        if index & 256 != 0 {
            self.functions[frame.function].prototype.constants[index & 255].clone()
        } else {
            self.register(frame, index)
        }
    }
    fn deliver(
        &mut self,
        frame: &mut Activation,
        (base, wanted): (usize, i32),
        values: Vec<Value>,
    ) {
        let count = if wanted < 0 {
            values.len()
        } else {
            wanted as usize
        };
        for i in 0..count {
            self.store(frame, base + i, values.get(i).cloned().unwrap_or_default());
        }
        frame.top = if wanted < 0 {
            base + count
        } else {
            self.functions[frame.function].prototype.registers
        };
    }
    fn execute(&mut self, stack: &mut Vec<Activation>, yieldable: bool) -> Result<Outcome> {
        loop {
            self.tick()?;
            let frame = stack.last().unwrap();
            let function = self.functions[frame.function].clone();
            let prototype = &function.prototype;
            let (code, line) = prototype.code[frame.pc];
            self.frames.last_mut().unwrap().line = line;
            let op = code & 63;
            let a = (code >> 6 & 255) as usize;
            let b = (code >> 23 & 511) as usize;
            let c = (code >> 14 & 511) as usize;
            let bx = (code >> 14) as usize;
            let sbx = bx as isize - 131071;
            let result = (|| -> Result<Option<Outcome>> {
                let frame = stack.last_mut().unwrap();
                frame.pc += 1;
                match op {
                    0 => {
                        let value = self.register(frame, b);
                        self.store(frame, a, value);
                    }
                    1 => self.store(frame, a, prototype.constants[bx].clone()),
                    2 => {
                        let extra = prototype.code[frame.pc].0 >> 6;
                        frame.pc += 1;
                        self.store(frame, a, prototype.constants[extra as usize].clone());
                    }
                    3 => {
                        self.store(frame, a, Value::Bool(b != 0));
                        if c != 0 {
                            frame.pc += 1;
                        }
                    }
                    4 => {
                        for i in a..=a + b {
                            self.store(frame, i, Value::Nil);
                        }
                    }
                    5 => self.store(frame, a, self.cells[function.captures[b]].clone()),
                    6 | 7 => {
                        let object = if op == 6 {
                            self.cells[function.captures[b]].clone()
                        } else {
                            self.register(frame, b)
                        };
                        let key = self.operand(frame, c);
                        let value = self.get(&object, &key)?;
                        self.store(frame, a, value);
                    }
                    8 | 10 => {
                        let object = if op == 8 {
                            self.cells[function.captures[a]].clone()
                        } else {
                            self.register(frame, a)
                        };
                        self.set(object, self.operand(frame, b), self.operand(frame, c))?;
                    }
                    9 => self.cells[function.captures[b]] = self.register(frame, a),
                    11 => {
                        let table = self.table();
                        self.store(frame, a, table);
                    }
                    12 => {
                        let object = self.register(frame, b);
                        let key = self.operand(frame, c);
                        self.store(frame, a + 1, object.clone());
                        let value = self.get(&object, &key)?;
                        self.store(frame, a, value);
                    }
                    13..=24 => {
                        let name = [
                            "+", "-", "*", "%", "^", "/", "//", "&", "|", "~", "<<", ">>",
                        ][(op - 13) as usize];
                        let value =
                            self.binary(name, self.operand(frame, b), self.operand(frame, c))?;
                        self.store(frame, a, value);
                    }
                    25 | 26 => {
                        let value = self.register(frame, b);
                        let result = match (&value, op) {
                            (Value::Integer(n), 25) => Ok(Value::Integer(n.wrapping_neg())),
                            (_, 25) => value.number().map(|n| Value::Number(-n)),
                            _ => value.integer().map(|n| Value::Integer(!n)),
                        };
                        let value = match result {
                            Ok(v) => v,
                            Err(e) => {
                                let method =
                                    self.meta(&value, if op == 25 { "__unm" } else { "__bnot" });
                                if method == Value::Nil {
                                    return Err(e);
                                }
                                first(self.call(method, vec![value.clone(), value])?)
                            }
                        };
                        self.store(frame, a, value);
                    }
                    27 => self.store(frame, a, Value::Bool(!self.register(frame, b).truth())),
                    28 => {
                        let value = self.register(frame, b);
                        let method = self.meta(&value, "__len");
                        let value = if matches!(value, Value::String(_)) || method == Value::Nil {
                            Value::Integer(self.length(&value)?)
                        } else {
                            first(self.call(method, vec![value.clone(), value])?)
                        };
                        self.store(frame, a, value);
                    }
                    29 => {
                        let mut value = self.register(frame, c);
                        for i in (b..c).rev() {
                            value = self.binary("..", self.register(frame, i), value)?;
                        }
                        self.store(frame, a, value);
                    }
                    30 => {
                        if a > 0 {
                            for i in a - 1..frame.registers.len() {
                                let value = self.register(frame, i);
                                frame.registers[i] = self.cells.len();
                                self.cells.push(value);
                            }
                        }
                        frame.pc = frame.pc.wrapping_add_signed(sbx);
                    }
                    31..=33 => {
                        let name = if op == 31 {
                            "=="
                        } else if op == 32 {
                            "<"
                        } else {
                            "<="
                        };
                        if self
                            .binary(name, self.operand(frame, b), self.operand(frame, c))?
                            .truth()
                            != (a != 0)
                        {
                            frame.pc += 1;
                        }
                    }
                    34 => {
                        if self.register(frame, a).truth() != (c != 0) {
                            frame.pc += 1;
                        }
                    }
                    35 => {
                        let value = self.register(frame, b);
                        if value.truth() != (c != 0) {
                            frame.pc += 1;
                        } else {
                            self.store(frame, a, value);
                        }
                    }
                    36 | 37 | 41 => {
                        let mut callee = self.register(frame, a);
                        let count = if op == 41 {
                            2
                        } else if b > 0 {
                            b - 1
                        } else {
                            frame.top - a - 1
                        };
                        let mut args = (0..count)
                            .map(|i| self.register(frame, a + 1 + i))
                            .collect::<Vec<_>>();
                        if !matches!(callee, Value::Function(_) | Value::Native(_)) {
                            let method = self.meta(&callee, "__call");
                            if !matches!(method, Value::Function(_) | Value::Native(_)) {
                                return Err(Error::unlocated("Expected Lua function"));
                            }
                            args.insert(0, callee);
                            callee = method;
                        }
                        let destination = if op == 41 {
                            (a + 3, c as i32)
                        } else {
                            (a, c as i32 - 1)
                        };
                        if let Value::Function(id) = callee {
                            let destination = if op == 37 {
                                let destination = frame.destination;
                                stack.pop();
                                self.frames.pop();
                                destination
                            } else {
                                destination
                            };
                            stack.push(self.activation(id, args, destination)?);
                        } else if callee == Value::Native("coroutine.yield") {
                            if !yieldable {
                                return Err(Error::unlocated(
                                    "attempt to yield from outside a coroutine",
                                ));
                            }
                            return Ok(Some(Outcome::Yield(args, destination)));
                        } else {
                            self.frames.last_mut().unwrap().tail = op == 37;
                            let result = self.call(callee, args);
                            self.frames.last_mut().unwrap().tail = false;
                            self.deliver(frame, destination, result?);
                        }
                    }
                    38 => {
                        let count = if b > 0 { b - 1 } else { frame.top - a };
                        let values = (0..count)
                            .map(|i| self.register(frame, a + i))
                            .collect::<Vec<_>>();
                        let destination = frame.destination;
                        stack.pop();
                        self.frames.pop();
                        if let Some(parent) = stack.last_mut() {
                            self.deliver(parent, destination, values);
                        } else {
                            return Ok(Some(Outcome::Return(values)));
                        }
                    }
                    39 => {
                        let initial = self.register(frame, a);
                        let step = self.register(frame, a + 2);
                        let limit = self.register(frame, a + 1);
                        let next = match (&initial, &step, &limit) {
                            (Value::Integer(n), Value::Integer(step), Value::Integer(limit)) => n
                                .checked_add(*step)
                                .filter(|n| {
                                    if *step > 0 {
                                        *n <= *limit
                                    } else {
                                        *n >= *limit
                                    }
                                })
                                .map(Value::Integer),
                            _ => {
                                let n = initial.number()? + step.number()?;
                                let bound = limit.number()?;
                                (if step.number()? > 0.0 {
                                    n <= bound
                                } else {
                                    n >= bound
                                })
                                .then_some(Value::Number(n))
                            }
                        };
                        if let Some(value) = next {
                            self.store(frame, a, value.clone());
                            self.store(frame, a + 3, value);
                            frame.pc = frame.pc.wrapping_add_signed(sbx);
                        }
                    }
                    40 => {
                        let initial = self.register(frame, a);
                        let step = self.register(frame, a + 2);
                        let limit = self.register(frame, a + 1);
                        if let (Value::Integer(start), Value::Integer(stride)) = (&initial, &step) {
                            let mut stop = false;
                            let end = match limit {
                                Value::Integer(n) => n,
                                _ => {
                                    let n = limit.number()?;
                                    let rounded = if *stride < 0 { n.ceil() } else { n.floor() };
                                    match numbers::integral(rounded) {
                                        Ok(n) => n,
                                        Err(_) => {
                                            stop = if n > 0.0 { *stride < 0 } else { *stride >= 0 };
                                            if n > 0.0 { i64::MAX } else { i64::MIN }
                                        }
                                    }
                                }
                            };
                            if !stop
                                && if *stride > 0 {
                                    *start <= end
                                } else {
                                    *start >= end
                                }
                            {
                                self.store(frame, a + 1, Value::Integer(end));
                                self.store(frame, a + 3, initial);
                            } else {
                                frame.pc = frame.pc.wrapping_add_signed(sbx + 1);
                            }
                        } else {
                            let n = initial.number()?;
                            let stride = step.number()?;
                            let end = limit.number()?;
                            self.store(frame, a, Value::Number(n));
                            self.store(frame, a + 1, Value::Number(end));
                            self.store(frame, a + 2, Value::Number(stride));
                            if if stride > 0.0 { n <= end } else { n >= end } {
                                self.store(frame, a + 3, Value::Number(n));
                            } else {
                                frame.pc = frame.pc.wrapping_add_signed(sbx + 1);
                            }
                        }
                    }
                    42 => {
                        let value = self.register(frame, a + 1);
                        if value != Value::Nil {
                            self.store(frame, a, value);
                            frame.pc = frame.pc.wrapping_add_signed(sbx);
                        }
                    }
                    43 => {
                        let table = self.register(frame, a);
                        let count = if b > 0 { b } else { frame.top - a - 1 };
                        let block = if c > 0 {
                            c
                        } else {
                            let code = prototype.code[frame.pc].0;
                            frame.pc += 1;
                            (code >> 6) as usize
                        };
                        for i in (1..=count).rev() {
                            self.raw_set(
                                &table,
                                Value::Integer(((block - 1) * 50 + i) as i64),
                                self.register(frame, a + i),
                            )?;
                        }
                        frame.top = prototype.registers;
                    }
                    44 => {
                        let child = prototype.children[bx].clone();
                        let captures = child
                            .captures
                            .iter()
                            .map(|&(register, index)| {
                                if register {
                                    frame.registers[index]
                                } else {
                                    function.captures[index]
                                }
                            })
                            .collect::<Vec<_>>();
                        let id = self.functions.len();
                        self.functions.push(Function {
                            prototype: child,
                            captures,
                            source: function.source.clone(),
                        });
                        self.store(frame, a, Value::Function(id));
                    }
                    45 => {
                        let available = frame.args.len().saturating_sub(prototype.parameters);
                        let count = if b > 0 { b - 1 } else { available };
                        for i in 0..count {
                            self.store(
                                frame,
                                a + i,
                                frame
                                    .args
                                    .get(prototype.parameters + i)
                                    .cloned()
                                    .unwrap_or_default(),
                            );
                        }
                        if b == 0 {
                            frame.top = a + count;
                        }
                    }
                    _ => return Err(Error::new("Invalid Lua instruction")),
                }
                Ok(None)
            })();
            match result {
                Ok(Some(outcome)) => return Ok(outcome),
                Ok(None) => (),
                Err(mut error) => {
                    if !error.unlocated && error.location.is_none() {
                        error.location = Some((function.source, line));
                    }
                    return Err(error);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completion_and_failure_drop_suspended_execution_stacks() {
        for tail in ["return 'done'", "error('failed',0)"] {
            let mut vm = Runtime::new(100_000);
            vm.run(format!("c=coroutine.create(function() coroutine.yield();{tail} end);coroutine.resume(c)"),"filter.lua").unwrap();
            let Value::Thread(id) = vm.global("c") else {
                panic!("expected thread")
            };
            assert!(matches!(&vm.threads[id],Thread::Suspended {stack,..} if !stack.is_empty()));
            vm.run("coroutine.resume(c)", "filter.lua").unwrap();
            assert!(matches!(vm.threads[id], Thread::Dead));
            assert!(vm.frames.is_empty());
        }
    }
}
