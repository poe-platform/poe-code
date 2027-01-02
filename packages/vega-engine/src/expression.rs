use crate::{Budget, value::Value};
use std::{collections::BTreeMap, rc::Rc};
#[path = "expression_date.rs"]
pub(crate) mod date;
#[path = "expression_functions.rs"]
pub(crate) mod functions;
#[path = "expression_lexer.rs"]
mod lexer;
use lexer::{Lexer, Token};

#[path = "expression_color.rs"]
pub(crate) mod color;
#[path = "expression_format.rs"]
mod format;
#[path = "expression_regex.rs"]
pub(crate) mod regex;
#[path = "runtime_transport.rs"]
pub mod transport;

#[path = "expression_accessor.rs"]
pub mod accessor;
#[path = "expression_set.rs"]
pub mod set;

type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Debug, Default)]
pub struct RuntimeArray {
    pub(crate) values: Vec<RuntimeValue>,
    pub(crate) fields: Vec<(Vec<u16>, RuntimeValue)>,
    pub(crate) holes: std::collections::BTreeSet<usize>,
}
fn array_index(key: &str) -> Option<usize> {
    key.parse::<u32>()
        .ok()
        .filter(|&i| i < u32::MAX && i.to_string() == key)
        .map(|i| i as usize)
}
pub(crate) type RuntimeObject = Rc<std::cell::RefCell<Vec<(Vec<u16>, RuntimeValue)>>>;
#[derive(Clone)]
pub enum RuntimeValue {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(Vec<u16>),
    Array(Rc<std::cell::RefCell<RuntimeArray>>),
    Object(RuntimeObject),
    Date(Rc<std::cell::Cell<f64>>),
    Color(Rc<std::cell::RefCell<color::Color>>),
    Regex(Rc<regex::Pattern>),
    Accessor(Rc<accessor::Accessor>),
    Set(Rc<std::cell::RefCell<set::RuntimeSet>>),
}
impl std::fmt::Debug for RuntimeValue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Undefined => f.write_str("Undefined"),
            Self::Null => f.write_str("Null"),
            Self::Bool(v) => f.debug_tuple("Bool").field(v).finish(),
            Self::Number(v) => f.debug_tuple("Number").field(v).finish(),
            Self::String(v) => f.debug_tuple("String").field(v).finish(),
            Self::Array(v) => f
                .debug_struct("Array")
                .field("length", &v.try_borrow().map(|v| v.values.len()).ok())
                .finish_non_exhaustive(),
            Self::Object(v) => f
                .debug_struct("Object")
                .field("properties", &v.try_borrow().map(|v| v.len()).ok())
                .finish_non_exhaustive(),
            Self::Date(v) => f.debug_tuple("Date").field(v).finish(),
            Self::Regex(v) => f
                .debug_tuple("Regex")
                .field(&v.source)
                .field(&v.flags)
                .finish(),
            Self::Color(v) => f.debug_tuple("Color").field(v).finish(),
            Self::Accessor(v) => f.debug_tuple("Accessor").field(&v.descriptor).finish(),
            Self::Set(v) => f
                .debug_struct("Set")
                .field("size", &v.try_borrow().map(|v| v.values.len()).ok())
                .finish_non_exhaustive(),
        }
    }
}
impl PartialEq for RuntimeValue {
    fn eq(&self, other: &Self) -> bool {
        strict(self, other)
    }
}
pub(crate) type E = RuntimeValue;
impl RuntimeValue {
    pub(crate) fn shallow_copy(&self, budget: &mut Budget) -> Result<Self> {
        if !matches!(self, Self::Object(_) | Self::Array(_)) {
            return Err("Tuple copy requires an object or array".into());
        }
        Ok(Self::Object(Rc::new(std::cell::RefCell::new(
            self.enumerable_fields(budget)?,
        ))))
    }
    pub(crate) fn enumerable_fields(&self, budget: &mut Budget) -> Result<Vec<(Vec<u16>, Self)>> {
        budget.charge(1)?;
        match self {
            Self::Set(value) => {
                let value = value.borrow();
                budget.items(value.fields.len())?;
                budget.charge(
                    value.fields.len()
                        + value.fields.iter().map(|(key, _)| key.len()).sum::<usize>(),
                )?;
                Ok(value.fields.clone())
            }
            Self::Accessor(value) => {
                let fields = value.fields.borrow();
                budget.charge(
                    fields.len() + fields.iter().map(|(key, _)| key.len()).sum::<usize>(),
                )?;
                budget.items(fields.len())?;
                Ok(fields.clone())
            }
            Self::Object(fields) => {
                let fields = fields.borrow();
                budget.charge(
                    fields.len() + fields.iter().map(|(key, _)| key.len()).sum::<usize>(),
                )?;
                budget.items(fields.len())?;
                Ok(fields.clone())
            }
            Self::Array(values) => {
                let array = values.borrow();
                budget.charge(array.values.len() + array.fields.len())?;
                budget.items(
                    array.values.len().saturating_sub(array.holes.len()) + array.fields.len(),
                )?;
                let mut fields = Vec::new();
                for (index, value) in array.values.iter().enumerate() {
                    if !array.holes.contains(&index) {
                        let key: Vec<u16> = index.to_string().encode_utf16().collect();
                        budget.charge(key.len())?;
                        fields.push((key, value.clone()));
                    }
                }
                budget.charge(array.fields.iter().map(|(key, _)| key.len()).sum())?;
                fields.extend(array.fields.iter().cloned());
                Ok(fields)
            }
            Self::String(value) => {
                budget.charge(value.len())?;
                budget.items(value.len())?;
                value
                    .iter()
                    .enumerate()
                    .map(|(index, unit)| {
                        let key: Vec<u16> = index.to_string().encode_utf16().collect();
                        budget.charge(key.len())?;
                        Ok((key, Self::String(vec![*unit])))
                    })
                    .collect()
            }
            _ => Ok(Vec::new()),
        }
    }
    pub(crate) fn object(properties: impl IntoIterator<Item = (String, RuntimeValue)>) -> Self {
        Self::object_utf16(
            properties
                .into_iter()
                .map(|(key, value)| (key.encode_utf16().collect(), value)),
        )
    }
    fn object_utf16(properties: impl IntoIterator<Item = (Vec<u16>, RuntimeValue)>) -> Self {
        let mut indices: BTreeMap<Vec<u16>, usize> = BTreeMap::new();
        let mut fields: Vec<(Vec<u16>, RuntimeValue)> = Vec::new();
        for (key, value) in properties {
            match indices.entry(key.clone()) {
                std::collections::btree_map::Entry::Occupied(index) => {
                    fields[*index.get()].1 = value;
                }
                std::collections::btree_map::Entry::Vacant(index) => {
                    index.insert(fields.len());
                    fields.push((key, value));
                }
            }
        }
        Self::Object(Rc::new(std::cell::RefCell::new(fields)))
    }
    pub fn array(values: Vec<RuntimeValue>) -> Self {
        Self::Array(Rc::new(std::cell::RefCell::new(RuntimeArray {
            values,
            ..Default::default()
        })))
    }
    pub fn as_array(&self) -> Option<std::cell::Ref<'_, [RuntimeValue]>> {
        match self {
            Self::Array(values) => Some(std::cell::Ref::map(values.borrow(), |v| {
                v.values.as_slice()
            })),
            _ => None,
        }
    }
    pub(crate) fn get(&self, key: &str) -> Option<RuntimeValue> {
        match self {
            Self::Regex(pattern) => match key {
                "source" => Some(Self::string(&pattern.source)),
                "flags" => Some(Self::string(&pattern.flags)),
                "lastIndex" => Some(Self::Number(pattern.last_index.get())),
                "global" => Some(Self::Bool(pattern.global)),
                "hasIndices" => Some(Self::Bool(pattern.flags.contains('d'))),
                "ignoreCase" => Some(Self::Bool(pattern.flags.contains('i'))),
                "multiline" => Some(Self::Bool(pattern.flags.contains('m'))),
                "dotAll" => Some(Self::Bool(pattern.flags.contains('s'))),
                "unicode" => Some(Self::Bool(pattern.flags.contains('u'))),
                "unicodeSets" => Some(Self::Bool(pattern.flags.contains('v'))),
                "sticky" => Some(Self::Bool(pattern.flags.contains('y'))),
                _ => None,
            },
            Self::Set(value) => {
                let value = value.borrow();
                value
                    .fields
                    .iter()
                    .find(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
                    .map(|(_, value)| value.clone())
                    .or_else(|| (key == "size").then(|| Self::Number(value.values.len() as f64)))
            }
            Self::Accessor(value) => value
                .fields
                .borrow()
                .iter()
                .find(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
                .map(|(_, value)| value.clone())
                .or_else(|| match key {
                    "name" => Some(Self::string(
                        if matches!(value.descriptor, accessor::Descriptor::SelectionField(_)) {
                            ""
                        } else {
                            "f"
                        },
                    )),
                    "length" => Some(Self::Number(1.)),
                    _ => None,
                }),
            Self::Object(fields) => fields
                .borrow()
                .iter()
                .find(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
                .map(|(_, value)| value.clone()),
            Self::Array(values) => {
                let values = values.borrow();
                if key == "length" {
                    Some(Self::Number(values.values.len() as f64))
                } else if let Some(index) = array_index(key) {
                    if values.holes.contains(&index) {
                        None
                    } else {
                        values.values.get(index).cloned()
                    }
                } else {
                    values
                        .fields
                        .iter()
                        .find(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
                        .map(|(_, value)| value.clone())
                }
            }
            Self::String(value) if key == "length" => Some(Self::Number(value.len() as f64)),
            Self::String(value) => key
                .parse::<usize>()
                .ok()
                .filter(|index| index.to_string() == key)
                .and_then(|index| value.get(index))
                .map(|&unit| Self::String(vec![unit])),
            _ => None,
        }
    }
    pub(crate) fn field(&self, path: &str) -> RuntimeValue {
        crate::value::field_keys(path)
            .iter()
            .fold(self.clone(), |value, key| {
                value.get(key).unwrap_or(Self::Undefined)
            })
    }

    pub(crate) fn set_field(
        &mut self,
        key: &str,
        value: RuntimeValue,
        budget: &mut Budget,
    ) -> Result<()> {
        if matches!(
            value,
            Self::Object(_) | Self::Array(_) | Self::Accessor(_) | Self::Set(_)
        ) && let Some(graph) = budget.graph.clone()
        {
            let mut graph = graph.borrow_mut();
            graph.track(self, budget)?;
            if *self != value {
                graph.track(&value, budget)?;
            }
        }
        let mut array;
        let mut object;
        let mut set;
        let indexed_count;
        let fields = match self {
            Self::Set(container) => {
                if key == "size"
                    || (container.borrow().intern.is_some() && (key == "_intern" || key == "_key"))
                {
                    return Err("Cannot assign a read-only set property".into());
                }
                set = container.borrow_mut();
                indexed_count = set.edge_count();
                &mut set.fields
            }
            Self::Accessor(value) => {
                if key == "name" || key == "length" || key == "prototype" {
                    return Err("Cannot assign a read-only accessor property".into());
                }
                indexed_count = 0;
                object = value.fields.borrow_mut();
                &mut *object
            }
            Self::Object(fields) => {
                indexed_count = 0;
                object = fields.borrow_mut();
                &mut *object
            }
            Self::Array(values) => {
                // Coerce before borrowing: length may itself refer to this array.
                let length = if key == "length" {
                    value.coercion_work(budget)?;
                    let n = value.number();
                    if !n.is_finite() || n < 0. || n > u32::MAX as f64 || n.fract() != 0. {
                        return Err("Invalid array length".into());
                    }
                    Some(n as usize)
                } else {
                    None
                };
                array = values.borrow_mut();
                let previous = array.values.len();
                if let Some(length) = length {
                    budget.items(length.saturating_add(array.fields.len()))?;
                    budget.charge(previous.abs_diff(length) + 1)?;
                    if length > previous {
                        array.values.resize(length, Self::Undefined);
                        array.holes.extend(previous..length);
                    } else {
                        array.values.truncate(length);
                        array.holes.retain(|&index| index < length);
                    }
                    return Ok(());
                }
                if let Some(index) = array_index(key) {
                    let length = previous.max(index + 1);
                    budget.items(length.saturating_add(array.fields.len()))?;
                    budget.charge(length - previous + 1)?;
                    if index >= previous {
                        array.values.resize(length, Self::Undefined);
                        array.holes.extend(previous..index);
                    }
                    array.holes.remove(&index);
                    array.values[index] = value;
                    return Ok(());
                }
                indexed_count = previous;
                &mut array.fields
            }
            _ => return Err("Runtime field assignment requires an object or array".into()),
        };
        budget.charge(fields.len() + key.len())?;
        if let Some((_, old)) = fields
            .iter_mut()
            .find(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
        {
            *old = value;
        } else {
            budget.items(indexed_count + fields.len() + 1)?;
            fields.push((key.encode_utf16().collect(), value));
        }
        Ok(())
    }

    pub fn from_value(value: &Value, budget: &mut Budget, depth: usize) -> Result<Self> {
        budget.charge(1)?;
        if depth > 128 {
            return Err("Expression value nesting limit exceeded".into());
        }
        Ok(match value {
            Value::Null => Self::Null,
            Value::Bool(v) => Self::Bool(*v),
            Value::Number(v) => Self::Number(*v),
            Value::String(v) => {
                budget.charge(v.len())?;
                Self::String(v.clone())
            }
            Value::Array(v) => {
                budget.items(v.len())?;
                Self::array(
                    v.iter()
                        .map(|v| Self::from_value(v, budget, depth + 1))
                        .collect::<Result<_>>()?,
                )
            }
            Value::Object(v) => {
                budget.items(v.len())?;
                Self::object_utf16(
                    v.iter()
                        .map(|(k, v)| {
                            budget.charge(k.len())?;
                            Ok((k.clone(), Self::from_value(v, budget, depth + 1)?))
                        })
                        .collect::<Result<Vec<_>>>()?,
                )
            }
        })
    }
    pub fn into_value(self, budget: &mut Budget, depth: usize) -> Result<Value> {
        budget.charge(1)?;
        if depth > 128 {
            return Err("Expression value nesting limit exceeded".into());
        }
        Ok(match self {
            Self::Undefined | Self::Null => Value::Null,
            Self::Bool(v) => Value::Bool(v),
            Self::Number(v) => Value::Number(v),
            Self::Date(v) => Value::Number(v.get()),
            Self::String(v) => {
                budget.charge(v.len())?;
                Value::String(v)
            }
            Self::Array(v) => {
                let borrowed = v.borrow();
                let v = &borrowed.values;
                budget.items(v.len())?;
                Value::Array(
                    v.iter()
                        .cloned()
                        .map(|v| v.into_value(budget, depth + 1))
                        .collect::<Result<_>>()?,
                )
            }
            Self::Object(v) => {
                let v = v.borrow();
                budget.items(v.len())?;
                Value::Object(
                    v.iter()
                        .cloned()
                        .map(|(k, v)| {
                            budget.charge(k.len())?;
                            Ok((k, v.into_value(budget, depth + 1)?))
                        })
                        .collect::<Result<_>>()?,
                )
            }
            Self::Accessor(..) => Value::Null,
            Self::Set(v) => {
                let v = v.borrow();
                budget.items(v.fields.len())?;
                Value::Object(
                    v.fields
                        .iter()
                        .map(|(key, value)| {
                            budget.charge(key.len())?;
                            Ok((key.clone(), value.clone().into_value(budget, depth + 1)?))
                        })
                        .collect::<Result<_>>()?,
                )
            }
            Self::Regex(..) => Value::Object(vec![]),
            Self::Color(c) => c.borrow().value(),
        })
    }
    pub(crate) fn text(&self) -> String {
        match self {
            Self::Undefined => "undefined".into(),
            Self::Null => "null".into(),
            Self::Bool(v) => v.to_string(),
            Self::Number(v) => crate::value::text(&Value::Number(*v)),
            Self::Date(v) => crate::value::text(&Value::Number(v.get())),
            Self::String(v) => String::from_utf16_lossy(v),
            Self::Object(_) => "[object Object]".into(),
            Self::Set(_) => "[object Set]".into(),
            Self::Accessor(_) => "function f() { [native code] }".into(),
            Self::Color(c) => c.borrow().css(),
            Self::Regex(p) => format!("/{}/{}", p.source, p.flags),
            Self::Array(_) => String::from_utf16_lossy(
                &array_text(self, None, true).expect("unbounded array text traversal"),
            ),
        }
    }
    pub(crate) fn coercion_work(&self, budget: &mut Budget) -> Result<()> {
        if matches!(self, Self::Array(_)) {
            array_text(self, Some(budget), false)?;
        } else if let Self::String(value) = self {
            budget.charge(value.len())?;
        } else if let Self::Regex(pattern) = self {
            budget.charge(
                pattern
                    .source
                    .len()
                    .saturating_add(pattern.flags.len())
                    .saturating_add(2),
            )?;
        } else {
            budget.charge(1)?;
        }
        Ok(())
    }
    pub(crate) fn number(&self) -> f64 {
        match self {
            Self::Undefined
            | Self::Regex(..)
            | Self::Object(_)
            | Self::Color(_)
            | Self::Accessor(_) => f64::NAN,
            Self::Set(_) => f64::NAN,
            Self::Date(v) => v.get(),
            Self::Number(v) => *v,
            Self::Null => 0.,
            Self::Bool(v) => u8::from(*v) as f64,
            _ => crate::value::number(&Value::String(self.text().encode_utf16().collect())),
        }
    }
    pub(crate) fn truthy(&self) -> bool {
        match self {
            Self::Undefined | Self::Null => false,
            Self::Bool(v) => *v,
            Self::Number(v) => *v != 0. && !v.is_nan(),
            Self::String(v) => !v.is_empty(),
            _ => true,
        }
    }
    pub(crate) fn string(v: impl AsRef<str>) -> Self {
        Self::String(v.as_ref().encode_utf16().collect())
    }
    fn units(&self) -> Vec<u16> {
        match self {
            Self::String(v) => v.clone(),
            Self::Array(_) => array_text(self, None, true).expect("unbounded array text traversal"),
            _ => self.text().encode_utf16().collect(),
        }
    }
}
#[derive(Debug)]
enum Node {
    Literal(E),
    Variable(String),
    Array(Vec<Node>),
    Object(Vec<(Vec<u16>, Node)>),
    Member(Box<Node>, Box<Node>),
    Unary(String, Box<Node>),
    Binary(String, Box<Node>, Box<Node>),
    Conditional(Box<Node>, Box<Node>, Box<Node>),
    Call(String, Vec<Node>),
}
fn check_depth(node: &Node, budget: &mut Budget) -> Result<()> {
    let mut pending = vec![(node, 0)];
    while let Some((node, depth)) = pending.pop() {
        budget.charge(1)?;
        if depth > 128 {
            return Err("Expression nesting limit exceeded".into());
        }
        let mut add = |n| pending.push((n, depth + 1));
        match node {
            Node::Literal(_) | Node::Variable(_) => {}
            Node::Array(v) | Node::Call(_, v) => v.iter().for_each(&mut add),
            Node::Object(v) => v.iter().for_each(|(_, n)| add(n)),
            Node::Unary(_, n) => add(n),
            Node::Member(a, b) | Node::Binary(_, a, b) => {
                add(a);
                add(b)
            }
            Node::Conditional(a, b, c) => {
                add(a);
                add(b);
                add(c)
            }
        }
    }
    Ok(())
}
struct Parser<'a, 'b> {
    lexer: Lexer<'a>,
    current: Token,
    budget: &'b mut Budget,
    depth: usize,
}
impl<'a, 'b> Parser<'a, 'b> {
    fn advance(&mut self) -> Result<Token> {
        let next = self.lexer.next()?;
        Ok(std::mem::replace(&mut self.current, next))
    }
    fn is(&self, op: &str) -> bool {
        self.current == Token::Op(op.into())
    }
    fn expect(&mut self, op: &str) -> Result<()> {
        if !self.is(op) {
            return Err(format!("Expected {op:?} at {}", self.lexer.position));
        }
        self.advance()?;
        Ok(())
    }
    fn expression(&mut self, min: u8) -> Result<Node> {
        self.budget.charge(1)?;
        self.depth += 1;
        if self.depth > 128 {
            return Err("Expression nesting limit exceeded".into());
        }
        let mut node = if let Token::Op(op) = &self.current {
            if ["+", "-", "!", "~"].contains(&op.as_str()) {
                let op = op.clone();
                self.advance()?;
                Node::Unary(op, Box::new(self.expression(12)?))
            } else {
                self.primary()?
            }
        } else {
            self.primary()?
        };
        loop {
            if self.is(".") {
                self.advance()?;
                let Token::Name(name) = self.advance()? else {
                    return Err("Expected member name".into());
                };
                check_property(&name)?;
                node = Node::Member(Box::new(node), Box::new(Node::Literal(E::string(name))));
                check_depth(&node, self.budget)?;
                continue;
            }
            if self.is("[") {
                self.advance()?;
                let key = self.expression(0)?;
                self.expect("]")?;
                node = Node::Member(Box::new(node), Box::new(key));
                check_depth(&node, self.budget)?;
                continue;
            }
            let op = match &self.current {
                Token::Op(op) => op,
                Token::Name(op) if op == "in" || op == "instanceof" => op,
                _ => break,
            };
            let precedence = match op.as_str() {
                "||" => 1,
                "&&" => 2,
                "|" => 3,
                "^" => 4,
                "&" => 5,
                "==" | "!=" | "===" | "!==" => 6,
                "<" | ">" | "<=" | ">=" | "in" | "instanceof" => 7,
                "<<" | ">>" | ">>>" => 8,
                "+" | "-" => 9,
                "*" | "/" | "%" => 10,
                _ => 0,
            };
            if precedence == 0 || precedence < min {
                break;
            }
            let op = op.clone();
            self.advance()?;
            let right = self.expression(precedence + 1)?;
            node = Node::Binary(op, Box::new(node), Box::new(right));
            check_depth(&node, self.budget)?;
        }
        if min == 0 && self.is("?") {
            self.advance()?;
            let yes = self.expression(0)?;
            self.expect(":")?;
            let no = self.expression(0)?;
            node = Node::Conditional(Box::new(node), Box::new(yes), Box::new(no))
        }
        self.depth -= 1;
        check_depth(&node, self.budget)?;
        Ok(node)
    }
    fn primary(&mut self) -> Result<Node> {
        // Regex literals are lexed in operand position, so division remains unambiguous.
        if self.is("/") {
            let (p, f) = self.lexer.regex()?;
            let pattern = Rc::new(regex::Pattern::compile(&p, &f, self.budget)?);
            self.current = self.lexer.next()?;
            return Ok(Node::Literal(E::Regex(pattern)));
        }
        match self.advance()? {
            Token::Number(n) => Ok(Node::Literal(E::Number(n))),
            Token::String(s) => Ok(Node::Literal(E::String(s))),
            Token::Name(name) => {
                if self.is("(") {
                    self.advance()?;
                    let args = self.list(")")?;
                    return Ok(Node::Call(name, args));
                }
                Ok(match name.as_str() {
                    "null" => Node::Literal(E::Null),
                    "true" => Node::Literal(E::Bool(true)),
                    "false" => Node::Literal(E::Bool(false)),
                    _ => Node::Variable(name),
                })
            }
            Token::Op(op) if op == "(" => {
                let n = self.expression(0)?;
                self.expect(")")?;
                Ok(n)
            }
            Token::Op(op) if op == "[" => Ok(Node::Array(self.list("]")?)),
            Token::Op(op) if op == "{" => {
                let mut props = Vec::new();
                if !self.is("}") {
                    loop {
                        let key = match self.advance()? {
                            Token::Name(n) => n.encode_utf16().collect(),
                            Token::String(s) => s,
                            Token::Number(n) => E::Number(n).units(),
                            _ => return Err("Expected object key".into()),
                        };
                        check_property(&String::from_utf16_lossy(&key))?;
                        self.expect(":")?;
                        props.push((key, self.expression(0)?));
                        self.budget.items(props.len())?;
                        if !self.is(",") {
                            break;
                        }
                        self.advance()?;
                        if self.is("}") {
                            break;
                        }
                    }
                }
                self.expect("}")?;
                Ok(Node::Object(props))
            }
            _ => Err(format!("Expected expression at {}", self.lexer.position)),
        }
    }
    fn list(&mut self, end: &str) -> Result<Vec<Node>> {
        let mut nodes = Vec::new();
        if !self.is(end) {
            loop {
                nodes.push(self.expression(0)?);
                self.budget.items(nodes.len())?;
                if !self.is(",") {
                    break;
                }
                self.advance()?;
                if self.is(end) {
                    break;
                }
            }
        }
        self.expect(end)?;
        Ok(nodes)
    }
}
fn check_property(name: &str) -> Result<()> {
    if [
        "__proto__",
        "prototype",
        "constructor",
        "caller",
        "callee",
        "arguments",
    ]
    .contains(&name)
    {
        Err(format!("Illegal expression property: {name}"))
    } else {
        Ok(())
    }
}
fn constant(name: &str) -> Option<f64> {
    Some(match name {
        "NaN" => f64::NAN,
        "E" => std::f64::consts::E,
        "PI" => std::f64::consts::PI,
        "LN2" => std::f64::consts::LN_2,
        "LN10" => std::f64::consts::LN_10,
        "LOG2E" => std::f64::consts::LOG2_E,
        "LOG10E" => std::f64::consts::LOG10_E,
        "SQRT1_2" => std::f64::consts::FRAC_1_SQRT_2,
        "SQRT2" => std::f64::consts::SQRT_2,
        "MIN_VALUE" => f64::from_bits(1),
        "MAX_VALUE" => f64::MAX,
        _ => return None,
    })
}
fn array_text(
    root: &RuntimeValue,
    mut budget: Option<&mut Budget>,
    emit: bool,
) -> Result<Vec<u16>> {
    enum Step {
        Value(RuntimeValue),
        Leave(usize),
        Comma,
    }
    let mut pending = vec![Step::Value(root.clone())];
    let mut active = std::collections::BTreeSet::new();
    let mut output = Vec::new();
    while let Some(step) = pending.pop() {
        if let Some(budget) = budget.as_deref_mut() {
            budget.charge(1)?;
        }
        match step {
            Step::Leave(id) => {
                active.remove(&id);
            }
            Step::Comma => {
                if emit {
                    output.push(u16::from(b','));
                }
            }
            Step::Value(RuntimeValue::Array(values)) => {
                let id = Rc::as_ptr(&values) as usize;
                if !active.insert(id) {
                    continue;
                }
                let values = values
                    .try_borrow()
                    .map_err(|_| "Runtime array is being modified")?;
                if let Some(budget) = budget.as_deref_mut() {
                    budget.charge(values.values.len())?;
                    budget.items(
                        pending
                            .len()
                            .saturating_add(values.values.len().saturating_mul(2))
                            .saturating_add(1),
                    )?;
                }
                pending.push(Step::Leave(id));
                for (i, value) in values.values.iter().enumerate().rev() {
                    pending.push(Step::Value(value.clone()));
                    if i > 0 {
                        pending.push(Step::Comma);
                    }
                }
            }
            Step::Value(RuntimeValue::Null | RuntimeValue::Undefined) => {}
            Step::Value(value) => {
                if let Some(budget) = budget.as_deref_mut() {
                    if let RuntimeValue::String(v) = &value {
                        budget.charge(v.len().saturating_mul(3))?;
                    } else {
                        value.coercion_work(budget)?;
                    }
                }
                if emit {
                    output.extend(value.units());
                }
            }
        }
    }
    Ok(output)
}
fn member(object: E, key: E, budget: &mut Budget) -> Result<E> {
    key.coercion_work(budget)?;
    let key = key.text();
    check_property(&key)?;
    budget.charge(key.len() + 1)?;
    Ok(match object {
        E::Null | E::Undefined => return Err("Cannot access property of null or undefined".into()),
        E::Regex(pattern) => E::Regex(pattern).get(&key).unwrap_or(E::Undefined),
        E::Color(c) => {
            return member(
                E::Object(Rc::new(std::cell::RefCell::new(c.borrow().properties()))),
                E::string(key),
                budget,
            );
        }
        E::Accessor(v) => {
            budget.charge(v.fields.borrow().len())?;
            E::Accessor(v).get(&key).unwrap_or(E::Undefined)
        }
        E::Set(v) => {
            budget.charge(v.borrow().fields.len())?;
            E::Set(v).get(&key).unwrap_or(E::Undefined)
        }
        E::Object(v) => {
            let v = v.borrow();
            budget.charge(v.len())?;
            v.iter()
                .rev()
                .find(|(k, _)| k.iter().copied().eq(key.encode_utf16()))
                .map(|(_, v)| v.clone())
                .unwrap_or(E::Undefined)
        }
        E::Array(v) => {
            budget.charge(v.borrow().fields.len() + key.len() + 1)?;
            E::Array(v).get(&key).unwrap_or(E::Undefined)
        }
        E::String(v) if key == "length" => E::Number(v.len() as f64),
        E::String(v) => key
            .parse::<usize>()
            .ok()
            .filter(|i| i.to_string() == key)
            .and_then(|i| v.get(i))
            .map(|v| E::String(vec![*v]))
            .unwrap_or(E::Undefined),
        _ => E::Undefined,
    })
}
fn strict(a: &E, b: &E) -> bool {
    match (a, b) {
        (E::Null, E::Null) | (E::Undefined, E::Undefined) => true,
        (E::Bool(a), E::Bool(b)) => a == b,
        (E::Number(a), E::Number(b)) => a == b,
        (E::String(a), E::String(b)) => a == b,
        (E::Array(a), E::Array(b)) => Rc::ptr_eq(a, b),
        (E::Object(a), E::Object(b)) => Rc::ptr_eq(a, b),
        (E::Date(a), E::Date(b)) => Rc::ptr_eq(a, b),
        (E::Regex(a), E::Regex(b)) => Rc::ptr_eq(a, b),
        (E::Color(a), E::Color(b)) => Rc::ptr_eq(a, b),
        (E::Accessor(a), E::Accessor(b)) => Rc::ptr_eq(a, b),
        (E::Set(a), E::Set(b)) => Rc::ptr_eq(a, b),
        _ => false,
    }
}
fn loose(a: &E, b: &E) -> bool {
    if strict(a, b) {
        return true;
    }
    if matches!(a, E::Null | E::Undefined) && matches!(b, E::Null | E::Undefined) {
        return true;
    }
    match (a, b) {
        (E::Bool(_), _) => loose(&E::Number(a.number()), b),
        (_, E::Bool(_)) => loose(a, &E::Number(b.number())),
        (E::String(_), E::Number(_)) | (E::Number(_), E::String(_)) => a.number() == b.number(),
        (
            E::Array(_) | E::Object(_) | E::Date(_) | E::Accessor(_) | E::Set(_),
            E::String(_) | E::Number(_),
        ) => loose(&E::string(a.text()), b),
        (
            E::String(_) | E::Number(_),
            E::Array(_) | E::Object(_) | E::Date(_) | E::Accessor(_) | E::Set(_),
        ) => loose(a, &E::string(b.text())),
        _ => false,
    }
}
fn int32(v: f64) -> i32 {
    if !v.is_finite() || v == 0. {
        0
    } else {
        v.trunc().rem_euclid(4294967296.) as u32 as i32
    }
}
pub(crate) fn binary(op: &str, a: E, b: E, budget: &mut Budget) -> Result<E> {
    if op == "===" || op == "!==" {
        return Ok(E::Bool(strict(&a, &b) == (op == "===")));
    }
    a.coercion_work(budget)?;
    b.coercion_work(budget)?;
    if matches!(op, "<" | ">" | "<=" | ">=") {
        let [a, b] = [a, b].map(|value| match value {
            E::Array(_) | E::Object(_) | E::Color(_) | E::Regex(_) | E::Accessor(_) | E::Set(_) => {
                E::String(value.units())
            }
            _ => value,
        });
        let cmp = match (&a, &b) {
            (E::String(a), E::String(b)) => Some(a.cmp(b)),
            _ => a.number().partial_cmp(&b.number()),
        };
        return Ok(E::Bool(cmp.is_some_and(|c| match op {
            "<" => c.is_lt(),
            ">" => c.is_gt(),
            "<=" => c.is_le(),
            _ => c.is_ge(),
        })));
    }
    let x = a.number();
    let y = b.number();
    Ok(match op {
        "+" if matches!(
            a,
            E::String(_) | E::Array(_) | E::Object(_) | E::Color(_) | E::Accessor(_) | E::Set(_)
        ) || matches!(
            b,
            E::String(_) | E::Array(_) | E::Object(_) | E::Color(_) | E::Accessor(_) | E::Set(_)
        ) =>
        {
            let mut a = a.units();
            let b = b.units();
            budget.charge(a.len().saturating_add(b.len()))?;
            a.extend(b);
            E::String(a)
        }
        "+" => E::Number(x + y),
        "-" => E::Number(x - y),
        "*" => E::Number(x * y),
        "/" => E::Number(x / y),
        "%" => E::Number(x % y),
        "in" => {
            let key = a.text();
            check_property(&key)?;
            E::Bool(match &b {
                E::Object(v) => v
                    .borrow()
                    .iter()
                    .any(|(k, _)| k.iter().copied().eq(key.encode_utf16())),
                E::Array(v) => {
                    budget.charge(v.borrow().fields.len() + key.len() + 1)?;
                    b.get(&key).is_some()
                }
                _ => return Err("Right operand of in must be an object".into()),
            })
        }
        "instanceof" => return Err("Right operand of instanceof must be callable".into()),
        "===" => E::Bool(strict(&a, &b)),
        "!==" => E::Bool(!strict(&a, &b)),
        "==" => E::Bool(loose(&a, &b)),
        "!=" => E::Bool(!loose(&a, &b)),
        "&" => E::Number((int32(x) & int32(y)) as f64),
        "|" => E::Number((int32(x) | int32(y)) as f64),
        "^" => E::Number((int32(x) ^ int32(y)) as f64),
        "<<" => E::Number(int32(x).wrapping_shl(int32(y) as u32 & 31) as f64),
        ">>" => E::Number(int32(x).wrapping_shr(int32(y) as u32 & 31) as f64),
        ">>>" => E::Number((int32(x) as u32).wrapping_shr(int32(y) as u32 & 31) as f64),
        _ => return Err(format!("Unsupported operator: {op}")),
    })
}
type CallHook<'a> = dyn Fn(&str, &[Value], &mut Budget) -> Result<Option<Value>> + 'a;
pub(crate) type RuntimeCallHook<'a> =
    dyn Fn(&str, &[RuntimeValue], &mut Budget) -> Result<Option<RuntimeValue>> + 'a;
fn run(
    node: &Node,
    vars: &BTreeMap<String, E>,
    budget: &mut Budget,
    depth: usize,
    call: &RuntimeCallHook<'_>,
) -> Result<E> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Expression nesting limit exceeded".into());
    }
    let mut next = |n| run(n, vars, budget, depth + 1, call);
    match node {
        Node::Literal(E::Regex(pattern)) => {
            budget.charge(pattern.source.len() + pattern.flags.len())?;
            let pattern = (**pattern).clone();
            pattern.last_index.set(0.);
            Ok(E::Regex(Rc::new(pattern)))
        }
        Node::Literal(v) => Ok(v.clone()),
        Node::Variable(n) => vars
            .get(n)
            .cloned()
            .or_else(|| constant(n).map(E::Number))
            .ok_or_else(|| format!("Unrecognized signal name: {n}")),
        Node::Array(v) => Ok(E::array(v.iter().map(&mut next).collect::<Result<_>>()?)),
        Node::Object(v) => Ok(E::object_utf16(
            v.iter()
                .map(|(k, n)| Ok((k.clone(), next(n)?)))
                .collect::<Result<Vec<_>>>()?,
        )),
        Node::Member(a, b) => {
            let a = next(a)?;
            let b = next(b)?;
            member(a, b, budget)
        }
        Node::Unary(op, n) => {
            let v = next(n)?;
            if op != "!" {
                v.coercion_work(budget)?;
            }
            Ok(match op.as_str() {
                "!" => E::Bool(!v.truthy()),
                "+" => E::Number(v.number()),
                "-" => E::Number(-v.number()),
                "~" => E::Number((!int32(v.number())) as f64),
                _ => unreachable!(),
            })
        }
        Node::Binary(op, a, b) => {
            let a = next(a)?;
            if op == "&&" && !a.truthy() || op == "||" && a.truthy() {
                return Ok(a);
            }
            let b = next(b)?;
            if op == "&&" || op == "||" {
                Ok(b)
            } else {
                binary(op, a, b, budget)
            }
        }
        Node::Conditional(c, a, b) => {
            let c = next(c)?;
            next(if c.truthy() { a } else { b })
        }
        Node::Call(name, args) if name == "if" => {
            if args.len() != 3 {
                return Err("if expects three arguments".into());
            }
            let c = next(&args[0])?;
            next(&args[if c.truthy() { 1 } else { 2 }])
        }
        Node::Call(name, args) => {
            let args = args.iter().map(&mut next).collect::<Result<Vec<_>>>()?;
            for arg in &args {
                arg.coercion_work(budget)?;
            }
            if let Some(value) = call(name, &args, budget)? {
                Ok(value)
            } else {
                functions::call(name, &args, budget)
            }
        }
    }
}

pub fn locale_call(
    name: &str,
    args: &[Value],
    locale: &Value,
    budget: &mut Budget,
) -> Result<Option<Value>> {
    if !["format", "timeFormat", "utcFormat", "timeParse", "utcParse"].contains(&name) {
        return Ok(None);
    }
    let args = args
        .iter()
        .map(|v| E::from_value(v, budget, 0))
        .collect::<Result<Vec<_>>>()?;
    let value = if name == "format" {
        format::format(
            args.first().unwrap_or(&E::Undefined),
            &args.get(1).unwrap_or(&E::Undefined).text(),
            locale.get("number").unwrap_or(&Value::Null),
            budget,
        )?
    } else {
        date::call(
            name,
            &args,
            locale.get("time").unwrap_or(&Value::Null),
            budget,
        )?
    };
    value.into_value(budget, 0).map(Some)
}
#[derive(Debug)]
pub struct Expression {
    node: Node,
    dependencies: Vec<String>,
    dataset_dependencies: Vec<String>,
    pub(crate) selection_unit_dependencies: Vec<String>,
    functions: Vec<String>,
    datum_fields: Vec<String>,
    dynamic_datum: bool,
    scale_dependencies: Vec<String>,
    dynamic_scale: bool,
}
impl Expression {
    pub fn parse(source: &str, budget: &mut Budget) -> Result<Self> {
        budget.charge(source.len())?;
        let mut lexer = Lexer::new(source);
        let current = lexer.next()?;
        let mut parser = Parser {
            lexer,
            current,
            budget,
            depth: 0,
        };
        let node = parser.expression(0)?;
        if parser.current != Token::End {
            return Err(format!("Unexpected token at {}", parser.lexer.position));
        }
        let mut dependencies = std::collections::BTreeSet::new();
        let mut dataset_dependencies = std::collections::BTreeSet::new();
        let mut selection_unit_dependencies = std::collections::BTreeSet::new();
        let mut functions = std::collections::BTreeSet::new();
        let mut datum_fields = std::collections::BTreeSet::new();
        let mut dynamic_datum = false;
        let mut scale_dependencies = std::collections::BTreeSet::new();
        let mut dynamic_scale = false;
        let mut pending = vec![&node];
        while let Some(node) = pending.pop() {
            budget.charge(1)?;
            match node {
                Node::Variable(name) => {
                    dependencies.insert(name.clone());
                }
                Node::Array(nodes) => pending.extend(nodes),
                Node::Call(name, nodes) => {
                    functions.insert(name.clone());
                    if [
                        "data",
                        "indata",
                        "treePath",
                        "treeAncestors",
                        "vlSelectionResolve",
                        "vlSelectionTest",
                        "vlSelectionIdTest",
                    ]
                    .contains(&name.as_str())
                    {
                        let Some(Node::Literal(dataset)) = nodes.first() else {
                            return Err(format!("First argument to {name} must be a literal"));
                        };
                        if name == "indata" && !matches!(nodes.get(1), Some(Node::Literal(_))) {
                            return Err("Second argument to indata must be a literal".into());
                        }
                        dataset_dependencies.insert(dataset.text());
                        if name.starts_with("vlSelection")
                            && matches!(nodes.last(), Some(Node::Literal(value)) if value == &RuntimeValue::string("intersect"))
                        {
                            selection_unit_dependencies.insert(dataset.text());
                        }
                    }
                    if [
                        "scale",
                        "invert",
                        "bandwidth",
                        "domain",
                        "range",
                        "gradient",
                        "geoArea",
                        "geoBounds",
                        "geoCentroid",
                        "geoScale",
                        "geoTranslate",
                    ]
                    .contains(&name.as_str())
                    {
                        if let Some(Node::Literal(scale)) = nodes.first() {
                            scale_dependencies.insert(scale.text());
                        } else {
                            dynamic_scale = true;
                        }
                    }
                    pending.extend(nodes);
                }
                Node::Object(nodes) => pending.extend(nodes.iter().map(|(_, node)| node)),
                Node::Unary(_, node) => pending.push(node),
                Node::Member(a, b) => {
                    if matches!(a.as_ref(),Node::Variable(name) if name=="datum") {
                        if let Node::Literal(value) = b.as_ref() {
                            datum_fields.insert(value.text());
                        } else {
                            dynamic_datum = true;
                        }
                    }
                    pending.push(a);
                    pending.push(b);
                }
                Node::Binary(_, a, b) => {
                    pending.push(a);
                    pending.push(b);
                }
                Node::Conditional(a, b, c) => {
                    pending.push(a);
                    pending.push(b);
                    pending.push(c);
                }
                Node::Literal(_) => {}
            }
        }
        Ok(Self {
            node,
            dependencies: dependencies.into_iter().collect(),
            dataset_dependencies: dataset_dependencies.into_iter().collect(),
            selection_unit_dependencies: selection_unit_dependencies.into_iter().collect(),
            functions: functions.into_iter().collect(),
            datum_fields: datum_fields.into_iter().collect(),
            dynamic_datum,
            scale_dependencies: scale_dependencies.into_iter().collect(),
            dynamic_scale,
        })
    }
    pub(crate) fn evaluate_runtime(
        &self,
        variables: &BTreeMap<String, RuntimeValue>,
        budget: &mut Budget,
        call: &RuntimeCallHook<'_>,
    ) -> Result<RuntimeValue> {
        run(&self.node, variables, budget, 0, call)
    }
    pub fn dependencies(&self) -> &[String] {
        &self.dependencies
    }
    pub fn dataset_dependencies(&self) -> &[String] {
        &self.dataset_dependencies
    }
    pub fn datum_fields(&self) -> &[String] {
        &self.datum_fields
    }
    pub fn has_dynamic_datum_access(&self) -> bool {
        self.dynamic_datum
    }
    pub(crate) fn scale_dependencies(&self) -> Option<&[String]> {
        if self.dynamic_scale {
            None
        } else {
            Some(&self.scale_dependencies)
        }
    }
    pub fn functions(&self) -> &[String] {
        &self.functions
    }
    pub fn evaluate(
        &self,
        variables: &BTreeMap<String, Value>,
        budget: &mut Budget,
        call: &CallHook<'_>,
    ) -> Result<Value> {
        let vars = self
            .dependencies
            .iter()
            .filter_map(|k| variables.get(k).map(|v| (k, v)))
            .map(|(k, v)| Ok((k.clone(), E::from_value(v, budget, 0)?)))
            .collect::<Result<BTreeMap<_, _>>>()?;
        self.evaluate_runtime(&vars, budget, &|name, args, budget| {
            let values = args
                .iter()
                .cloned()
                .map(|value| value.into_value(budget, 0))
                .collect::<Result<Vec<_>>>()?;
            call(name, &values, budget)?
                .as_ref()
                .map(|value| RuntimeValue::from_value(value, budget, 0))
                .transpose()
        })?
        .into_value(budget, 0)
    }
}
pub fn evaluate_with(
    source: &str,
    variables: &BTreeMap<String, Value>,
    budget: &mut Budget,
    call: &CallHook<'_>,
) -> Result<Value> {
    Expression::parse(source, budget)?.evaluate(variables, budget, call)
}
pub fn evaluate(
    source: &str,
    variables: &BTreeMap<String, Value>,
    budget: &mut Budget,
) -> Result<Value> {
    evaluate_with(source, variables, budget, &|_, _, _| Ok(None))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn span_matches_recorded_empty_and_array_like_values() {
        for (source, expected) in [
            ("span(null)", 0.),
            ("span({}.missing)", 0.),
            ("span([])", 0.),
            ("span([5])", 0.),
            ("span([2,8])", 6.),
            ("span([8,2])", -6.),
            ("span([0/0,2])", 0.),
            ("span([null,3])", 3.),
            ("span('123')", 2.),
            ("span('bad')", 0.),
            ("span(3)", 0.),
            ("span({0:2,1:7,length:2})", 5.),
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(10000, 1000)).unwrap(),
                Value::Number(expected),
                "{source}"
            );
        }
    }
    #[test]
    fn regex_indices_flag_and_metadata_match_vega() {
        for source in [
            "regexp('a','d').hasIndices",
            "!regexp('a').hasIndices",
            "regexp('a','ygd').flags === 'dgy'",
            "test(regexp('a','dg'),'ba')",
            "(/a/d).hasIndices",
            "!(/a/).unicodeSets",
            "replace('aba', /a/dg, 'x') === 'xbx'",
        ] {
            assert_eq!(eval(source), Value::Bool(true), "{source}");
        }
        assert!(
            evaluate(
                "regexp('a','dd')",
                &BTreeMap::new(),
                &mut Budget::new(10000, 1000)
            )
            .is_err()
        );
    }
    fn eval(source: &str) -> Value {
        evaluate(source, &BTreeMap::new(), &mut Budget::new(100_000, 100_000)).unwrap()
    }
    #[test]
    fn compiled_expression_converts_only_referenced_variables() {
        let mut budget = Budget::new(1000, 1000);
        let expr = Expression::parse("datum.x + scale('x', offset)", &mut budget).unwrap();
        assert_eq!(
            expr.dependencies(),
            &["datum".to_string(), "offset".to_string()]
        );
        let variables = BTreeMap::from([
            (
                "datum".into(),
                crate::value::object([("x".into(), Value::Number(2.))]),
            ),
            ("offset".into(), Value::Number(3.)),
            ("unused".into(), Value::Array(vec![Value::Null; 10000])),
        ]);
        assert_eq!(
            expr.evaluate(&variables, &mut budget, &|name, args, _| Ok(
                if name == "scale" {
                    Some(args[1].clone())
                } else {
                    None
                }
            ))
            .unwrap(),
            Value::Number(5.)
        );
    }
    #[test]
    fn date_parse_accepts_named_month_slash_and_rfc_inputs() {
        for (source, expected) in [
            ("Jan 1 2005", 1104537600000.),
            ("January 1, 2000", 946684800000.),
            ("1 Jan 2005", 1104537600000.),
            ("01/02/2005", 1104624000000.),
            ("2005/01/02", 1104624000000.),
            ("12/31/99", 946598400000.),
            ("Thu, 01 Jan 1970 00:00:00 GMT", 0.),
            ("Wed, 09 Aug 1995 00:00:00 GMT+0200", 807919200000.),
            ("December 17, 1995 03:24:00 PST", 819199440000.),
            ("Jan 1 2005 3:24 PM", 1104593040000.),
        ] {
            assert_eq!(
                eval(&format!("time(toDate('{source}'))")),
                Value::Number(expected),
                "{source}"
            );
        }
        assert_eq!(eval("isNaN(time(toDate('not a date')))"), Value::Bool(true));
    }
    #[test]
    fn literal_dataset_dependencies_are_derived_from_the_ast() {
        let expression = Expression::parse(
            "length(data('later')) + indata('seen', 'x', datum.x)",
            &mut Budget::new(1000, 100),
        )
        .unwrap();
        assert_eq!(
            expression.dataset_dependencies(),
            &["later".to_string(), "seen".to_string()]
        );
    }
    #[test]
    fn operators_and_precedence() {
        assert_eq!(eval("2 + 3 * 4"), Value::Number(14.0));
        assert_eq!(eval("(2 + 3) * 4"), Value::Number(20.0));
        assert_eq!(eval("-1 >>> 1"), Value::Number(2147483647.0));
        assert_eq!(
            eval("'3' + 4"),
            Value::String("34".encode_utf16().collect())
        );
        assert_eq!(eval("'3' == 3"), Value::Bool(true));
        assert_eq!(eval("'3' === 3"), Value::Bool(false));
    }
    #[test]
    fn lazy_branches() {
        assert_eq!(eval("false && null.x"), Value::Bool(false));
        assert_eq!(eval("true || null.x"), Value::Bool(true));
        assert_eq!(eval("if(true, 7, null.x)"), Value::Number(7.0));
        assert_eq!(eval("false ? null.x : 9"), Value::Number(9.0));
    }
    #[test]
    fn literals_and_members() {
        assert_eq!(eval("{a: [1, 2, 3]}.a[1]"), Value::Number(2.0));
        assert_eq!(eval("length('𝄞')"), Value::Number(2.0));
        assert_eq!(
            eval("'a\\n\\u0042\\x43'"),
            Value::String("a\nBC".encode_utf16().collect())
        );
        let variables = BTreeMap::from([(
            "datum".into(),
            Value::Object(vec![("x".encode_utf16().collect(), Value::Number(6.0))]),
        )]);
        assert_eq!(
            evaluate("datum.x * 2", &variables, &mut Budget::new(1000, 1000)).unwrap(),
            Value::Number(12.0)
        );
    }
    #[test]
    fn rejects_host_access_and_non_expression_syntax() {
        for source in [
            "process.exit()",
            "new Date()",
            "x = 3",
            "1; 2",
            "(()=>1)()",
            "datum.constructor",
            "{__proto__: 1}",
        ] {
            assert!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(1000, 1000)).is_err(),
                "{source}"
            );
        }
    }
    #[test]
    fn budgets_work_and_allocations() {
        assert!(
            evaluate(
                "sequence(1000000000)",
                &BTreeMap::new(),
                &mut Budget::new(1000, 1000)
            )
            .is_err()
        );
        assert!(evaluate("1 + 2", &BTreeMap::new(), &mut Budget::new(1, 1000)).is_err());
    }
}

