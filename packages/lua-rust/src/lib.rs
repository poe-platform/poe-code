//! In-process Lua evaluation used by native and WebAssembly document filters.
mod dump;
mod format;
mod library;
mod machine;
mod numbers;
mod pack;
mod pattern;
mod syntax;
mod table;
mod utf8;
use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;

#[derive(Clone, Debug, Default)]
pub enum Value {
    #[default]
    Nil,
    Bool(bool),
    Integer(i64),
    Number(f64),
    String(Vec<u8>),
    Table(usize),
    Function(usize),
    Native(&'static str),
    Thread(usize),
}
impl Value {
    fn truth(&self) -> bool {
        !matches!(self, Self::Nil | Self::Bool(false))
    }
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Thread(_) => "thread",
            Self::Nil => "nil",
            Self::Bool(_) => "boolean",
            Self::Integer(_) | Self::Number(_) => "number",
            Self::String(_) => "string",
            Self::Table(_) => "table",
            Self::Function(_) | Self::Native(_) => "function",
        }
    }
    pub fn text(&self) -> String {
        match self {
            Self::Thread(n) => format!("thread: {n:x}"),
            Self::Nil => "nil".into(),
            Self::Bool(v) => v.to_string(),
            Self::Integer(v) => v.to_string(),
            Self::Number(v) => numbers::text(*v),
            Self::String(v) => String::from_utf8_lossy(v).into_owned(),
            Self::Table(n) => format!("table: {n:x}"),
            Self::Function(n) => format!("function: {n:x}"),
            Self::Native(n) => format!("function: {n}"),
        }
    }
    fn bytes(&self) -> Vec<u8> {
        match self {
            Self::String(v) => v.clone(),
            _ => self.text().into_bytes(),
        }
    }
    fn number(&self) -> Result<f64> {
        match self {
            Self::Integer(n) => Ok(*n as f64),
            Self::Number(n) => Ok(*n),
            Self::String(s) => numbers::parse(s)
                .ok_or_else(|| Error::new("Expected Lua number"))?
                .number(),
            _ => Err(Error::new("number expected")),
        }
    }
}
impl Value {
    pub(crate) fn integer(&self) -> Result<i64> {
        match self {
            Self::Integer(n) => Ok(*n),
            Self::String(s) => numbers::parse(s)
                .ok_or_else(|| Error::new("number expected"))?
                .integer(),
            _ => numbers::integral(self.number()?),
        }
    }
}
impl PartialEq for Value {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Nil, Self::Nil) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Integer(a), Self::Integer(b)) => a == b,
            (Self::Number(a), Self::Number(b)) => a == b,
            (Self::Integer(a), Self::Number(b)) | (Self::Number(b), Self::Integer(a)) => {
                numbers::integral(*b).is_ok_and(|b| *a == b)
            }
            (Self::String(a), Self::String(b)) => a == b,
            (Self::Table(a), Self::Table(b))
            | (Self::Function(a), Self::Function(b))
            | (Self::Thread(a), Self::Thread(b)) => a == b,
            (Self::Native(a), Self::Native(b)) => a == b,
            _ => false,
        }
    }
}
#[derive(Debug)]
pub struct Error {
    pub message: String,
    pub location: Option<(String, usize)>,
    unlocated: bool,
    fatal: bool,
    script_value: Option<Value>,
}
impl Error {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            location: None,
            unlocated: false,
            fatal: false,
            script_value: None,
        }
    }
    fn unlocated(message: impl Into<String>) -> Self {
        Self {
            unlocated: true,
            ..Self::new(message)
        }
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if let Some((path, line)) = &self.location {
            let bytes = path.as_bytes();
            match bytes.first() {
                Some(b'=') => write!(
                    f,
                    "{}",
                    String::from_utf8_lossy(&bytes[1..bytes.len().min(61)])
                )?,
                Some(b'@') => {
                    if bytes.len() <= 60 {
                        write!(f, "{}", &path[1..])?;
                    } else {
                        write!(
                            f,
                            "...{}",
                            String::from_utf8_lossy(&bytes[bytes.len() - 57..])
                        )?;
                    }
                }
                _ => {
                    let end = bytes
                        .iter()
                        .take(45)
                        .position(|&b| b == b'\n')
                        .unwrap_or(bytes.len().min(45));
                    write!(f, "[string \"{}", String::from_utf8_lossy(&bytes[..end]))?;
                    if end < bytes.len() || bytes.len() >= 45 {
                        write!(f, "...")?;
                    }
                    write!(f, "\"]")?;
                }
            }
            write!(f, ":{line}: ")?;
        }
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;
#[derive(Default)]
struct Table {
    entries: Vec<(Value, Value)>,
    meta: Value,
}
#[derive(Clone)]
struct Function {
    prototype: std::sync::Arc<dump::Prototype>,
    captures: Vec<usize>,
    source: String,
}
#[derive(Clone)]
struct Frame {
    source: Option<String>,
    line: usize,
    tail: bool,
}
pub struct Runtime {
    tables: Vec<Table>,
    functions: Vec<Function>,
    threads: Vec<machine::Thread>,
    cells: Vec<Value>,
    globals: Value,
    environment_cell: usize,
    string_meta: Value,
    steps: usize,
    depth: usize,
    frames: Vec<Frame>,
    random_state: i32,
}
impl Runtime {
    pub fn new(max_steps: usize) -> Self {
        let mut vm = Self {
            tables: Vec::new(),
            functions: Vec::new(),
            threads: Vec::new(),
            cells: Vec::new(),
            globals: Value::Nil,
            environment_cell: 0,
            string_meta: Value::Nil,
            steps: usize::MAX,
            depth: 0,
            frames: Vec::new(),
            random_state: RandomState::new().hash_one(0u8) as i32,
        };
        vm.globals = vm.table();
        vm.cells.push(vm.globals.clone());
        vm.install();
        // Installed libraries keep their environment; user/bootstrap chunks
        // share a separate cell, as in the existing streaming Lua engine.
        vm.environment_cell = vm.cells.len();
        vm.cells.push(vm.globals.clone());
        vm.steps = max_steps;
        vm
    }
    fn tick(&mut self) -> Result<()> {
        self.steps = self.steps.checked_sub(1).ok_or_else(|| Error {
            fatal: true,
            ..Error::new("Lua instruction limit exceeded")
        })?;
        Ok(())
    }
    pub fn table(&mut self) -> Value {
        let n = self.tables.len();
        self.tables.push(Table::default());
        Value::Table(n)
    }
    pub fn raw_get(&self, table: &Value, key: &Value) -> Value {
        if let Value::Table(n) = table {
            self.tables[*n]
                .entries
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.clone())
                .unwrap_or(Value::Nil)
        } else {
            Value::Nil
        }
    }
    pub fn raw_set(&mut self, table: &Value, key: Value, value: Value) -> Result<()> {
        let Value::Table(n) = table else {
            return Err(Error::unlocated("Expected Lua table"));
        };
        if key == Value::Nil {
            return Err(Error::unlocated("Table index is nil"));
        }
        if matches!(key,Value::Number(n) if n.is_nan()) {
            return Err(Error::unlocated("Table index is NaN"));
        }
        let entries = &mut self.tables[*n].entries;
        if let Some(i) = entries.iter().position(|(k, _)| k == &key) {
            // Keep deleted keys so next can resume after them and reinsertion
            // retains the streaming heap's original key and iteration order.
            entries[i].1 = value;
        } else if value != Value::Nil {
            entries.push((key, value));
        }
        Ok(())
    }
    pub fn entries(&self, table: &Value) -> Result<Vec<(Value, Value)>> {
        if let Value::Table(n) = table {
            Ok(self.tables[*n]
                .entries
                .iter()
                .filter(|(_, value)| *value != Value::Nil)
                .cloned()
                .collect())
        } else {
            Err(Error::new("table expected"))
        }
    }
    pub fn set_global(&mut self, name: &str, value: Value) {
        let globals = self.globals.clone();
        self.raw_set(&globals, Value::String(name.into()), value)
            .unwrap();
    }
    pub fn global(&self, name: &str) -> Value {
        self.raw_get(&self.globals, &Value::String(name.into()))
    }
    fn meta(&self, value: &Value, name: &str) -> Value {
        let table = match value {
            Value::Table(n) => &self.tables[*n].meta,
            Value::String(_) => &self.string_meta,
            _ => return Value::Nil,
        };
        self.raw_get(table, &Value::String(name.into()))
    }
    pub fn get(&mut self, table: &Value, key: &Value) -> Result<Value> {
        let mut table = table.clone();
        for _ in 0..2000 {
            self.tick()?;
            let value = self.raw_get(&table, key);
            if value != Value::Nil {
                return Ok(value);
            }
            let index = self.meta(&table, "__index");
            match index {
                Value::Nil => {
                    return if matches!(table, Value::Table(_)) {
                        Ok(Value::Nil)
                    } else {
                        Err(Error::unlocated("Expected Lua table for indexing"))
                    };
                }
                Value::Function(_) | Value::Native(_) => {
                    return Ok(first(self.call(index, vec![table, key.clone()])?));
                }
                _ => table = index,
            }
        }
        Err(Error::unlocated("'__index' chain too long; possible loop"))
    }
    fn set(&mut self, mut table: Value, key: Value, value: Value) -> Result<()> {
        for _ in 0..2000 {
            self.tick()?;
            let setter = self.meta(&table, "__newindex");
            if matches!(table, Value::Table(_))
                && (self.raw_get(&table, &key) != Value::Nil || setter == Value::Nil)
            {
                return self.raw_set(&table, key, value);
            }
            match setter {
                Value::Nil => return Err(Error::unlocated("Expected Lua table for assignment")),
                Value::Function(_) | Value::Native(_) => {
                    self.call(setter, vec![table, key, value])?;
                    return Ok(());
                }
                _ => table = setter,
            }
        }
        Err(Error::unlocated(
            "'__newindex' chain too long; possible loop",
        ))
    }
    fn length(&self, value: &Value) -> Result<i64> {
        match value {
            Value::String(s) => Ok(s.len() as i64),
            Value::Table(_) => {
                // Match the streaming heap's boundary search, including holes and
                // numeric keys wider than the Lua integer or Wasm pointer width.
                const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
                let (mut lower, mut upper) = (0, 1u64);
                while self.raw_get(value, &Value::Number(upper as f64)) != Value::Nil {
                    lower = upper;
                    if upper == MAX_SAFE_INTEGER {
                        return Ok(upper as i64);
                    }
                    upper = (upper * 2).min(MAX_SAFE_INTEGER);
                }
                while upper - lower > 1 {
                    let middle = lower + (upper - lower) / 2;
                    if self.raw_get(value, &Value::Number(middle as f64)) == Value::Nil {
                        upper = middle;
                    } else {
                        lower = middle;
                    }
                }
                Ok(lower as i64)
            }
            _ => Err(Error::unlocated("Expected Lua table")),
        }
    }
    fn binary(&mut self, op: &str, left: Value, right: Value) -> Result<Value> {
        if matches!(op, "and" | "or") {
            return Ok(right);
        }
        let (op, left, right) = match op {
            ">" => ("<", right, left),
            ">=" => ("<=", right, left),
            _ => (op, left, right),
        };
        if matches!(op, "==" | "~=") {
            let mut equal = left == right;
            if !equal && matches!((&left, &right), (Value::Table(_), Value::Table(_))) {
                let mut method = self.meta(&left, "__eq");
                if method == Value::Nil {
                    method = self.meta(&right, "__eq");
                }
                if method != Value::Nil {
                    equal = first(self.call(method, vec![left, right])?).truth();
                }
            }
            return Ok(Value::Bool(if op == "==" { equal } else { !equal }));
        }
        let result = if op == ".." {
            if matches!(
                left,
                Value::String(_) | Value::Integer(_) | Value::Number(_)
            ) && matches!(
                right,
                Value::String(_) | Value::Integer(_) | Value::Number(_)
            ) {
                let mut bytes = left.bytes();
                bytes.extend(right.bytes());
                Ok(Value::String(bytes))
            } else {
                Err(Error::new("attempt to concatenate a non-string value"))
            }
        } else if matches!(op, "<" | "<=") {
            let order = match (&left, &right) {
                (Value::String(a), Value::String(b)) => {
                    // The existing Lua engine compares unpadded hexadecimal bytes.
                    let digits = |byte: &u8| {
                        [(*byte >= 16).then_some(*byte >> 4), Some(*byte & 15)]
                            .into_iter()
                            .flatten()
                    };
                    Ok(Some(
                        a.iter().flat_map(digits).cmp(b.iter().flat_map(digits)),
                    ))
                }
                (Value::Integer(_) | Value::Number(_), Value::Integer(_) | Value::Number(_)) => {
                    Ok(numbers::compare(&left, &right))
                }
                _ => Err(Error::unlocated("Cannot compare Lua values")),
            };
            order.map(|order| {
                Value::Bool(order.is_some_and(|o| if op == "<" { o.is_lt() } else { o.is_le() }))
            })
        } else {
            numbers::arithmetic(op, &left, &right)
        };
        let error = match result {
            Ok(value) => return Ok(value),
            Err(error) => error,
        };
        let method = match op {
            "+" => "__add",
            "-" => "__sub",
            "*" => "__mul",
            "/" => "__div",
            "//" => "__idiv",
            "%" => "__mod",
            "^" => "__pow",
            "&" => "__band",
            "|" => "__bor",
            "~" => "__bxor",
            "<<" => "__shl",
            ">>" => "__shr",
            ".." => "__concat",
            "<" => "__lt",
            "<=" => "__le",
            _ => return Err(error),
        };
        let mut callback = self.meta(&left, method);
        if callback == Value::Nil {
            callback = self.meta(&right, method);
        }
        if callback != Value::Nil {
            let value = first(self.call(callback, vec![left, right])?);
            return Ok(if matches!(op, "<" | "<=") {
                Value::Bool(value.truth())
            } else {
                value
            });
        }
        if op == "<=" {
            let mut callback = self.meta(&right, "__lt");
            if callback == Value::Nil {
                callback = self.meta(&left, "__lt");
            }
            if callback != Value::Nil {
                return Ok(Value::Bool(
                    !first(self.call(callback, vec![right, left])?).truth(),
                ));
            }
        }
        Err(error)
    }
}
fn first(values: Vec<Value>) -> Value {
    values.into_iter().next().unwrap_or_default()
}