#[cfg(test)]
mod builtin_tests {
    use super::*;
    fn eval(source: &str) -> Value {
        evaluate(source, &BTreeMap::new(), &mut Budget::new(100_000, 10_000)).unwrap()
    }
    #[test]
    fn math_types_and_sequence_functions() {
        for (source, expected) in [
            ("pow(2, 5)", 32.),
            ("clamp(8, 1, 4)", 4.),
            ("hypot(3,4)", 5.),
            ("length(sequence(1,8,2))", 4.),
            ("span([3,6,10])", 7.),
            ("lerp([2,8],0.5)", 5.),
            ("parseInt('12px')", 12.),
            ("parseFloat('  -1.25e2px')", -125.),
        ] {
            assert_eq!(eval(source), Value::Number(expected), "{source}")
        }
        for source in [
            "isNaN(NaN)",
            "!isFinite('3')",
            "isArray([])",
            "!isDefined({}.missing)",
            "isValid(0)",
            "inrange(2,[1,3])",
            "isDate(datetime(2020,0,1))",
        ] {
            assert_eq!(eval(source), Value::Bool(true), "{source}")
        }
        assert_eq!(
            eval("reverse(sort([3,1,2]))"),
            Value::Array(vec![
                Value::Number(3.),
                Value::Number(2.),
                Value::Number(1.)
            ])
        );
    }
    #[test]
    fn strings_are_utf16_and_arrays_are_non_mutating() {
        assert_eq!(
            eval("join(slice(['a','b','c'],1),'-')"),
            crate::value::string("b-c")
        );
        assert_eq!(eval("substring('abcd',3,1)"), crate::value::string("bc"));
        assert_eq!(eval("substring('𝄞',0,1)"), Value::String(vec![0xd834]));
        assert_eq!(
            eval("replace('abcabc','ab','x')"),
            crate::value::string("xcabc")
        );
        assert_eq!(eval("indexof('𝄞x','x')"), Value::Number(2.));
        assert_eq!(eval("btoa('hello')"), crate::value::string("aGVsbG8="));
        assert_eq!(eval("atob('aGVsbG8=')"), crate::value::string("hello"));
        assert_eq!(
            eval("encodeURIComponent('a/é')"),
            crate::value::string("a%2F%C3%A9")
        );
    }
    #[test]
    fn utc_date_arithmetic() {
        assert_eq!(eval("utc(1970,0,1)"), Value::Number(0.));
        assert_eq!(eval("utc(2000,1,29)"), Value::Number(951782400000.));
        assert_eq!(eval("utcmonth(utc(2020,12,1))"), Value::Number(0.));
        assert_eq!(eval("utcday(utc(1970,0,1))"), Value::Number(4.));
        assert_eq!(eval("utcdayofyear(utc(2020,11,31))"), Value::Number(366.));
        assert_eq!(
            eval("utcFormat(utc(2020,1,29,13,4,5),'%Y-%m-%d %H:%M:%S')"),
            crate::value::string("2020-02-29 13:04:05")
        );
    }

    #[test]
    fn date_constructor_arguments_match_recorded_reference() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/datetime-arguments-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        assert_eq!(cases.len(), 25);
        let mut failures = Vec::new();
        for case in cases {
            let Value::Array(fields) = case else { panic!() };
            let source = crate::value::text(&fields[0]);
            let actual = eval(&source);
            if actual != fields[1] {
                failures.push(format!("{source}: {actual:?} != {:?}", fields[1]));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}

#[cfg(test)]
mod reference_tests {
    use super::*;
    #[test]
    fn recorded_upstream_edge_cases() {
        for (source, expected) in [
            ("lastindexof([1],1,-9)", Value::Number(-1.)),
            (
                "pad('x',5,'ab','center')",
                crate::value::string("ababxabab"),
            ),
            ("sequence(1,2,0)", Value::Array(vec![])),
            (
                "clampRange([5,1],0,3)",
                Value::Array(vec![Value::Number(0.), Value::Number(3.)]),
            ),
            ("flush([3,1],1,0,'L','R','C')", crate::value::string("L")),
            ("bandspace(0,0,0)", Value::Number(0.)),
            ("quantileNormal(0.5)", Value::Number(0.)),
            ("cumulativeNormal(0)", Value::Number(0.5)),
            ("interpolateLinear([0,10,0],0.5)", Value::Number(10.)),
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100_000, 10_000)).unwrap(),
                expected,
                "{source}"
            )
        }
        for source in ["Infinity", "undefined", "++1", "--1"] {
            assert!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(1000, 1000)).is_err(),
                "{source}"
            )
        }
    }
    #[test]
    fn compiled_expressions_reuse_ast_and_call_scene_functions() {
        let mut budget = Budget::new(10000, 1000);
        let expression = Expression::parse("scale('x', n)+1", &mut budget).unwrap();
        let multiplier = 3.;
        let hook = |name: &str, args: &[Value], _: &mut Budget| {
            Ok(if name == "scale" {
                Some(Value::Number(crate::value::number(&args[1]) * multiplier))
            } else {
                None
            })
        };
        for n in [1., 2., 3.] {
            assert_eq!(
                expression
                    .evaluate(
                        &BTreeMap::from([("n".into(), Value::Number(n))]),
                        &mut budget,
                        &hook
                    )
                    .unwrap(),
                Value::Number(n * 3. + 1.)
            )
        }
    }
}

#[cfg(test)]
mod format_tests {
    use super::*;
    #[test]
    fn numeric_format_specifiers() {
        for (source, expected) in [
            ("format(-1234.56,',.1f')", "−1,234.6"),
            ("format(0.125,'.1%')", "12.5%"),
            ("format(12345,'.3s')", "12.3k"),
            ("format(255,'#x')", "0xff"),
            ("format(3,'05d')", "00003"),
            ("format(12.5,'$.2f')", "$12.50"),
            ("format(-12.5,'($.2f')", "($12.50)"),
            ("format(1200,'.2e')", "1.20e+3"),
            ("format(0.0001,'.2s')", "100µ"),
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100_000, 10_000)).unwrap(),
                crate::value::string(expected),
                "{source}"
            );
        }
    }
}

#[cfg(test)]
mod boundary_tests {
    use super::*;
    #[test]
    fn compiled_literal_output_and_hook_copies_charge_budget() {
        let mut setup = Budget::new(10000, 1000);
        let literal = Expression::parse(&format!("'{}'", "x".repeat(100)), &mut setup).unwrap();
        assert!(
            literal
                .evaluate(&BTreeMap::new(), &mut Budget::new(10, 1000), &|_, _, _| Ok(
                    None
                ))
                .is_err()
        );
        let array = Expression::parse("sequence(100)", &mut setup).unwrap();
        assert!(
            array
                .evaluate(
                    &BTreeMap::new(),
                    &mut Budget::new(150, 1000),
                    &|_, _, _| Ok(None)
                )
                .is_err()
        );
    }
    #[test]
    fn malformed_dates_are_invalid_and_membership_is_supported() {
        for source in [
            "isNaN(time('2020-xx-01'))",
            "isNaN(time('2020-01-01Tbad'))",
            "'x' in {x:1}",
            "!(1 in [3])",
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(10000, 1000)).unwrap(),
                Value::Bool(true),
                "{source}"
            );
        }
    }
}

#[cfg(test)]
mod color_tests {
    use super::*;
    #[test]
    fn color_channels_conversion_and_contrast() {
        for (source, value) in [
            ("rgb('rebeccapurple').r", 102.),
            ("hsl('red').h", 0.),
            ("rgb(hsl(120,1,0.5)).g", 255.),
            ("luminance('white')", 1.),
            ("contrast('black','white')", 21.),
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100000, 1000)).unwrap(),
                Value::Number(value),
                "{source}"
            )
        }
        assert_eq!(
            evaluate(
                "toString(rgb(255,0,0))",
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000)
            )
            .unwrap(),
            crate::value::string("rgb(255, 0, 0)")
        );
        let value = evaluate(
            "rgb(lab('red')).r",
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert!((crate::value::number(&value) - 255.).abs() < 0.001);
    }
}

#[cfg(test)]
mod regexp_tests {
    use super::*;
    #[test]
    fn regexp_constructor_validates_arguments_and_escapes_its_source() {
        for (source, expected) in [
            ("regexp('').source", "(?:)"),
            ("regexp('a/b').source", "a\\/b"),
            ("regexp('[a/b]').source", "[a/b]"),
            ("regexp('a\\nb').source", "a\\nb"),
            ("regexp('a\\rb').source", "a\\rb"),
            ("regexp('\\u2028\\u2029').source", "\\u2028\\u2029"),
            ("regexp(regexp('a/b','g')).source", "a\\/b"),
            ("regexp(regexp('a','g'), {}.missing).flags", "g"),
            ("regexp('a', {}.missing).flags", ""),
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100000, 10000)).unwrap(),
                crate::value::string(expected),
                "{source}"
            );
        }
        for source in ["regexp()", "regexp(null)", "regexp(1)", "regexp({})"] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100000, 10000)).unwrap_err(),
                "Please pass a string or RegExp argument to regexp.",
                "{source}"
            );
        }
        for source in ["regexp('a',null)", "regexp('a',1)", "regexp('a',{})"] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100000, 10000)).unwrap_err(),
                "Please pass a string flags argument to regexp.",
                "{source}"
            );
        }
    }
    #[test]
    fn regexp_source_escaping_is_idempotent_and_bounded() {
        for (source, expected) in [
            ("", "(?:)"),
            (r"a\/b", r"a\/b"),
            (r"[\/]", r"[\/]"),
            (r"\\/", r"\\\/"),
            ("\\\n", "\\n"),
            ("\u{2028}", "\\u2028"),
        ] {
            let mut budget = Budget::new(100000, 10000);
            let pattern = regex::Pattern::compile(source, "", &mut budget).unwrap();
            assert_eq!(pattern.source, expected);
            assert_eq!(
                regex::Pattern::compile(&pattern.source, "", &mut budget)
                    .unwrap()
                    .source,
                expected
            );
        }
        assert!(regex::Pattern::compile("/", "", &mut Budget::new(1000, 1)).is_err());
        assert!(regex::Pattern::compile("", "", &mut Budget::new(1000, 3)).is_err());
    }
    #[test]
    fn regexp_literals_flags_groups_and_quantifiers() {
        for source in [
            "test(/^ab+c$/i,'ABBC')",
            "test(regexp('^[0-9]{2,3}$'),'123')",
            "test(/(ab|a)b/,'ab')",
            "test(/\\bcat\\b/,'a cat!')",
            "!test(/^[^x]+$/,'x')",
            "test(/^(a+)b\\1$/,'aabaa')",
            "test(/foo(?=bar)/,'foobar')",
            "isRegExp(/a/g)",
        ] {
            assert_eq!(
                evaluate(source, &BTreeMap::new(), &mut Budget::new(100000, 10000)).unwrap(),
                Value::Bool(true),
                "{source}"
            );
        }
        assert_eq!(
            evaluate(
                "replace('a12b34', /([0-9]+)/g, '<$1>')",
                &BTreeMap::new(),
                &mut Budget::new(100000, 10000)
            )
            .unwrap(),
            crate::value::string("a<12>b<34>")
        );
        assert_eq!(
            evaluate(
                "join(split('a,b;c', /[,;]/), '|')",
                &BTreeMap::new(),
                &mut Budget::new(100000, 10000)
            )
            .unwrap(),
            crate::value::string("a|b|c")
        );
    }
    #[test]
    fn regex_backtracking_and_repetition_are_bounded() {
        assert!(
            evaluate(
                "test(/(a+)+b/,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')",
                &BTreeMap::new(),
                &mut Budget::new(1000, 1000)
            )
            .is_err()
        );
        assert!(
            evaluate(
                "test(/a{1000000000}/,'a')",
                &BTreeMap::new(),
                &mut Budget::new(1000, 1000)
            )
            .is_err()
        );
    }
}

#[cfg(test)]
mod locale_tests {
    use super::*;
    #[test]
    fn numeric_and_time_locales_are_applied_during_formatting() {
        let locale=mcp_protocol_rust::json::parse(br#"{"number":{"decimal":",","thousands":".","grouping":[3],"currency":[""," EUR"]},"time":{"months":["Januar","Februar","M\u00e4rz","April","Mai","Juni","Juli","August","September","Oktober","November","Dezember"]}}"#,Default::default()).unwrap();
        let mut budget = Budget::new(100000, 1000);
        let expression = Expression::parse(
            "format(1234.5,',.1f')+' '+utcFormat(utc(2020,0,1),'%B')",
            &mut budget,
        )
        .unwrap();
        let result = expression
            .evaluate(&BTreeMap::new(), &mut budget, &|name, args, budget| {
                locale_call(name, args, &locale, budget)
            })
            .unwrap();
        assert_eq!(result, crate::value::string("1.234,5 Januar"));
        assert_eq!(
            locale_call(
                "format",
                &[Value::Number(1234.5), crate::value::string("$,.2f")],
                &locale,
                &mut budget
            )
            .unwrap(),
            Some(crate::value::string("1.234,50 EUR"))
        );
        assert_eq!(
            locale_call(
                "utcParse",
                &[
                    crate::value::string("1 Januar 2020"),
                    crate::value::string("%d %B %Y")
                ],
                &locale,
                &mut budget
            )
            .unwrap(),
            Some(Value::Number(1577836800000.))
        );
    }
}

#[cfg(test)]
mod runtime_tests {
    use super::*;
    #[test]
    fn runtime_evaluation_preserves_identity_and_special_values_without_json_roundtrip() {
        let mut budget = Budget::new(10000, 1000);
        let source = Value::Object(vec![(vec![120], Value::Number(1.))]);
        let datum = RuntimeValue::from_value(&source, &mut budget, 0).unwrap();
        let other = RuntimeValue::from_value(&source, &mut budget, 0).unwrap();
        let mut vars = BTreeMap::from([
            ("datum".into(), datum.clone()),
            ("src".into(), datum),
            ("other".into(), other),
        ]);
        let expr = Expression::parse("datum===src && datum!==other", &mut budget).unwrap();
        assert!(matches!(
            expr.evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                .unwrap(),
            RuntimeValue::Bool(true)
        ));
        let date = Expression::parse("datetime(2020,0,1)", &mut budget)
            .unwrap()
            .evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
            .unwrap();
        vars.insert("saved".into(), date.clone());
        vars.insert("alias".into(), date);
        let expr = Expression::parse(
            "isDate(saved) && saved===alias && saved!==datetime(2020,0,1)",
            &mut budget,
        )
        .unwrap();
        assert!(matches!(
            expr.evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                .unwrap(),
            RuntimeValue::Bool(true)
        ));
        let regex = Expression::parse("regexp('a','i')", &mut budget)
            .unwrap()
            .evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
            .unwrap();
        vars.insert("saved".into(), regex.clone());
        vars.insert("alias".into(), regex);
        let expr = Expression::parse("saved===alias && test(saved,'A')", &mut budget).unwrap();
        assert!(matches!(
            expr.evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                .unwrap(),
            RuntimeValue::Bool(true)
        ));
    }
    #[test]
    fn changing_runtime_datum_fields_does_not_copy_shared_arrays() {
        let mut budget = Budget::new(10000, 2000);
        let grid = RuntimeValue::array(vec![RuntimeValue::Number(1.); 1000]);
        let RuntimeValue::Array(values) = grid.clone() else {
            panic!()
        };
        let mut datum = RuntimeValue::Object(Rc::new(std::cell::RefCell::new(vec![(
            "values".encode_utf16().collect(),
            grid,
        )])));
        datum
            .set_field("$value", RuntimeValue::Number(2.), &mut budget)
            .unwrap();
        let RuntimeValue::Object(fields) = datum else {
            panic!()
        };
        let fields = fields.borrow();
        let RuntimeValue::Array(cloned) = &fields[0].1 else {
            panic!()
        };
        assert!(Rc::ptr_eq(&values, cloned));
    }
}
#[cfg(test)]
mod mutable_alias_tests {
    use super::*;
    #[test]
    fn runtime_object_aliases_observe_field_mutations() {
        let mut budget = Budget::new(1000, 100);
        let mut datum = RuntimeValue::from_value(
            &crate::value::object([("x".into(), Value::Number(1.))]),
            &mut budget,
            0,
        )
        .unwrap();
        let vars = BTreeMap::from([
            ("datum".into(), datum.clone()),
            ("saved".into(), datum.clone()),
        ]);
        datum
            .set_field("x", RuntimeValue::Number(7.), &mut budget)
            .unwrap();
        let e = Expression::parse("saved===datum && saved.x===7", &mut budget).unwrap();
        assert!(matches!(
            e.evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                .unwrap(),
            RuntimeValue::Bool(true)
        ));
    }
}
#[cfg(test)]
mod access_tests {
    use super::*;
    #[test]
    fn duplicate_object_keys_keep_the_last_value_and_first_key_position() {
        let mut budget = Budget::new(10000, 1000);
        let expression = Expression::parse("{a: 1, b: 2, a: 3}", &mut budget).unwrap();
        let literal = expression
            .evaluate_runtime(&BTreeMap::new(), &mut budget, &|_, _, _| Ok(None))
            .unwrap();
        let input = Value::Object(vec![
            (vec![97], Value::Number(1.)),
            (vec![98], Value::Number(2.)),
            (vec![97], Value::Number(3.)),
        ]);
        let decoded = RuntimeValue::from_value(&input, &mut budget, 0).unwrap();
        for value in [
            literal,
            decoded,
            RuntimeValue::object([
                ("a".into(), RuntimeValue::Number(1.)),
                ("b".into(), RuntimeValue::Number(2.)),
                ("a".into(), RuntimeValue::Number(3.)),
            ]),
        ] {
            assert_eq!(value.get("a"), Some(RuntimeValue::Number(3.)));
            let json = value.clone().into_value(&mut budget, 0).unwrap();
            assert_eq!(
                json,
                Value::Object(vec![
                    (vec![97], Value::Number(3.)),
                    (vec![98], Value::Number(2.))
                ])
            );
            let wire = transport::encode(&value, &mut budget).unwrap();
            assert!(
                transport::GraphTracker::default()
                    .decode(&wire, &mut budget)
                    .is_ok()
            );
        }
    }
    #[test]
    fn runtime_field_paths_share_nested_object_identity() {
        let mut budget = Budget::new(1000, 100);
        let child = RuntimeValue::object([("a.b".into(), RuntimeValue::Number(7.))]);
        let value =
            RuntimeValue::object([("list".into(), RuntimeValue::array(vec![child.clone()]))]);
        let selected = value.field("list[0]");
        assert!(strict(&selected, &child));
        assert!(matches!(selected.field("a\\.b"), RuntimeValue::Number(7.)));
        let mut alias = value.field("list[0]");
        alias
            .set_field("new", RuntimeValue::Bool(true), &mut budget)
            .unwrap();
        assert!(matches!(
            value.field("list[0].new"),
            RuntimeValue::Bool(true)
        ));
        assert!(matches!(value.field("missing"), RuntimeValue::Undefined));
        assert_eq!(value.get("list").unwrap().as_array().unwrap().len(), 1);
    }
}

#[cfg(test)]
mod function_dependencies_tests {
    use super::*;
    #[test]
    fn data_family_accepts_literals_and_rejects_dynamic_dataset_arguments() {
        let mut budget = Budget::new(100000, 1000);
        for (source, name) in [
            ("data('rows')", "rows"),
            ("data(null)", "null"),
            ("data(0)", "0"),
            ("treePath(true,1,2)", "true"),
            ("treeAncestors(2,1)", "2"),
            ("indata(0,false,1)", "0"),
        ] {
            let expr = Expression::parse(source, &mut budget).unwrap();
            assert_eq!(expr.dataset_dependencies(), [name.to_owned()], "{source}");
        }
        for source in [
            "data(name)",
            "data('a'+'b')",
            "data(-1)",
            "data(undefined)",
            "treePath(name,1,2)",
            "treeAncestors(datum.name,1)",
            "indata(name,'x',1)",
            "indata('rows',field,1)",
            "data()",
            "indata('rows')",
        ] {
            let error = Expression::parse(source, &mut budget).unwrap_err();
            assert!(error.contains("literal"), "{source}: {error}");
        }
    }

    #[test]
    fn function_dependencies_come_from_nested_calls_not_strings() {
        let mut budget = Budget::new(10000, 100);
        let expr = Expression::parse(
            "scale('x', max(dataset, data('rows')[0].x)) + 'geoArea()'",
            &mut budget,
        )
        .unwrap();
        assert_eq!(expr.functions(), ["data", "max", "scale"]);
        assert_eq!(expr.dataset_dependencies(), ["rows"]);
        assert_eq!(expr.dependencies(), ["dataset"]);
    }
}

#[cfg(test)]
mod cyclic_coercion_tests {
    use super::RuntimeValue as R;
    use super::*;

    #[test]
    fn relational_operators_match_recorded_primitive_coercion() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/relational-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = crate::value::text(case.get("expression").unwrap());
            let actual =
                evaluate(&source, &BTreeMap::new(), &mut Budget::new(100_000, 10_000)).unwrap();
            let expected = case.get("expected").unwrap();
            if &actual != expected {
                failures.push(format!("{source}: {actual:?} != {expected:?}"));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn relational_regex_coercion_is_precharged_directly_and_inside_arrays() {
        let mut setup = Budget::new(100_000, 10000);
        let pattern = Rc::new(regex::Pattern::compile(&"é".repeat(256), "gi", &mut setup).unwrap());
        pattern.last_index.set(7.);
        for value in [
            R::Regex(pattern.clone()),
            R::array(vec![R::Regex(pattern.clone())]),
        ] {
            for op in ["<", ">", "<=", ">="] {
                let mut budget = Budget::new(10000, 1000);
                let actual = binary(op, value.clone(), R::string("z"), &mut budget).unwrap();
                let used = 10000 - budget.remaining;
                assert!(used >= pattern.source.len() + pattern.flags.len() + 2);
                assert_eq!(actual, R::Bool(matches!(op, "<" | "<=")));
                assert_eq!(
                    binary(
                        op,
                        value.clone(),
                        R::string("z"),
                        &mut Budget::new(used, 1000)
                    )
                    .unwrap(),
                    actual
                );
                assert!(
                    binary(
                        op,
                        value.clone(),
                        R::string("z"),
                        &mut Budget::new(used - 1, 1000)
                    )
                    .unwrap_err()
                    .contains("operation limit")
                );
                assert_eq!(pattern.last_index.get(), 7.);
            }
        }
    }

    #[test]
    fn array_string_coercion_preserves_recorded_utf16_units() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/array-utf16-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = crate::value::text(case.get("expression").unwrap());
            let actual =
                evaluate(&source, &BTreeMap::new(), &mut Budget::new(100_000, 10_000)).unwrap();
            let expected = case.get("expected").unwrap();
            if &actual != expected {
                failures.push(format!("{source}: {actual:?} != {expected:?}"));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn array_utf16_aliases_cycles_and_coercion_limits_are_preserved() {
        let child = R::array(vec![R::String(vec![0xd800])]);
        let shared = R::array(vec![child.clone(), child.clone()]);
        assert_eq!(shared.units(), vec![0xd800, 44, 0xd800]);
        assert_eq!(shared.get("0"), Some(child.clone()));
        assert_eq!(shared.get("1"), Some(child));
        let mut setup = Budget::new(10000, 1000);
        let mut first = R::array(vec![R::String(vec![0xd800]), R::Null]);
        let mut second = R::array(vec![R::String(vec![0xdfff]), first.clone()]);
        first.set_field("1", second.clone(), &mut setup).unwrap();
        assert_eq!(first.units(), vec![0xd800, 44, 0xdfff, 44]);
        first.set_field("1", R::Null, &mut setup).unwrap();
        second.set_field("1", R::Null, &mut setup).unwrap();
        let mut sparse = R::array(vec![R::String(vec![0xd800])]);
        sparse.set_field("3", R::Undefined, &mut setup).unwrap();
        assert_eq!(sparse.units(), vec![0xd800, 44, 44, 44]);
        assert_eq!(sparse.get("1"), None);
        assert_eq!(sparse.get("3"), Some(R::Undefined));
        let mut budget = Budget::new(1000, 1000);
        shared.coercion_work(&mut budget).unwrap();
        let used = 1000 - budget.remaining;
        shared.coercion_work(&mut Budget::new(used, 1000)).unwrap();
        assert!(
            shared
                .coercion_work(&mut Budget::new(used - 1, 1000))
                .unwrap_err()
                .contains("operation limit")
        );
        assert!(
            shared
                .coercion_work(&mut Budget::new(1000, 2))
                .unwrap_err()
                .contains("item limit")
        );
        assert_eq!(shared.units(), vec![0xd800, 44, 0xd800]);
    }
    #[test]
    fn compiled_regex_literals_create_fresh_state_on_each_evaluation() {
        let mut budget = Budget::new(10000, 1000);
        let expression = Expression::parse("test(/a/g, 'a')", &mut budget).unwrap();
        for _ in 0..3 {
            assert_eq!(
                expression
                    .evaluate_runtime(&BTreeMap::new(), &mut budget, &|_, _, _| Ok(None))
                    .unwrap(),
                R::Bool(true)
            );
        }
        let expression = Expression::parse("/a/g", &mut budget).unwrap();
        let first = expression
            .evaluate_runtime(&BTreeMap::new(), &mut budget, &|_, _, _| Ok(None))
            .unwrap();
        let second = expression
            .evaluate_runtime(&BTreeMap::new(), &mut budget, &|_, _, _| Ok(None))
            .unwrap();
        assert_ne!(first, second);
    }
    #[test]
    fn cyclic_arrays_follow_javascript_join_and_shared_expansion_is_bounded() {
        let mut budget = Budget::new(10000, 1000);
        let mut graph = transport::GraphTracker::default();
        let wire=mcp_protocol_rust::json::parse(br#"{"version":1,"root":{"ref":0},"nodes":[{"type":"array","values":[1,{"ref":0},2]}]}"#,Default::default()).unwrap();
        let root = graph.decode(&wire, &mut budget).unwrap();
        let vars = BTreeMap::from([("a".into(), root)]);
        let expr = Expression::parse("toString(a)", &mut budget).unwrap();
        assert_eq!(
            expr.evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                .unwrap(),
            R::string("1,,2")
        );
        let mut value = R::string("x");
        for _ in 0..25 {
            value = R::array(vec![value.clone(), value]);
        }
        let vars = BTreeMap::from([("a".into(), value)]);
        assert!(
            expr.evaluate_runtime(&vars, &mut Budget::new(10000, 1000), &|_, _, _| Ok(None))
                .unwrap_err()
                .contains("limit")
        );
    }
    #[test]
    fn regex_test_preserves_global_last_index_and_resets_after_failure() {
        let mut budget = Budget::new(10000, 1000);
        let regexp = R::Regex(Rc::new(
            regex::Pattern::compile("a", "g", &mut budget).unwrap(),
        ));
        let vars = BTreeMap::from([("r".into(), regexp)]);
        let expr =
            Expression::parse("test(r,'aba') ? r.lastIndex : -r.lastIndex-1", &mut budget).unwrap();
        for expected in [1., 3., -1., 1.] {
            assert_eq!(
                expr.evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                    .unwrap(),
                R::Number(expected)
            );
        }
    }
}

#[cfg(test)]
mod array_property_tests {
    use super::RuntimeValue as R;
    use super::*;
    #[test]
    fn array_fields_preserve_aliases_and_distinguish_holes_from_undefined() {
        let mut budget = Budget::new(10000, 1000);
        let mut array = R::array(vec![R::Number(1.)]);
        let alias = array.clone();
        array
            .set_field("total", R::Number(3.), &mut budget)
            .unwrap();
        array.set_field("self", alias.clone(), &mut budget).unwrap();
        array.set_field("3", R::Undefined, &mut budget).unwrap();
        array.set_field("01", R::Number(5.), &mut budget).unwrap();
        array
            .set_field("4294967295", R::Number(8.), &mut budget)
            .unwrap();
        assert_eq!(alias.get("self"), Some(alias.clone()));
        assert_eq!(alias.get("total"), Some(R::Number(3.)));
        assert_eq!(alias.get("length"), Some(R::Number(4.)));
        assert_eq!(alias.get("1"), None);
        assert_eq!(alias.get("3"), Some(R::Undefined));
        let vars = BTreeMap::from([("a".into(), alias.clone())]);
        let expression = Expression::parse("a.total===3 && a.self===a && !('1' in a) && ('3' in a) && a['01']===5 && a['4294967295']===8", &mut budget).unwrap();
        assert_eq!(
            expression
                .evaluate_runtime(&vars, &mut budget, &|_, _, _| Ok(None))
                .unwrap(),
            R::Bool(true)
        );
        array
            .set_field("length", R::Number(1.), &mut budget)
            .unwrap();
        assert_eq!(alias.get("3"), None);
        assert_eq!(alias.get("total"), Some(R::Number(3.)));
        for value in [R::Number(-1.), R::Number(1.5), R::Number(f64::NAN)] {
            assert!(array.set_field("length", value, &mut budget).is_err());
            assert_eq!(alias.get("length"), Some(R::Number(1.)));
        }
        assert!(array.set_field("10000", R::Null, &mut budget).is_err());
        assert_eq!(alias.get("length"), Some(R::Number(1.)));
        let mut bounded = R::array(vec![R::Null]);
        let mut limited = Budget::new(1000, 2);
        bounded.set_field("x", R::Number(1.), &mut limited).unwrap();
        bounded.set_field("x", R::Number(2.), &mut limited).unwrap();
        assert_eq!(bounded.get("x"), Some(R::Number(2.)));
        // Break test-created cycle, without requiring a View-owned tracker.
        array.set_field("self", R::Null, &mut budget).unwrap();
    }
}

#[cfg(test)]
mod sparse_array_tests {
    use super::*;
    #[test]
    fn sparse_builtin_results_and_derived_tuple_copy_match_javascript() {
        let mut budget = Budget::new(100000, 10000);
        let mut row = E::array(vec![E::Number(3.)]);
        row.set_field("length", E::Number(5.), &mut budget).unwrap();
        row.set_field("2", E::Undefined, &mut budget).unwrap();
        row.set_field("4", E::Number(1.), &mut budget).unwrap();
        row.set_field("tag", E::string("tuple"), &mut budget)
            .unwrap();
        let variables = BTreeMap::from([("a".into(), row.clone())]);
        for (source, expected) in [
            ("indexof(a, a[2])", E::Number(2.)),
            ("lastindexof(a, a[2])", E::Number(2.)),
            ("'1' in slice(a, 1, 4)", E::Bool(true)),
            ("'0' in slice(a, 1, 4)", E::Bool(false)),
            ("'1' in reverse(a)", E::Bool(false)),
            ("'2' in reverse(a)", E::Bool(true)),
            ("'3' in sort(a)", E::Bool(false)),
            ("'2' in sort(a)", E::Bool(true)),
            ("sort(a)[0]", E::Number(1.)),
            ("'tag' in slice(a)", E::Bool(false)),
            ("merge({}, a).tag", E::string("tuple")),
            ("'1' in merge({}, a)", E::Bool(false)),
            ("'2' in merge({}, a)", E::Bool(true)),
        ] {
            let result = Expression::parse(source, &mut budget)
                .unwrap()
                .evaluate_runtime(&variables, &mut budget, &|_, _, _| Ok(None))
                .unwrap();
            assert_eq!(result, expected, "{source}");
        }
        let copy = row.shallow_copy(&mut budget).unwrap();
        assert!(matches!(copy, E::Object(_)));
        assert_eq!(copy.get("1"), None);
        assert_eq!(copy.get("2"), Some(E::Undefined));
        assert_eq!(copy.get("tag"), Some(E::string("tuple")));
        assert_eq!(copy.get("length"), None);
    }
}

#[cfg(test)]
mod datum_dependency_tests {
    use super::*;
    #[test]
    fn literal_scale_names_do_not_depend_on_unrelated_scales() {
        let mut budget = Budget::new(10000, 1000);
        for (source, name) in [
            ("geoArea(null, datum)", "null"),
            ("scale(0, datum.x)", "0"),
            ("scale(true, datum.x)", "true"),
            ("scale('x', datum.x)", "x"),
            ("gradient('c')", "c"),
        ] {
            let expression = Expression::parse(source, &mut budget).unwrap();
            assert_eq!(
                expression.scale_dependencies(),
                Some([name.to_owned()].as_slice()),
                "{source}"
            );
        }
        assert_eq!(
            Expression::parse("scale(name, datum.x)", &mut budget)
                .unwrap()
                .scale_dependencies(),
            None
        );
    }

    #[test]
    fn datum_field_dependencies_come_from_direct_ast_members() {
        let mut budget = Budget::new(10000, 1000);
        let expr = Expression::parse(
            "datum.a.b + datum['x.y'] + datum[0] + datum[key] + datum[datum.name]",
            &mut budget,
        )
        .unwrap();
        assert_eq!(
            expr.datum_fields(),
            &[
                "0".to_owned(),
                "a".to_owned(),
                "name".to_owned(),
                "x.y".to_owned()
            ]
        );
        assert!(expr.has_dynamic_datum_access());
        assert!(
            !Expression::parse("datum.a", &mut budget)
                .unwrap()
                .has_dynamic_datum_access()
        );
    }
}
