use super::{Result, RuntimeArray, RuntimeValue as R, array_index, set::RuntimeSet};
use crate::{
    Budget,
    value::{Value, object, string},
};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
    rc::{Rc, Weak},
};

type Identity = (u8, usize);
fn identity(value: &R) -> Option<Identity> {
    Some(match value {
        R::Array(v) => (0, Rc::as_ptr(v) as usize),
        R::Object(v) => (1, Rc::as_ptr(v) as usize),
        R::Date(v) => (2, Rc::as_ptr(v) as usize),
        R::Regex(v) => (3, Rc::as_ptr(v) as usize),
        R::Color(v) => (4, Rc::as_ptr(v) as usize),
        R::Accessor(v) => (5, Rc::as_ptr(v) as usize),
        R::Set(v) => (6, Rc::as_ptr(v) as usize),
        _ => return None,
    })
}
fn size(total: &mut usize, amount: usize, budget: &mut Budget) -> Result<()> {
    *total = total
        .checked_add(amount)
        .ok_or("Runtime graph size overflow")?;
    budget.items(*total)?;
    budget.charge(amount)
}
fn number(value: f64) -> Value {
    let tag = if value.is_nan() {
        Some("NaN")
    } else if value == f64::INFINITY {
        Some("Infinity")
    } else if value == f64::NEG_INFINITY {
        Some("-Infinity")
    } else if value == 0. && value.is_sign_negative() {
        Some("-0")
    } else {
        None
    };
    tag.map_or(Value::Number(value), |tag| {
        object([
            ("type".into(), string("number")),
            ("value".into(), string(tag)),
        ])
    })
}
struct Encoder {
    nodes: Vec<R>,
    ids: BTreeMap<Identity, usize>,
    size: usize,
}
impl Encoder {
    fn atom(&mut self, value: &R, budget: &mut Budget) -> Result<Value> {
        size(&mut self.size, 1, budget)?;
        Ok(match value {
            R::Undefined => object([("type".into(), string("undefined"))]),
            R::Null => Value::Null,
            R::Bool(v) => Value::Bool(*v),
            R::Number(v) => number(*v),
            R::String(v) => {
                size(&mut self.size, v.len(), budget)?;
                Value::String(v.clone())
            }
            _ => {
                let key = identity(value).unwrap();
                let id = if let Some(id) = self.ids.get(&key) {
                    *id
                } else {
                    let id = self.nodes.len();
                    self.ids.insert(key, id);
                    self.nodes.push(value.clone());
                    id
                };
                object([("ref".into(), Value::Number(id as f64))])
            }
        })
    }
}
pub fn encode(root: &R, budget: &mut Budget) -> Result<Value> {
    encode_graph(root, budget, None)
}
fn encode_graph(
    root: &R,
    budget: &mut Budget,
    mut tracker: Option<&mut GraphTracker>,
) -> Result<Value> {
    let mut encoder = Encoder {
        nodes: vec![],
        ids: BTreeMap::new(),
        size: 0,
    };
    let root = encoder.atom(root, budget)?;
    let mut nodes = vec![];
    let mut next = 0;
    while next < encoder.nodes.len() {
        let value = encoder.nodes[next].clone();
        next += 1;
        let stable_id = if let Some(tracker) = tracker.as_deref_mut() {
            Some(tracker.stable_id(&value, budget)?)
        } else {
            None
        };
        let tuple_id = tracker
            .as_deref()
            .and_then(|tracker| tracker.tuple_id(&value));
        let scene = tracker
            .as_deref()
            .is_some_and(|tracker| tracker.is_scene(&value));
        let mut node = match value {
            R::Object(values) => {
                let values = values
                    .try_borrow()
                    .map_err(|_| "Runtime object is being modified")?;
                budget.items(values.len())?;
                budget.charge(values.len())?;
                let mut entries = Vec::with_capacity(values.len());
                for (key, value) in values.iter() {
                    size(&mut encoder.size, key.len() + 1, budget)?;
                    entries.push(Value::Array(vec![
                        Value::String(key.clone()),
                        encoder.atom(value, budget)?,
                    ]));
                }
                object([
                    ("type".into(), string("object")),
                    ("entries".into(), Value::Array(entries)),
                ])
            }
            R::Array(values) => {
                let values = values
                    .try_borrow()
                    .map_err(|_| "Runtime array is being modified")?;
                budget.items(values.values.len() + values.fields.len())?;
                budget.charge(values.values.len() + values.fields.len())?;
                let mut output = Vec::with_capacity(values.values.len());
                for value in &values.values {
                    output.push(encoder.atom(value, budget)?);
                }
                let mut fields = vec![
                    ("type".into(), string("array")),
                    ("values".into(), Value::Array(output)),
                ];
                if !values.fields.is_empty() {
                    let mut entries = Vec::with_capacity(values.fields.len());
                    for (key, value) in &values.fields {
                        size(&mut encoder.size, key.len() + 1, budget)?;
                        entries.push(Value::Array(vec![
                            Value::String(key.clone()),
                            encoder.atom(value, budget)?,
                        ]));
                    }
                    fields.push(("entries".into(), Value::Array(entries)));
                }
                if !values.holes.is_empty() {
                    size(&mut encoder.size, values.holes.len(), budget)?;
                    fields.push((
                        "holes".into(),
                        Value::Array(
                            values
                                .holes
                                .iter()
                                .map(|&i| Value::Number(i as f64))
                                .collect(),
                        ),
                    ));
                }
                object(fields)
            }

            R::Set(value) => {
                let value = value
                    .try_borrow()
                    .map_err(|_| "Runtime set is being modified")?;
                size(&mut encoder.size, value.edge_count(), budget)?;
                let values = value
                    .values
                    .iter()
                    .map(|v| encoder.atom(v, budget))
                    .collect::<Result<Vec<_>>>()?;
                let mut entries = Vec::with_capacity(value.fields.len());
                for (key, v) in &value.fields {
                    size(&mut encoder.size, key.len(), budget)?;
                    entries.push(Value::Array(vec![
                        Value::String(key.clone()),
                        encoder.atom(v, budget)?,
                    ]));
                }
                let mut fields = vec![
                    (
                        "type".into(),
                        string(if value.intern.is_some() {
                            "internset"
                        } else {
                            "set"
                        }),
                    ),
                    ("values".into(), Value::Array(values)),
                    ("entries".into(), Value::Array(entries)),
                ];
                if let Some(intern) = &value.intern {
                    let entries = intern
                        .iter()
                        .map(|(key, v)| {
                            Ok(Value::Array(vec![
                                encoder.atom(key, budget)?,
                                encoder.atom(v, budget)?,
                            ]))
                        })
                        .collect::<Result<Vec<_>>>()?;
                    fields.push(("intern".into(), Value::Array(entries)));
                }
                object(fields)
            }
            R::Accessor(value) => {
                let descriptor = match &value.descriptor {
                    super::accessor::Descriptor::Bin(descriptor) => {
                        size(&mut encoder.size, descriptor.field.len() + 4, budget)?;
                        object([
                            ("kind".into(), string("bin")),
                            ("field".into(), string(&descriptor.field)),
                            ("start".into(), number(descriptor.start)),
                            ("stop".into(), number(descriptor.stop)),
                            ("step".into(), number(descriptor.step)),
                        ])
                    }
                    super::accessor::Descriptor::SelectionField(path) => {
                        size(&mut encoder.size, path.len().saturating_add(1), budget)?;
                        let path = path
                            .iter()
                            .map(|part| {
                                size(&mut encoder.size, part.len(), budget)?;
                                Ok(Value::String(part.clone()))
                            })
                            .collect::<Result<Vec<_>>>()?;
                        object([
                            ("kind".into(), string("selection-field")),
                            ("path".into(), Value::Array(path)),
                        ])
                    }
                };
                let fields = value
                    .fields
                    .try_borrow()
                    .map_err(|_| "Runtime accessor is being modified")?;
                let mut entries = vec![];
                size(&mut encoder.size, fields.len(), budget)?;
                for (key, value) in fields.iter() {
                    size(&mut encoder.size, key.len() + 1, budget)?;
                    entries.push(Value::Array(vec![
                        Value::String(key.clone()),
                        encoder.atom(value, budget)?,
                    ]));
                }
                let mut fields = vec![
                    ("type".into(), string("accessor")),
                    ("descriptor".into(), descriptor),
                    ("entries".into(), Value::Array(entries)),
                ];
                if matches!(
                    value.descriptor,
                    super::accessor::Descriptor::SelectionField(_)
                ) && !value.selection.get()
                {
                    size(&mut encoder.size, 1, budget)?;
                    fields.push(("selectionGetter".into(), Value::Bool(false)));
                }
                object(fields)
            }
            R::Date(value) => object([
                ("type".into(), string("date")),
                ("value".into(), number(value.get())),
            ]),
            R::Regex(value) => {
                size(
                    &mut encoder.size,
                    value.source.len() + value.flags.len(),
                    budget,
                )?;
                object([
                    ("type".into(), string("regexp")),
                    ("source".into(), string(&value.source)),
                    ("flags".into(), string(&value.flags)),
                    ("lastIndex".into(), number(value.last_index.get())),
                ])
            }
            R::Color(value) => {
                let value = value
                    .try_borrow()
                    .map_err(|_| "Runtime color is being modified")?;
                object([
                    ("type".into(), string("color")),
                    ("space".into(), string(value.space)),
                    (
                        "channels".into(),
                        Value::Array(value.channels.into_iter().map(number).collect()),
                    ),
                    ("opacity".into(), number(value.opacity)),
                ])
            }
            _ => unreachable!(),
        };
        if let Some(id) = stable_id {
            crate::value::set_field(&mut node, "id", Value::Number(id as f64))?;
        }
        if let Some(id) = tuple_id {
            crate::value::set_field(&mut node, "tupleId", Value::Number(id as f64))?;
        }
        if scene {
            crate::value::set_field(&mut node, "scene", Value::Bool(true))?;
        }
        nodes.push(node);
    }
    if let Some(tracker) = tracker {
        budget.charge(encoder.nodes.len())?;
        for value in &encoder.nodes {
            tracker
                .nodes
                .get_mut(&identity(value).unwrap())
                .unwrap()
                .exported = true;
        }
    }
    Ok(object([
        ("version".into(), Value::Number(1.)),
        ("root".into(), root),
        ("nodes".into(), Value::Array(nodes)),
    ]))
}

type ObjectFields = Vec<(Vec<u16>, R)>;
#[derive(Debug)]
enum WeakNode {
    Array(Weak<RefCell<RuntimeArray>>),
    Object(Weak<RefCell<ObjectFields>>),
    Date(Weak<std::cell::Cell<f64>>),
    Regex(Weak<super::regex::Pattern>),
    Color(Weak<RefCell<super::color::Color>>),
    Accessor(Weak<super::accessor::Accessor>),
    Set(Weak<RefCell<RuntimeSet>>),
}
impl WeakNode {
    fn upgrade(&self) -> Option<R> {
        match self {
            Self::Array(v) => v.upgrade().map(R::Array),
            Self::Object(v) => v.upgrade().map(R::Object),
            Self::Date(v) => v.upgrade().map(R::Date),
            Self::Regex(v) => v.upgrade().map(R::Regex),
            Self::Color(v) => v.upgrade().map(R::Color),
            Self::Accessor(v) => v.upgrade().map(R::Accessor),
            Self::Set(v) => v.upgrade().map(R::Set),
        }
    }
}
#[derive(Debug)]
struct TrackedNode {
    value: WeakNode,
    scanned: bool,
    exported: bool,
    id: Option<u64>,
    tuple_id: Option<u64>,
    scene: bool,
}
#[derive(Default, Debug)]
pub struct GraphTracker {
    nodes: BTreeMap<Identity, TrackedNode>,
    identities: BTreeMap<u64, Identity>,
    next_id: u64,
    next_tuple_id: u64,
    decoded_ids: Vec<u64>,
    changed: bool,
}
impl GraphTracker {
    fn remember(&mut self, value: &R) {
        let Some(key) = identity(value) else { return };
        self.nodes.entry(key).or_insert_with(|| TrackedNode {
            value: match value {
                R::Array(v) => WeakNode::Array(Rc::downgrade(v)),
                R::Object(v) => WeakNode::Object(Rc::downgrade(v)),
                R::Date(v) => WeakNode::Date(Rc::downgrade(v)),
                R::Regex(v) => WeakNode::Regex(Rc::downgrade(v)),
                R::Color(v) => WeakNode::Color(Rc::downgrade(v)),
                R::Accessor(v) => WeakNode::Accessor(Rc::downgrade(v)),
                R::Set(v) => WeakNode::Set(Rc::downgrade(v)),
                _ => unreachable!(),
            },
            scanned: false,
            exported: false,
            id: None,
            tuple_id: None,
            scene: false,
        });
    }
    pub(crate) fn stable_id(&mut self, value: &R, budget: &mut Budget) -> Result<u64> {
        self.remember(value);
        budget.items(self.nodes.len())?;
        budget.charge(1)?;
        let key = identity(value).ok_or("Stable identity requires a reference value")?;
        let entry = self.nodes.get_mut(&key).unwrap();
        if let Some(id) = entry.id {
            return Ok(id);
        }
        if self.next_id >= 9_007_199_254_740_991 {
            return Err("Runtime graph identity limit exceeded".into());
        }
        self.next_id += 1;
        entry.id = Some(self.next_id);
        self.identities.insert(self.next_id, key);
        Ok(self.next_id)
    }
    pub(crate) fn live_value(&self, id: u64) -> Option<R> {
        let node = self.nodes.get(self.identities.get(&id)?)?;
        (node.id == Some(id))
            .then(|| node.value.upgrade())
            .flatten()
    }
    pub fn live_ids(&self, budget: &mut Budget) -> Result<Vec<u64>> {
        budget.items(self.nodes.len())?;
        budget.charge(self.nodes.len())?;
        Ok(self
            .nodes
            .values()
            .filter_map(|node| node.id.filter(|_| node.value.upgrade().is_some()))
            .collect())
    }
    pub(crate) fn exported_values(&self, budget: &mut Budget) -> Result<Vec<R>> {
        budget.items(self.nodes.len())?;
        budget.charge(self.nodes.len())?;
        Ok(self
            .nodes
            .values()
            .filter(|node| node.exported)
            .filter_map(|node| node.value.upgrade())
            .collect())
    }
    pub fn encode(&mut self, root: &R, budget: &mut Budget) -> Result<Value> {
        encode_graph(root, budget, Some(self))
    }
    pub fn tuple_id(&self, value: &R) -> Option<u64> {
        self.nodes
            .get(&identity(value)?)
            .and_then(|node| node.tuple_id)
    }
    pub fn replace_tuple(&mut self, previous: &R, value: R, budget: &mut Budget) -> Result<R> {
        budget.charge(1)?;
        let id = self
            .tuple_id(previous)
            .ok_or("Tuple replacement requires an existing tuple")?;
        if !matches!(value, R::Object(_) | R::Array(_)) || self.is_scene(&value) {
            return Err("Tuple replacement requires a plain object or array".into());
        }
        self.remember(&value);
        budget.items(self.nodes.len())?;
        self.nodes
            .get_mut(&identity(&value).unwrap())
            .unwrap()
            .tuple_id = Some(id);
        Ok(value)
    }
    pub fn is_scene(&self, value: &R) -> bool {
        identity(value)
            .and_then(|key| self.nodes.get(&key))
            .is_some_and(|node| node.scene)
    }
    pub fn ingest_scene(&mut self, value: R, budget: &mut Budget) -> Result<R> {
        if !matches!(value, R::Object(_) | R::Array(_)) {
            return Err("Scene items must be plain objects or arrays".into());
        }
        budget.charge(1)?;
        let value = if self.tuple_id(&value).is_some() {
            value
        } else {
            self.ingest(value, budget)?
        };
        self.nodes
            .get_mut(&identity(&value).unwrap())
            .unwrap()
            .scene = true;
        Ok(value)
    }
    pub fn ingest(&mut self, value: R, budget: &mut Budget) -> Result<R> {
        budget.charge(1)?;
        let value = match value {
            R::Object(_) | R::Array(_) => value,
            R::Regex(_) | R::Color(_) | R::Accessor(_) => {
                return Err("Data tuples must be plain objects or arrays".into());
            }
            _ => R::object([("data".into(), value)]),
        };
        if self.tuple_id(&value).is_some() {
            if self.is_scene(&value) {
                return Err("Data tuples must be plain objects or arrays".into());
            }
            return Ok(value);
        }
        if self.next_tuple_id >= 9_007_199_254_740_991 {
            return Err("Vega tuple identity limit exceeded".into());
        }
        self.remember(&value);
        budget.items(self.nodes.len())?;
        self.next_tuple_id += 1;
        self.nodes
            .get_mut(&identity(&value).unwrap())
            .unwrap()
            .tuple_id = Some(self.next_tuple_id);
        Ok(value)
    }
    pub fn take_decoded_ids(&mut self) -> Vec<u64> {
        std::mem::take(&mut self.decoded_ids)
    }
    pub fn take_changes(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }
    pub fn track(&mut self, root: &R, budget: &mut Budget) -> Result<()> {
        if !matches!(
            root,
            R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_)
        ) {
            return Ok(());
        }
        self.remember(root);
        let mut pending = vec![root.clone()];
        let mut seen = BTreeSet::new();
        let mut total = 0;
        while let Some(value) = pending.pop() {
            let Some(id) = identity(&value) else { continue };
            budget.charge(1)?;
            if (id.0 > 1 && id.0 != 5 && id.0 != 6)
                || self.nodes.get(&id).is_some_and(|node| node.scanned)
                || !seen.insert(id)
            {
                continue;
            }
            self.remember(&value);
            budget.items(self.nodes.len())?;
            size(&mut total, 1, budget)?;
            match value {
                R::Set(v) => {
                    let v = v
                        .try_borrow()
                        .map_err(|_| "Runtime set is being modified")?;
                    size(&mut total, v.edge_count(), budget)?;
                    pending.extend(
                        v.children()
                            .filter(|v| {
                                matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                            })
                            .cloned(),
                    );
                }
                R::Array(v) => {
                    let v = v
                        .try_borrow()
                        .map_err(|_| "Runtime array is being modified")?;
                    size(&mut total, v.values.len() + v.fields.len(), budget)?;
                    pending.extend(
                        v.values
                            .iter()
                            .chain(v.fields.iter().map(|(_, value)| value))
                            .filter(|v| {
                                matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                            })
                            .cloned(),
                    );
                }
                R::Object(v) => {
                    let v = v
                        .try_borrow()
                        .map_err(|_| "Runtime object is being modified")?;
                    size(&mut total, v.len(), budget)?;
                    pending.extend(
                        v.iter()
                            .filter(|(_, v)| {
                                matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                            })
                            .map(|(_, v)| v.clone()),
                    );
                }
                R::Accessor(v) => {
                    let fields = v
                        .fields
                        .try_borrow()
                        .map_err(|_| "Runtime accessor is being modified")?;
                    size(&mut total, fields.len(), budget)?;
                    pending.extend(
                        fields
                            .iter()
                            .filter(|(_, v)| {
                                matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                            })
                            .map(|(_, v)| v.clone()),
                    );
                }
                _ => {}
            }
        }
        for id in seen {
            if let Some(node) = self.nodes.get_mut(&id) {
                node.scanned = true;
            }
        }
        Ok(())
    }
    pub fn collect(&mut self, budget: &mut Budget) -> Result<()> {
        budget.items(self.nodes.len())?;
        budget.charge(self.nodes.len())?;
        self.nodes.retain(|_, node| node.value.upgrade().is_some());
        self.identities
            .retain(|_, key| self.nodes.contains_key(key));
        let mut nodes = self
            .nodes
            .iter()
            .filter(|(key, _)| key.0 <= 1 || key.0 == 5 || key.0 == 6)
            .filter_map(|(_, node)| node.value.upgrade())
            .collect::<Vec<_>>();
        let mut indices = nodes
            .iter()
            .enumerate()
            .map(|(i, v)| (identity(v).unwrap(), i))
            .collect::<BTreeMap<_, _>>();
        let mut incoming = vec![0usize; nodes.len()];
        let mut edges: Vec<Vec<usize>> = vec![];
        let mut next = 0;
        let mut total = 0;
        while next < nodes.len() {
            size(&mut total, 1, budget)?;
            let children = match &nodes[next] {
                R::Set(v) => {
                    let v = v
                        .try_borrow()
                        .map_err(|_| "Runtime set is being modified")?;
                    size(&mut total, v.edge_count(), budget)?;
                    v.children()
                        .filter(|v| {
                            matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                        })
                        .cloned()
                        .collect()
                }
                R::Array(v) => {
                    let v = v
                        .try_borrow()
                        .map_err(|_| "Runtime array is being modified")?;
                    size(&mut total, v.values.len() + v.fields.len(), budget)?;
                    v.values
                        .iter()
                        .chain(v.fields.iter().map(|(_, value)| value))
                        .filter(|v| {
                            matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                        })
                        .cloned()
                        .collect::<Vec<_>>()
                }
                R::Object(v) => {
                    let v = v
                        .try_borrow()
                        .map_err(|_| "Runtime object is being modified")?;
                    size(&mut total, v.len(), budget)?;
                    v.iter()
                        .filter(|(_, v)| {
                            matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                        })
                        .map(|(_, v)| v.clone())
                        .collect::<Vec<_>>()
                }
                R::Accessor(v) => {
                    let fields = v
                        .fields
                        .try_borrow()
                        .map_err(|_| "Runtime accessor is being modified")?;
                    size(&mut total, fields.len(), budget)?;
                    fields
                        .iter()
                        .filter(|(_, v)| {
                            matches!(v, R::Object(_) | R::Array(_) | R::Accessor(_) | R::Set(_))
                        })
                        .map(|(_, v)| v.clone())
                        .collect()
                }
                _ => unreachable!(),
            };
            let mut outgoing = vec![];
            for child in children {
                let Some(id) = identity(&child) else { continue };
                if id.0 > 1 && id.0 != 5 && id.0 != 6 {
                    continue;
                }
                let i = if let Some(i) = indices.get(&id) {
                    *i
                } else {
                    let i = nodes.len();
                    self.remember(&child);
                    nodes.push(child);
                    indices.insert(id, i);
                    incoming.push(0);
                    i
                };
                incoming[i] += 1;
                outgoing.push(i);
            }
            edges.push(outgoing);
            next += 1;
        }
        let mut live = vec![false; nodes.len()];
        let mut pending = vec![];
        for (i, node) in nodes.iter().enumerate() {
            let count = match node {
                R::Array(v) => Rc::strong_count(v),
                R::Object(v) => Rc::strong_count(v),
                R::Accessor(v) => Rc::strong_count(v),
                R::Set(v) => Rc::strong_count(v),
                _ => unreachable!(),
            };
            if count > incoming[i] + 1 {
                pending.push(i);
            }
        }
        while let Some(i) = pending.pop() {
            if live[i] {
                continue;
            }
            live[i] = true;
            pending.extend(edges[i].iter().copied());
        }
        for node in &nodes {
            if let Some(node) = self.nodes.get_mut(&identity(node).unwrap()) {
                node.scanned = true;
            }
        }
        // All fallible validation is complete. Clearing the unreachable component breaks cycles.
        for (i, node) in nodes.iter().enumerate() {
            if !live[i] {
                match node {
                    R::Array(v) => *v.borrow_mut() = RuntimeArray::default(),
                    R::Object(v) => v.borrow_mut().clear(),
                    R::Accessor(v) => v.fields.borrow_mut().clear(),
                    R::Set(v) => *v.borrow_mut() = RuntimeSet::default(),
                    _ => {}
                }
                self.nodes.remove(&identity(node).unwrap());
            }
        }
        self.nodes.retain(|_, node| node.value.upgrade().is_some());
        self.identities
            .retain(|_, key| self.nodes.contains_key(key));
        Ok(())
    }
    pub fn decode(&mut self, wire: &Value, budget: &mut Budget) -> Result<R> {
        self.decoded_ids.clear();
        let mut pending = vec![wire];
        while let Some(value) = pending.pop() {
            budget.charge(1)?;
            match value {
                Value::String(v) => budget.charge(v.len())?,
                Value::Array(v) => {
                    budget.items(pending.len().saturating_add(v.len()))?;
                    pending.extend(v);
                }
                Value::Object(v) => {
                    budget.items(pending.len().saturating_add(v.len()))?;
                    for (key, value) in v {
                        budget.charge(key.len())?;
                        pending.push(value);
                    }
                }
                _ => {}
            }
        }
        record(wire, &["version", "root", "nodes"])?;
        if wire.get("version") != Some(&Value::Number(1.)) {
            return Err("Unsupported runtime graph version".into());
        }
        let values = list(required(wire, "nodes")?)?;
        let mut total = 0;
        size(&mut total, values.len(), budget)?;
        let root = parse_atom(required(wire, "root")?, values.len(), &mut total, budget)?;
        let mut specs = Vec::with_capacity(values.len());
        let mut existing = Vec::with_capacity(values.len());
        let mut stable_ids = BTreeSet::new();
        let mut imported_tuples = Vec::with_capacity(values.len());
        let mut scene_flags = Vec::with_capacity(values.len());
        for value in values {
            size(&mut total, 1, budget)?;
            let known = if let Some(id) = value.get("id") {
                let Value::Number(id) = id else {
                    return Err("Runtime graph id must be a positive safe integer".into());
                };
                if !id.is_finite() || *id < 1. || *id > 9_007_199_254_740_991. || id.fract() != 0. {
                    return Err("Runtime graph id must be a positive safe integer".into());
                }
                let id = *id as u64;
                if !stable_ids.insert(id) {
                    return Err("Duplicate stable runtime graph id".into());
                }
                let known = self
                    .identities
                    .get(&id)
                    .and_then(|key| self.nodes.get(key))
                    .and_then(|node| node.value.upgrade())
                    .ok_or("Unknown or expired stable runtime graph id")?;
                Some(known)
            } else {
                None
            };
            let kind = required_text(value, "type")?;
            let imported_tuple = if let Some(id) = value.get("tupleId") {
                let Value::Number(id) = id else {
                    return Err("Runtime tupleId must be a positive safe integer".into());
                };
                if !id.is_finite() || *id < 1. || *id > 9_007_199_254_740_991. || id.fract() != 0. {
                    return Err("Runtime tupleId must be a positive safe integer".into());
                }
                if kind != "object" && kind != "array" {
                    return Err("Runtime tuple metadata requires an object or array".into());
                }
                if let Some(known) = &known {
                    if self.tuple_id(known) != Some(*id as u64) {
                        return Err("Stable runtime tuple metadata mismatch".into());
                    }
                    None
                } else {
                    Some(*id as u64)
                }
            } else {
                None
            };
            let scene = match value.get("scene") {
                None => known.as_ref().is_some_and(|value| self.is_scene(value)),
                Some(Value::Bool(true)) if kind == "object" || kind == "array" => {
                    if known.as_ref().is_some_and(|value| !self.is_scene(value)) {
                        return Err("Stable runtime scene metadata mismatch".into());
                    }
                    true
                }
                _ => return Err("Runtime scene metadata must be true on an object or array".into()),
            };
            scene_flags.push(scene);
            imported_tuples.push(imported_tuple);
            existing.push(known);
            specs.push(match kind.as_str() {
                "set" | "internset" => {
                    let is_intern = kind == "internset";
                    node_record(
                        value,
                        if is_intern {
                            &["type", "values", "entries", "intern"]
                        } else {
                            &["type", "values", "entries"]
                        },
                    )?;
                    let mut output = Vec::new();
                    for value in list(required(value, "values")?)? {
                        let mut atom = parse_atom(value, values.len(), &mut total, budget)?;
                        if matches!(atom,Atom::Value(R::Number(n)) if n==0.) {
                            atom = Atom::Value(R::Number(0.));
                        }
                        output.push(atom);
                    }
                    unique_atoms(output.iter(), budget)?;
                    let intern = if is_intern {
                        let mut entries = Vec::new();
                        for pair in list(required(value, "intern")?)? {
                            let pair = list(pair)?;
                            if pair.len() != 2 {
                                return Err("Runtime intern entry requires a key and value".into());
                            }
                            let mut key = parse_atom(&pair[0], values.len(), &mut total, budget)?;
                            if matches!(key,Atom::Value(R::Number(n)) if n==0.) {
                                key = Atom::Value(R::Number(0.));
                            }
                            entries.push((
                                key,
                                parse_atom(&pair[1], values.len(), &mut total, budget)?,
                            ));
                        }
                        unique_atoms(entries.iter().map(|(key, _)| key), budget)?;
                        Some(entries)
                    } else {
                        None
                    };
                    let mut fields = Vec::new();
                    let mut names = BTreeSet::new();
                    for pair in list(required(value, "entries")?)? {
                        let pair = list(pair)?;
                        if pair.len() != 2 {
                            return Err("Runtime set entry requires a key and value".into());
                        }
                        let Value::String(key) = &pair[0] else {
                            return Err("Runtime set property must be a string".into());
                        };
                        size(&mut total, key.len(), budget)?;
                        if !names.insert(key.clone())
                            || (is_intern
                                && ["_intern", "_key"]
                                    .iter()
                                    .any(|name| key.iter().copied().eq(name.encode_utf16())))
                        {
                            return Err("Invalid or duplicate runtime set property".into());
                        }
                        fields.push((
                            key.clone(),
                            parse_atom(&pair[1], values.len(), &mut total, budget)?,
                        ));
                    }
                    Node::Set(output, intern, fields)
                }
                "object" | "accessor" => {
                    let mut selection=false;
                    let descriptor = if kind == "accessor" {
                        let mut keys=vec!["type","descriptor","entries"];
                        if value.get("selectionGetter").is_some(){keys.push("selectionGetter");}
                        node_record(value,&keys)?;
                        let descriptor = required(value, "descriptor")?;
                        Some(match required_text(descriptor,"kind")?.as_str() {
                            "bin"=>{
                                record(descriptor, &["kind", "field", "start", "stop", "step"])?;
                                if value.get("selectionGetter").is_some(){return Err("Selection getter marker requires a selection-field descriptor".into());}
                                super::accessor::Descriptor::Bin(super::accessor::BinDescriptor::new(
                            required_text(descriptor, "field")?,
                            numeric(required(descriptor, "start")?, &mut total, budget)?,
                            numeric(required(descriptor, "stop")?, &mut total, budget)?,
                            numeric(required(descriptor, "step")?, &mut total, budget)?,
                            budget,
                        )?)
                            }
                            "selection-field"=>{
                                record(descriptor,&["kind","path"])?;
                                let mut path=Vec::new();
                                for part in list(required(descriptor,"path")?)? {
                                    let Value::String(part)=part else{return Err("Selection getter path must contain strings".into());};
                                    size(&mut total,part.len().saturating_add(1),budget)?;
                                    path.push(part.clone());
                                }
                                selection=match value.get("selectionGetter") {
                                    None=>true,
                                    Some(Value::Bool(value))=>{size(&mut total,1,budget)?;*value},
                                    _=>return Err("Selection getter marker must be boolean".into()),
                                };
                                super::accessor::Descriptor::SelectionField(path)
                            }
                            _=>return Err("Unsupported accessor descriptor".into()),
                        })
                    } else {
                        node_record(value, &["type", "entries"])?;
                        None
                    };
                    let entries = list(required(value, "entries")?)?;
                    size(&mut total, entries.len(), budget)?;
                    let mut names = BTreeSet::new();
                    let mut output = vec![];
                    for entry in entries {
                        let entry = list(entry)?;
                        if entry.len() != 2 {
                            return Err("Runtime object entry requires a key and value".into());
                        }
                        let Value::String(key) = &entry[0] else {
                            return Err("Runtime object key must be a string".into());
                        };
                        size(&mut total, key.len(), budget)?;
                        if descriptor.is_some()
                            && ["name", "length", "prototype"]
                                .iter()
                                .any(|name| key.iter().copied().eq(name.encode_utf16()))
                        {
                            return Err("Unsupported accessor intrinsic property mutation".into());
                        }
                        if !names.insert(key.clone()) {
                            return Err("Duplicate runtime object key".into());
                        }
                        output.push((
                            key.clone(),
                            parse_atom(&entry[1], values.len(), &mut total, budget)?,
                        ));
                    }
                    if let Some(descriptor) = descriptor {
                        Node::Accessor(descriptor, selection, output)
                    } else {
                        Node::Object(output)
                    }
                }
                "array" => {
                    let mut keys = vec!["type", "values"];
                    if value.get("entries").is_some() {
                        keys.push("entries");
                    }
                    if value.get("holes").is_some() {
                        keys.push("holes");
                    }
                    node_record(value, &keys)?;
                    let mut output = vec![];
                    for value in list(required(value, "values")?)? {
                        output.push(parse_atom(value, values.len(), &mut total, budget)?);
                    }
                    let mut fields = vec![];
                    let mut names = BTreeSet::new();
                    if let Some(entries) = value.get("entries") {
                        size(&mut total, list(entries)?.len(), budget)?;
                        for entry in list(entries)? {
                            let entry = list(entry)?;
                            if entry.len() != 2 {
                                return Err("Runtime array entry requires a key and value".into());
                            }
                            let Value::String(key) = &entry[0] else {
                                return Err("Runtime array key must be a string".into());
                            };
                            size(&mut total, key.len(), budget)?;
                            let text = String::from_utf16_lossy(key);
                            if text == "length"
                                || array_index(&text).is_some()
                                || !names.insert(key.clone())
                            {
                                return Err("Invalid or duplicate runtime array property".into());
                            }
                            fields.push((
                                key.clone(),
                                parse_atom(&entry[1], values.len(), &mut total, budget)?,
                            ));
                        }
                    }
                    let mut holes = BTreeSet::new();
                    if let Some(indices) = value.get("holes") {
                        size(&mut total, list(indices)?.len(), budget)?;
                        for index in list(indices)? {
                            let Value::Number(index) = index else {
                                return Err("Invalid runtime array hole".into());
                            };
                            if !index.is_finite()
                                || *index < 0.
                                || index.fract() != 0.
                                || *index >= output.len() as f64
                            {
                                return Err("Invalid runtime array hole".into());
                            }
                            let index = *index as usize;
                            if !holes.insert(index)
                                || !matches!(output[index], Atom::Value(R::Undefined))
                            {
                                return Err("Invalid or duplicate runtime array hole".into());
                            }
                        }
                    }
                    Node::Array(output, fields, holes)
                }
                "date" => {
                    node_record(value, &["type", "value"])?;
                    Node::Value(R::Date(Rc::new(std::cell::Cell::new(numeric(
                        required(value, "value")?,
                        &mut total,
                        budget,
                    )?))))
                }
                "regexp" => {
                    let source = required_text(value, "source")?;
                    let flags = required_text(value, "flags")?;
                    let has_index = value.get("lastIndex").is_some();
                    node_record(
                        value,
                        if has_index {
                            &["type", "source", "flags", "lastIndex"]
                        } else {
                            &["type", "source", "flags"]
                        },
                    )?;
                    size(&mut total, source.len() + flags.len(), budget)?;
                    let pattern = super::regex::Pattern::compile(&source, &flags, budget)?;
                    if has_index {
                        pattern.last_index.set(numeric(
                            required(value, "lastIndex")?,
                            &mut total,
                            budget,
                        )?);
                    }
                    Node::Value(R::Regex(Rc::new(pattern)))
                }
                "color" => {
                    node_record(value, &["type", "space", "channels", "opacity"])?;
                    let space = required_text(value, "space")?;
                    if !["rgb", "hsl", "lab", "hcl"].contains(&space.as_str()) {
                        return Err("Unknown runtime color space".into());
                    }
                    let channels = list(required(value, "channels")?)?;
                    if channels.len() != 3 {
                        return Err("Runtime color requires three channels".into());
                    }
                    let mut args = vec![];
                    for channel in channels {
                        args.push(R::Number(numeric(channel, &mut total, budget)?));
                    }
                    args.push(R::Number(numeric(
                        required(value, "opacity")?,
                        &mut total,
                        budget,
                    )?));
                    Node::Value(super::color::call(&space, &args)?)
                }
                _ => return Err(format!("Unknown runtime graph node type: {kind}")),
            });
        }
        let mut reachable = vec![false; specs.len()];
        let mut pending = vec![];
        if let Atom::Ref(i) = &root {
            pending.push(*i);
        }
        while let Some(i) = pending.pop() {
            if reachable[i] {
                continue;
            }
            reachable[i] = true;
            match &specs[i] {
                Node::Set(values, intern, fields) => {
                    for value in values
                        .iter()
                        .chain(
                            intern
                                .iter()
                                .flatten()
                                .flat_map(|(key, value)| [key, value]),
                        )
                        .chain(fields.iter().map(|(_, value)| value))
                    {
                        if let Atom::Ref(i) = value {
                            pending.push(*i);
                        }
                    }
                }
                Node::Array(values, fields, _) => {
                    for v in values.iter().chain(fields.iter().map(|(_, value)| value)) {
                        if let Atom::Ref(i) = v {
                            pending.push(*i);
                        }
                    }
                }
                Node::Object(values) | Node::Accessor(_, _, values) => {
                    for (_, v) in values {
                        if let Atom::Ref(i) = v {
                            pending.push(*i);
                        }
                    }
                }
                Node::Value(_) => {}
            }
        }
        if reachable.iter().any(|v| !*v) {
            return Err("Runtime graph contains unreachable nodes".into());
        }
        // Validate all referenced live node types, mutable borrows and immutable regexp
        // programs before allocating replacements or changing any authoritative value.
        for (spec, known) in specs.iter().zip(&existing) {
            let Some(known) = known else { continue };
            match (spec, known) {
                (Node::Set(_, intern, _), R::Set(value)) => {
                    let value = value
                        .try_borrow_mut()
                        .map_err(|_| "Runtime set is being modified")?;
                    if value.intern.is_some() != intern.is_some() {
                        return Err("Stable runtime graph node type mismatch".into());
                    }
                }
                (Node::Array(..), R::Array(value)) => {
                    drop(
                        value
                            .try_borrow_mut()
                            .map_err(|_| "Runtime array is being modified")?,
                    );
                }
                (Node::Object(_), R::Object(value)) => {
                    drop(
                        value
                            .try_borrow_mut()
                            .map_err(|_| "Runtime object is being modified")?,
                    );
                }
                (Node::Accessor(descriptor, _, _), R::Accessor(value)) => {
                    if descriptor != &value.descriptor {
                        return Err("Changing a stable accessor descriptor is unsupported".into());
                    }
                    drop(
                        value
                            .fields
                            .try_borrow_mut()
                            .map_err(|_| "Runtime accessor is being modified")?,
                    );
                }
                (Node::Value(R::Date(_)), R::Date(_)) => {}
                (Node::Value(R::Color(_)), R::Color(value)) => {
                    drop(
                        value
                            .try_borrow_mut()
                            .map_err(|_| "Runtime color is being modified")?,
                    );
                }
                (Node::Value(R::Regex(value)), R::Regex(old))
                    if value.source == old.source && value.flags == old.flags => {}
                (Node::Value(R::Regex(_)), R::Regex(_)) => {
                    return Err("Changing a stable RegExp source or flags is unsupported".into());
                }
                _ => return Err("Stable runtime graph node type mismatch".into()),
            }
        }
        let nodes = specs
            .iter()
            .zip(&existing)
            .map(|(spec, known)| {
                known.clone().unwrap_or_else(|| match spec {
                    Node::Set(_, intern, _) => R::Set(Rc::new(RefCell::new(RuntimeSet {
                        intern: intern.as_ref().map(|_| Vec::new()),
                        ..Default::default()
                    }))),
                    Node::Array(..) => R::array(vec![]),
                    Node::Object(_) => R::object([]),
                    Node::Accessor(descriptor, selection, _) => {
                        R::Accessor(Rc::new(super::accessor::Accessor {
                            descriptor: descriptor.clone(),
                            selection: std::cell::Cell::new(*selection),
                            fields: RefCell::new(vec![]),
                        }))
                    }
                    Node::Value(v) => v.clone(),
                })
            })
            .collect::<Vec<_>>();
        budget.items(
            self.nodes
                .len()
                .saturating_add(existing.iter().filter(|value| value.is_none()).count()),
        )?;
        for node in &nodes {
            self.remember(node);
        }
        let decoded_ids = nodes
            .iter()
            .map(|node| self.stable_id(node, budget))
            .collect::<Result<Vec<_>>>()?;
        let mut imported_ids = BTreeMap::<u64, R>::new();
        for (node, imported) in nodes.iter().zip(imported_tuples) {
            if let Some(id) = imported {
                if let Some(previous) = imported_ids.get(&id) {
                    self.replace_tuple(previous, node.clone(), budget)?;
                } else {
                    self.ingest(node.clone(), budget)?;
                    imported_ids.insert(id, node.clone());
                }
            }
        }
        for (node, scene) in nodes.iter().zip(scene_flags) {
            if scene {
                self.nodes.get_mut(&identity(node).unwrap()).unwrap().scene = true;
            }
        }
        // Everything below is infallible. All incoming edges have registered endpoints,
        // including cycles introduced into already registered objects by external edits.
        for (i, spec) in specs.into_iter().enumerate() {
            let changed = match (spec, &nodes[i]) {
                (Node::Set(values, intern, fields), R::Set(out)) => {
                    let values = values
                        .into_iter()
                        .map(|v| v.resolve(&nodes))
                        .collect::<Vec<_>>();
                    let intern = intern.map(|values| {
                        values
                            .into_iter()
                            .map(|(key, v)| (key.resolve(&nodes), v.resolve(&nodes)))
                            .collect::<Vec<_>>()
                    });
                    let fields = fields
                        .into_iter()
                        .map(|(key, v)| (key, v.resolve(&nodes)))
                        .collect::<Vec<_>>();
                    let mut out = out.borrow_mut();
                    let changed = out.values.len() != values.len()
                        || out
                            .values
                            .iter()
                            .zip(&values)
                            .any(|(a, b)| !same_value(a, b))
                        || out.intern.as_ref().map(Vec::len) != intern.as_ref().map(Vec::len)
                        || out
                            .intern
                            .iter()
                            .flatten()
                            .zip(intern.iter().flatten())
                            .any(|((a, av), (b, bv))| !same_value(a, b) || !same_value(av, bv))
                        || out.fields.len() != fields.len()
                        || out
                            .fields
                            .iter()
                            .zip(&fields)
                            .any(|((a, av), (b, bv))| a != b || !same_value(av, bv));
                    *out = RuntimeSet {
                        values,
                        intern,
                        fields,
                    };
                    changed
                }
                (Node::Array(values, fields, holes), R::Array(out)) => {
                    let values = values
                        .into_iter()
                        .map(|v| v.resolve(&nodes))
                        .collect::<Vec<_>>();
                    let fields = fields
                        .into_iter()
                        .map(|(key, v)| (key, v.resolve(&nodes)))
                        .collect::<Vec<_>>();
                    let mut out = out.borrow_mut();
                    let changed = out.values.len() != values.len()
                        || out
                            .values
                            .iter()
                            .zip(&values)
                            .any(|(a, b)| !same_value(a, b))
                        || out.fields.len() != fields.len()
                        || out
                            .fields
                            .iter()
                            .zip(&fields)
                            .any(|((a, av), (b, bv))| a != b || !same_value(av, bv))
                        || out.holes != holes;
                    *out = RuntimeArray {
                        values,
                        fields,
                        holes,
                    };
                    changed
                }
                (Node::Object(values), R::Object(out)) => {
                    let values = values
                        .into_iter()
                        .map(|(key, v)| (key, v.resolve(&nodes)))
                        .collect::<Vec<_>>();
                    let mut out = out.borrow_mut();
                    let changed = out.len() != values.len()
                        || out
                            .iter()
                            .zip(&values)
                            .any(|((a, av), (b, bv))| a != b || !same_value(av, bv));
                    *out = values;
                    changed
                }
                (Node::Accessor(_, selection, values), R::Accessor(out)) => {
                    let marker_changed = out.selection.replace(selection) != selection;
                    let values = values
                        .into_iter()
                        .map(|(key, v)| (key, v.resolve(&nodes)))
                        .collect::<Vec<_>>();
                    let mut out = out.fields.borrow_mut();
                    let changed = marker_changed
                        || out.len() != values.len()
                        || out
                            .iter()
                            .zip(&values)
                            .any(|((a, av), (b, bv))| a != b || !same_value(av, bv));
                    *out = values;
                    changed
                }
                (Node::Value(R::Date(value)), R::Date(out)) => {
                    let changed = !same_number(value.get(), out.get());
                    out.set(value.get());
                    changed
                }
                (Node::Value(R::Regex(value)), R::Regex(out)) => {
                    let changed = !same_number(value.last_index.get(), out.last_index.get());
                    out.last_index.set(value.last_index.get());
                    changed
                }
                (Node::Value(R::Color(value)), R::Color(out)) => {
                    if Rc::ptr_eq(&value, out) {
                        false
                    } else {
                        let value = value.borrow();
                        let mut out = out.borrow_mut();
                        let changed = value.space != out.space
                            || !same_number(value.opacity, out.opacity)
                            || value
                                .channels
                                .iter()
                                .zip(out.channels)
                                .any(|(a, b)| !same_number(*a, b));
                        *out = value.clone();
                        changed
                    }
                }
                _ => unreachable!(),
            };
            self.changed |= existing[i].is_some() && changed;
        }
        for node in &nodes {
            if let Some(id) = identity(node)
                && let Some(node) = self.nodes.get_mut(&id)
            {
                node.scanned = true;
                node.exported = true;
            }
        }
        self.decoded_ids = decoded_ids;
        Ok(root.resolve(&nodes))
    }
}
impl Drop for GraphTracker {
    fn drop(&mut self) {
        let _ = self.collect(&mut Budget::new(usize::MAX, usize::MAX));
    }
}

enum Atom {
    Value(R),
    Ref(usize),
}
impl Atom {
    fn resolve(self, nodes: &[R]) -> R {
        match self {
            Self::Value(v) => v,
            Self::Ref(i) => nodes[i].clone(),
        }
    }
}
enum Node {
    Set(Vec<Atom>, Option<Vec<(Atom, Atom)>>, Vec<(Vec<u16>, Atom)>),
    Accessor(super::accessor::Descriptor, bool, Vec<(Vec<u16>, Atom)>),
    Object(Vec<(Vec<u16>, Atom)>),
    Array(Vec<Atom>, Vec<(Vec<u16>, Atom)>, BTreeSet<usize>),
    Value(R),
}
fn unique_atoms<'a>(values: impl Iterator<Item = &'a Atom>, budget: &mut Budget) -> Result<()> {
    let mut seen: Vec<&Atom> = Vec::new();
    for value in values {
        let width = match value {
            Atom::Value(R::String(v)) => v.len().saturating_add(1),
            _ => 1,
        };
        budget.charge(seen.len().saturating_add(1).saturating_mul(width))?;
        if seen.iter().any(|old| match (old, value) {
            (Atom::Ref(a), Atom::Ref(b)) => a == b,
            (Atom::Value(a), Atom::Value(b)) => super::set::same(a, b),
            _ => false,
        }) {
            return Err("Duplicate runtime set member or intern key".into());
        }
        seen.push(value);
    }
    Ok(())
}
fn same_number(a: f64, b: f64) -> bool {
    a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
}
fn same_value(a: &R, b: &R) -> bool {
    match (a, b) {
        (R::Number(a), R::Number(b)) => same_number(*a, *b),
        _ => a == b,
    }
}
fn node_record(value: &Value, keys: &[&str]) -> Result<()> {
    if value.get("id").is_some() || value.get("tupleId").is_some() || value.get("scene").is_some() {
        let mut keys = keys.to_vec();
        if value.get("id").is_some() {
            keys.push("id");
        }
        if value.get("tupleId").is_some() {
            keys.push("tupleId");
        }
        if value.get("scene").is_some() {
            keys.push("scene");
        }
        record(value, &keys)
    } else {
        record(value, keys)
    }
}
fn required<'a>(value: &'a Value, name: &str) -> Result<&'a Value> {
    value
        .get(name)
        .ok_or_else(|| format!("Runtime graph is missing {name}"))
}
fn required_text(value: &Value, name: &str) -> Result<String> {
    match required(value, name)? {
        Value::String(v) => String::from_utf16(v)
            .map_err(|_| format!("Runtime graph {name} contains invalid UTF-16")),
        _ => Err(format!("Runtime graph {name} must be a string")),
    }
}
fn list(value: &Value) -> Result<&[Value]> {
    match value {
        Value::Array(v) => Ok(v),
        _ => Err("Runtime graph requires an array".into()),
    }
}
fn record(value: &Value, keys: &[&str]) -> Result<()> {
    let Value::Object(fields) = value else {
        return Err("Runtime graph requires a record".into());
    };
    if fields.len() != keys.len() {
        return Err("Invalid runtime graph record fields".into());
    }
    let mut seen = BTreeSet::new();
    for (key, _) in fields {
        let name = String::from_utf16(key).map_err(|_| "Invalid runtime graph field name")?;
        if !keys.contains(&name.as_str()) || !seen.insert(name) {
            return Err("Invalid runtime graph record fields".into());
        }
    }
    Ok(())
}
fn parse_atom(value: &Value, count: usize, total: &mut usize, budget: &mut Budget) -> Result<Atom> {
    size(total, 1, budget)?;
    Ok(Atom::Value(match value {
        Value::Null => R::Null,
        Value::Bool(v) => R::Bool(*v),
        Value::Number(v) if v.is_finite() => R::Number(*v),
        Value::String(v) => {
            size(total, v.len(), budget)?;
            R::String(v.clone())
        }
        Value::Object(_) => {
            if let Some(reference) = value.get("ref") {
                record(value, &["ref"])?;
                let Value::Number(reference) = reference else {
                    return Err("Runtime graph reference must be an integer".into());
                };
                if !reference.is_finite()
                    || *reference < 0.
                    || reference.fract() != 0.
                    || *reference >= count as f64
                {
                    return Err("Invalid runtime graph reference".into());
                }
                return Ok(Atom::Ref(*reference as usize));
            }
            match required_text(value, "type")?.as_str() {
                "undefined" => {
                    record(value, &["type"])?;
                    R::Undefined
                }
                "number" => {
                    record(value, &["type", "value"])?;
                    R::Number(match required_text(value, "value")?.as_str() {
                        "NaN" => f64::NAN,
                        "Infinity" => f64::INFINITY,
                        "-Infinity" => f64::NEG_INFINITY,
                        "-0" => -0.,
                        _ => return Err("Unknown runtime graph number tag".into()),
                    })
                }
                _ => return Err("Unknown runtime graph atom type".into()),
            }
        }
        _ => return Err("Invalid runtime graph atom".into()),
    }))
}
fn numeric(value: &Value, total: &mut usize, budget: &mut Budget) -> Result<f64> {
    match parse_atom(value, 0, total, budget)? {
        Atom::Value(R::Number(v)) => Ok(v),
        _ => Err("Runtime graph requires a number".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn budget() -> Budget {
        Budget::new(1_000_000, 10000)
    }
    #[test]
    fn synchronization_only_includes_successfully_exported_or_accepted_nodes() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let internal = R::object([]);
        graph.stable_id(&internal, &mut budget).unwrap();
        assert!(graph.exported_values(&mut budget).unwrap().is_empty());
        let mut row = R::object([]);
        row.set_field("self", row.clone(), &mut budget).unwrap();
        let root = R::array(vec![row.clone(), row.clone()]);
        graph.encode(&root, &mut budget).unwrap();
        let exported = graph.exported_values(&mut budget).unwrap();
        assert_eq!(exported.len(), 2);
        assert!(exported.contains(&root) && exported.contains(&row));
        drop(exported);
        drop(root);
        assert_eq!(
            graph.exported_values(&mut budget).unwrap(),
            vec![row.clone()]
        );
        let input = mcp_protocol_rust::json::parse(br#"{"version":1,"root":{"ref":0},"nodes":[{"type":"object","entries":[["self",{"ref":0}]]}]}"#, Default::default()).unwrap();
        let accepted = graph.decode(&input, &mut budget).unwrap();
        assert!(
            graph
                .exported_values(&mut budget)
                .unwrap()
                .contains(&accepted)
        );
        drop(accepted);
        drop(row);
        graph.collect(&mut budget).unwrap();
        assert!(graph.exported_values(&mut budget).unwrap().is_empty());
        assert_eq!(graph.live_ids(&mut budget).unwrap().len(), 1);
    }
    #[test]
    fn failed_graph_traversals_do_not_publish_nodes_and_sync_scans_are_charged() {
        let mut setup = budget();
        let mut graph = GraphTracker::default();
        let row = R::object([]);
        graph.stable_id(&row, &mut setup).unwrap();
        let R::Object(fields) = &row else { panic!() };
        let held = fields.borrow_mut();
        assert!(graph.encode(&row, &mut setup).is_err());
        drop(held);
        assert!(graph.exported_values(&mut setup).unwrap().is_empty());
        let input = encode(&row, &mut setup).unwrap();
        assert!(graph.decode(&input, &mut Budget::new(0, 100)).is_err());
        assert!(graph.exported_values(&mut setup).unwrap().is_empty());
        graph.encode(&row, &mut setup).unwrap();
        assert!(
            graph
                .exported_values(&mut Budget::new(0, 1))
                .unwrap_err()
                .contains("operation limit")
        );
        assert!(
            graph
                .exported_values(&mut Budget::new(1, 0))
                .unwrap_err()
                .contains("item limit")
        );
        let mut exact = Budget::new(1, 1);
        assert_eq!(graph.exported_values(&mut exact).unwrap(), vec![row]);
        assert_eq!(exact.remaining, 0);
    }
    #[test]
    fn live_ids_include_native_aliases_without_retaining_released_values() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let row = R::object([]);
        let row_id = graph.stable_id(&row, &mut budget).unwrap();
        let dataset = R::array(vec![row.clone()]);
        graph.track(&dataset, &mut budget).unwrap();
        let wire = graph.encode(&row, &mut budget).unwrap();
        drop(row);
        // A later exported graph need not contain a row still held by native data.
        graph.encode(&R::Null, &mut budget).unwrap();
        assert_eq!(graph.live_ids(&mut budget).unwrap(), vec![row_id]);
        assert_eq!(
            graph.decode(&wire, &mut budget).unwrap(),
            dataset.get("0").unwrap()
        );
        drop(dataset);
        assert!(graph.live_ids(&mut budget).unwrap().is_empty());
    }
    #[test]
    fn live_ids_cover_every_reference_kind_and_do_not_allocate_identities() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let values = vec![
            R::object([]),
            R::array(vec![]),
            R::Date(Rc::new(std::cell::Cell::new(1.))),
            R::Regex(Rc::new(
                super::super::regex::Pattern::compile("a", "g", &mut budget).unwrap(),
            )),
            super::super::color::call("rgb", &[R::Number(1.), R::Number(2.), R::Number(3.)])
                .unwrap(),
            super::super::accessor::BinDescriptor::new("x".into(), 0., 3., 1., &mut budget)
                .unwrap()
                .accessor("x".into(), R::array(vec![]), &mut budget)
                .unwrap(),
        ];
        let expected = values
            .iter()
            .map(|value| graph.stable_id(value, &mut budget).unwrap())
            .collect::<BTreeSet<_>>();
        let unexported = R::object([]);
        graph.track(&unexported, &mut budget).unwrap();
        assert_eq!(
            graph
                .live_ids(&mut budget)
                .unwrap()
                .into_iter()
                .collect::<BTreeSet<_>>(),
            expected
        );
        assert_eq!(graph.next_id, 6);
        drop(values);
        assert!(graph.live_ids(&mut budget).unwrap().is_empty());
    }
    #[test]
    fn live_ids_precharge_the_scan_including_expired_and_unexported_nodes() {
        let mut graph = GraphTracker::default();
        let mut setup = budget();
        let expired = R::object([]);
        graph.stable_id(&expired, &mut setup).unwrap();
        drop(expired);
        let unexported = R::array(vec![]);
        graph.track(&unexported, &mut setup).unwrap();
        assert!(
            graph
                .live_ids(&mut Budget::new(1, 2))
                .unwrap_err()
                .contains("operation limit")
        );
        assert!(
            graph
                .live_ids(&mut Budget::new(2, 1))
                .unwrap_err()
                .contains("item limit")
        );
        let mut exact = Budget::new(2, 2);
        assert!(graph.live_ids(&mut exact).unwrap().is_empty());
        assert_eq!(exact.remaining, 0);
    }
    #[test]
    fn tuple_ingestion_matches_reference_identity_wrapping_and_hidden_metadata() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let nested = R::object([]);
        let row = R::object([("nested".into(), nested.clone())]);
        assert_eq!(graph.tuple_id(&row), None);
        let ingested = graph.ingest(row.clone(), &mut budget).unwrap();
        assert_eq!(ingested, row);
        let id = graph.tuple_id(&row).unwrap();
        assert_eq!(graph.ingest(row.clone(), &mut budget).unwrap(), row);
        assert_eq!(graph.tuple_id(&row), Some(id));
        assert_eq!(graph.tuple_id(&nested), None);
        let equal = graph
            .ingest(R::object([("nested".into(), nested)]), &mut budget)
            .unwrap();
        assert_ne!(graph.tuple_id(&equal), Some(id));
        let array = R::array(vec![]);
        assert_eq!(graph.ingest(array.clone(), &mut budget).unwrap(), array);
        let scalar = graph.ingest(R::Number(7.), &mut budget).unwrap();
        assert_eq!(scalar.field("data"), R::Number(7.));
        let date = R::Date(Rc::new(std::cell::Cell::new(123.)));
        let wrapped = graph.ingest(date.clone(), &mut budget).unwrap();
        assert_eq!(wrapped.field("data"), date);
        assert_eq!(graph.tuple_id(&date), None);
        assert!(graph.tuple_id(&wrapped).is_some());
        let regex = R::Regex(Rc::new(
            super::super::regex::Pattern::compile("a", "", &mut budget).unwrap(),
        ));
        assert!(
            graph
                .ingest(regex, &mut budget)
                .unwrap_err()
                .contains("plain objects or arrays")
        );
        let Value::Object(fields) = row.into_value(&mut budget, 0).unwrap() else {
            panic!()
        };
        assert_eq!(fields.len(), 1);
    }
    #[test]
    fn decode_returns_stable_ids_in_input_order_and_clears_failed_attempts() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let input = R::array(vec![
            R::object([]),
            R::Date(Rc::new(std::cell::Cell::new(5.))),
        ]);
        let wire = encode(&input, &mut budget).unwrap();
        let output = graph.decode(&wire, &mut budget).unwrap();
        let ids = graph.take_decoded_ids();
        assert_eq!(ids.len(), 3);
        assert!(graph.take_decoded_ids().is_empty());
        let encoded = graph.encode(&output, &mut budget).unwrap();
        let Value::Array(nodes) = encoded.get("nodes").unwrap() else {
            panic!()
        };
        assert_eq!(
            nodes
                .iter()
                .map(|node| crate::value::number(node.get("id").unwrap()) as u64)
                .collect::<Vec<_>>(),
            ids
        );
        graph.decode(&wire, &mut budget).unwrap();
        assert!(graph.decode(&Value::Null, &mut budget).is_err());
        assert!(graph.take_decoded_ids().is_empty());
    }
    #[test]
    fn tuple_wire_metadata_preserves_role_without_importing_numeric_ids() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let row = graph.ingest(R::object([]), &mut budget).unwrap();
        let tuple_id = graph.tuple_id(&row).unwrap();
        let wire = graph.encode(&row, &mut budget).unwrap();
        assert_eq!(
            crate::value::field(&wire, "nodes[0].tupleId"),
            Value::Number(tuple_id as f64)
        );
        assert_eq!(graph.decode(&wire, &mut budget).unwrap(), row);
        let mut imported = wire.clone();
        let Value::Object(fields) = &mut imported else {
            panic!()
        };
        let Value::Array(nodes) = &mut fields
            .iter_mut()
            .find(|(key, _)| String::from_utf16_lossy(key) == "nodes")
            .unwrap()
            .1
        else {
            panic!()
        };
        let Value::Object(fields) = &mut nodes[0] else {
            panic!()
        };
        fields.retain(|(key, _)| String::from_utf16_lossy(key) != "id");
        let restored = graph.decode(&imported, &mut budget).unwrap();
        assert_ne!(restored, row);
        assert!(graph.tuple_id(&restored).is_some());
        assert_ne!(graph.tuple_id(&restored), Some(tuple_id));
        let mut forged = wire;
        let Value::Object(fields) = &mut forged else {
            panic!()
        };
        let Value::Array(nodes) = &mut fields
            .iter_mut()
            .find(|(key, _)| String::from_utf16_lossy(key) == "nodes")
            .unwrap()
            .1
        else {
            panic!()
        };
        crate::value::set_field(
            &mut nodes[0],
            "tupleId",
            Value::Number(tuple_id as f64 + 1.),
        )
        .unwrap();
        assert!(
            graph
                .decode(&forged, &mut budget)
                .unwrap_err()
                .contains("tuple")
        );
        assert_eq!(graph.tuple_id(&row), Some(tuple_id));
    }
    #[test]
    fn stable_graph_roundtrips_reuse_authoritative_nodes_across_messages() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let datum = R::object([("x".into(), R::Number(1.))]);
        let date = R::Date(Rc::new(std::cell::Cell::new(1234.)));
        let regex = R::Regex(Rc::new(
            super::super::regex::Pattern::compile("a", "g", &mut budget).unwrap(),
        ));
        let color =
            super::super::color::call("rgb", &[R::Number(1.), R::Number(2.), R::Number(3.)])
                .unwrap();
        let root = R::array(vec![datum.clone(), date, regex, color]);
        let first = graph.encode(&root, &mut budget).unwrap();
        let second = graph.encode(&root, &mut budget).unwrap();
        assert_eq!(first, second);
        assert_eq!(graph.decode(&second, &mut budget).unwrap(), root);
        let selected = graph.encode(&datum, &mut budget).unwrap();
        assert_eq!(graph.decode(&selected, &mut budget).unwrap(), datum);
        let Value::Array(nodes) = first.get("nodes").unwrap() else {
            panic!()
        };
        for node in nodes {
            assert!(node.get("id").is_some());
        }
    }
    #[test]
    fn stable_hydration_updates_aliases_atomically_and_reports_only_actual_edits() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let datum = R::object([
            ("x".into(), R::Number(1.)),
            ("nan".into(), R::Number(f64::NAN)),
        ]);
        let date = R::Date(Rc::new(std::cell::Cell::new(1234.)));
        let regex = R::Regex(Rc::new(
            super::super::regex::Pattern::compile("a", "g", &mut budget).unwrap(),
        ));
        let color =
            super::super::color::call("rgb", &[R::Number(1.), R::Number(2.), R::Number(3.)])
                .unwrap();
        let root = R::array(vec![
            datum.clone(),
            date.clone(),
            regex.clone(),
            color.clone(),
        ]);
        let mut wire = graph.encode(&root, &mut budget).unwrap();
        assert_eq!(graph.decode(&wire, &mut budget).unwrap(), root);
        assert!(!graph.take_changes());
        let Value::Object(fields) = &mut wire else {
            panic!()
        };
        let Value::Array(nodes) = &mut fields
            .iter_mut()
            .find(|(name, _)| String::from_utf16_lossy(name) == "nodes")
            .unwrap()
            .1
        else {
            panic!()
        };
        crate::value::set_field(
            &mut nodes[0],
            "values",
            Value::Array(vec![
                object([("ref".into(), Value::Number(1.))]),
                object([("ref".into(), Value::Number(2.))]),
                object([("ref".into(), Value::Number(3.))]),
                object([("ref".into(), Value::Number(4.))]),
                object([("ref".into(), Value::Number(1.))]),
            ]),
        )
        .unwrap();
        crate::value::set_field(
            &mut nodes[1],
            "entries",
            Value::Array(vec![Value::Array(vec![string("x"), Value::Number(9.)])]),
        )
        .unwrap();
        crate::value::set_field(&mut nodes[2], "value", Value::Number(999.)).unwrap();
        crate::value::set_field(&mut nodes[3], "lastIndex", Value::Number(3.)).unwrap();
        crate::value::set_field(
            &mut nodes[4],
            "channels",
            Value::Array(vec![
                Value::Number(9.),
                Value::Number(8.),
                Value::Number(7.),
            ]),
        )
        .unwrap();
        let valid = wire.clone();
        let mut invalid = valid.clone();
        crate::value::set_field(
            &mut invalid,
            "root",
            object([("ref".into(), Value::Number(99.))]),
        )
        .unwrap();
        assert!(graph.decode(&invalid, &mut budget).is_err());
        assert!(graph.decode(&valid, &mut Budget::new(10, 100)).is_err());
        assert_eq!(datum.field("x"), R::Number(1.));
        assert_eq!(date.number(), 1234.);
        assert!(!graph.take_changes());
        assert_eq!(graph.decode(&valid, &mut budget).unwrap(), root);
        assert!(graph.take_changes());
        assert!(!graph.take_changes());
        assert_eq!(datum.field("x"), R::Number(9.));
        assert_eq!(date.number(), 999.);
        assert_eq!(root.get("4").unwrap(), datum);
        assert!(matches!(regex,R::Regex(value)if value.last_index.get()==3.));
        assert!(matches!(color,R::Color(value)if value.borrow().channels==[9.,8.,7.]));
        graph.decode(&valid, &mut budget).unwrap();
        assert!(!graph.take_changes());
    }
    #[test]
    fn stable_ids_are_weak_reject_forgery_and_never_get_recycled() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let mut root = R::object([]);
        root.set_field("self", root.clone(), &mut budget).unwrap();
        let wire = graph.encode(&root, &mut budget).unwrap();
        let R::Object(fields) = &root else { panic!() };
        let weak = Rc::downgrade(fields);
        let first_id = crate::value::field(&wire, "nodes[0].id");
        let mut forged = wire.clone();
        if let Value::Object(fields) = &mut forged {
            let Value::Array(nodes) = &mut fields
                .iter_mut()
                .find(|(name, _)| String::from_utf16_lossy(name) == "nodes")
                .unwrap()
                .1
            else {
                panic!()
            };
            crate::value::set_field(&mut nodes[0], "id", Value::Number(999.)).unwrap();
        }
        assert!(
            graph
                .decode(&forged, &mut budget)
                .unwrap_err()
                .contains("stable runtime graph id")
        );
        drop(root);
        graph.collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
        assert!(graph.nodes.is_empty());
        assert!(graph.identities.is_empty());
        assert!(
            graph
                .decode(&wire, &mut budget)
                .unwrap_err()
                .contains("expired")
        );
        let next = graph.encode(&R::object([]), &mut budget).unwrap();
        assert_ne!(crate::value::field(&next, "nodes[0].id"), first_id);
    }
    #[test]
    fn transport_preserves_aliases_types_utf16_and_special_numbers() {
        let mut budget = budget();
        let shared = R::object([("s".into(), R::String(vec![0xd800, 0x61]))]);
        let date = R::Date(Rc::new(std::cell::Cell::new(1234.)));
        let regexp = R::Regex(Rc::new(
            super::super::regex::Pattern::compile("a+", "gi", &mut budget).unwrap(),
        ));
        let root = R::array(vec![
            shared.clone(),
            shared,
            date.clone(),
            date,
            regexp.clone(),
            regexp,
            R::Number(f64::NAN),
            R::Number(f64::INFINITY),
            R::Number(f64::NEG_INFINITY),
            R::Number(-0.),
            R::Undefined,
        ]);
        let wire = encode(&root, &mut budget).unwrap();
        let mut graph = GraphTracker::default();
        let restored = graph.decode(&wire, &mut budget).unwrap();
        let values = restored.as_array().unwrap();
        assert_eq!(values[0], values[1]);
        assert_eq!(values[2], values[3]);
        assert_eq!(values[4], values[5]);
        assert_eq!(values[0].field("s"), R::String(vec![0xd800, 0x61]));
        assert!(matches!(&values[2],R::Date(value)if value.get()==1234.));
        assert!(matches!(&values[4],R::Regex(value)if value.source=="a+"&&value.flags=="gi"));
        assert!(values[6].number().is_nan());
        assert_eq!(values[7].number(), f64::INFINITY);
        assert_eq!(values[8].number(), f64::NEG_INFINITY);
        assert!(values[9].number().is_sign_negative());
        assert_eq!(values[10], R::Undefined);
    }
    #[test]
    fn pure_array_and_object_cycles_are_reclaimed_after_last_root() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let wire=mcp_protocol_rust::json::parse(br#"{"version":1,"root":{"ref":0},"nodes":[{"type":"array","values":[{"ref":0},{"ref":1}]},{"type":"object","entries":[["parent",{"ref":0}]]}]}"#,Default::default()).unwrap();
        let root = graph.decode(&wire, &mut budget).unwrap();
        let R::Array(values) = &root else { panic!() };
        let weak = Rc::downgrade(values);
        assert!(format!("{root:?}").len() < 100);
        assert_eq!(root.get("0").unwrap(), root);
        assert_eq!(root.field("1.parent"), root);
        let exported = encode(&root, &mut budget).unwrap();
        assert_eq!(exported, wire);
        graph.collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_some());
        drop(root);
        graph.collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
    }
    #[test]
    fn collection_preserves_external_aliases_and_repeated_setters_stay_bounded() {
        let mut budget = budget();
        let mut graph = GraphTracker::default();
        let mut root = R::object([]);
        root.set_field("self", root.clone(), &mut budget).unwrap();
        graph.track(&root, &mut budget).unwrap();
        let alias = root.clone();
        drop(root);
        graph.collect(&mut budget).unwrap();
        assert_eq!(alias.field("self"), alias);
        drop(alias);
        graph.collect(&mut budget).unwrap();
        for _ in 0..40 {
            let value = R::array(vec![]);
            let R::Array(a) = &value else { panic!() };
            a.borrow_mut().values.push(value.clone());
            let weak = Rc::downgrade(a);
            graph.track(&value, &mut budget).unwrap();
            drop(value);
            graph.collect(&mut budget).unwrap();
            assert!(weak.upgrade().is_none());
        }
    }
    #[test]
    fn invalid_graphs_and_exhausted_budgets_fail_before_hydration() {
        for source in [
            r#"{"version":1,"root":{"ref":2},"nodes":[]}"#,
            r#"{"version":1,"root":null,"nodes":[{"type":"array","values":[{"ref":0}]}]}"#,
            r#"{"version":1,"root":{"ref":0},"nodes":[{"type":"object","entries":[["x",1],["x",2]]}]}"#,
            r#"{"version":1,"root":{"ref":0},"nodes":[{"type":"array","values":[{"ref":0.5}]}]}"#,
        ] {
            let wire =
                mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap();
            assert!(
                GraphTracker::default()
                    .decode(&wire, &mut budget())
                    .is_err()
            );
        }
        let root = R::array(vec![R::Number(1.); 20]);
        assert!(encode(&root, &mut Budget::new(10, 100)).is_err());
        assert!(encode(&root, &mut Budget::new(1000, 5)).is_err());
    }
}

#[cfg(test)]
mod incremental_tracking_tests {
    use super::*;
    #[test]
    fn mutations_of_registered_descendants_register_new_cycle_edges() {
        let tracker = Rc::new(RefCell::new(GraphTracker::default()));
        let mut budget = Budget::new(10000, 1000);
        budget.graph = Some(tracker.clone());
        let child = R::object([]);
        let root = R::object([("child".into(), child.clone())]);
        tracker.borrow_mut().track(&root, &mut budget).unwrap();
        let mut new_node = R::object([]);
        let R::Object(properties) = &new_node else {
            panic!()
        };
        let weak = Rc::downgrade(properties);
        new_node
            .set_field("back", child.clone(), &mut budget)
            .unwrap();
        let mut alias = root.field("child");
        alias.set_field("next", new_node, &mut budget).unwrap();
        drop(alias);
        drop(child);
        tracker.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_some());
        drop(root);
        tracker.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
    }
    #[test]
    fn repeated_container_updates_reuse_the_registered_grid() {
        let tracker = Rc::new(RefCell::new(GraphTracker::default()));
        let mut budget = Budget::new(30000, 10000);
        budget.graph = Some(tracker.clone());
        let grid = R::object([("values".into(), R::array(vec![R::Number(1.); 2500]))]);
        let mut proxy = R::object([("grid".into(), grid.clone())]);
        for i in 0..100 {
            proxy
                .set_field(
                    "sample",
                    R::object([
                        ("grid".into(), grid.clone()),
                        ("pixel".into(), R::Number(i as f64)),
                    ]),
                    &mut budget,
                )
                .unwrap();
        }
        assert_eq!(proxy.field("sample.grid"), grid);
        tracker.borrow_mut().collect(&mut budget).unwrap();
    }
}

#[cfg(test)]
mod array_fields_tests {
    use super::*;
    fn wire(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn named_array_edges_roundtrip_aliases_and_are_collected() {
        let mut budget = Budget::new(100000, 10000);
        let graph = Rc::new(RefCell::new(GraphTracker::default()));
        budget.graph = Some(graph.clone());
        let mut row = R::array(vec![R::Number(1.)]);
        let alias = row.clone();
        row.set_field("self", alias.clone(), &mut budget).unwrap();
        row.set_field("length", R::Number(4.), &mut budget).unwrap();
        row.set_field("2", R::Undefined, &mut budget).unwrap();
        row.set_field("label", R::string("named"), &mut budget)
            .unwrap();
        let R::Array(values) = &row else { panic!() };
        let weak = Rc::downgrade(values);
        let encoded = graph.borrow_mut().encode(&row, &mut budget).unwrap();
        let decoded = graph.borrow_mut().decode(&encoded, &mut budget).unwrap();
        assert_eq!(decoded, alias);
        assert_eq!(decoded.get("self"), Some(alias.clone()));
        assert_eq!(decoded.get("1"), None);
        assert_eq!(decoded.get("2"), Some(R::Undefined));
        assert_eq!(decoded.get("3"), None);
        assert_eq!(decoded.get("label"), Some(R::string("named")));
        drop((row, alias, decoded));
        graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
    }
    #[test]
    fn invalid_array_entries_and_holes_do_not_mutate_known_nodes() {
        let mut budget = Budget::new(100000, 10000);
        let mut graph = GraphTracker::default();
        let row = R::array(vec![R::Number(1.)]);
        let id = graph.stable_id(&row, &mut budget).unwrap();
        for suffix in [
            r#""entries":[["length",2]]"#,
            r#""entries":[["0",2]]"#,
            r#""entries":[["x",1],["x",2]]"#,
            r#""entries":[["x",{"ref":1}]]"#,
            r#""holes":[0]"#,
            r#""holes":[1]"#,
            r#""holes":[-1]"#,
            r#""holes":[0.5]"#,
        ] {
            let input = wire(&format!(
                r#"{{"version":1,"root":{{"ref":0}},"nodes":[{{"type":"array","id":{id},"values":[99],{suffix}}}]}}"#
            ));
            assert!(graph.decode(&input, &mut budget).is_err(), "{suffix}");
            assert_eq!(row.get("0"), Some(R::Number(1.)));
            assert_eq!(row.get("x"), None);
            assert!(graph.take_decoded_ids().is_empty());
        }
        let input = wire(&format!(
            r#"{{"version":1,"root":{{"ref":0}},"nodes":[{{"type":"array","id":{id},"values":[2],"entries":[["x",{{"ref":0}}]]}}]}}"#
        ));
        assert_eq!(graph.decode(&input, &mut budget).unwrap(), row);
        assert_eq!(row.get("x"), Some(row.clone()));
        assert!(graph.take_changes());
        let input = wire(&format!(
            r#"{{"version":1,"root":{{"ref":0}},"nodes":[{{"type":"array","id":{id},"values":[3]}}]}}"#
        ));
        graph.decode(&input, &mut budget).unwrap();
        assert_eq!(row.get("x"), None);
    }
}

#[cfg(test)]
mod scene_tests {
    use super::*;
    #[test]
    fn scene_brand_survives_transport_and_blocks_data_ingestion() {
        let mut budget = Budget::new(100000, 10000);
        let mut graph = GraphTracker::default();
        let datum = graph.ingest(R::object([]), &mut budget).unwrap();
        let item = graph
            .ingest_scene(R::object([("datum".into(), datum.clone())]), &mut budget)
            .unwrap();
        assert!(graph.is_scene(&item));
        assert!(!graph.is_scene(&datum));
        assert_eq!(graph.ingest_scene(item.clone(), &mut budget).unwrap(), item);
        assert!(
            graph
                .ingest(item.clone(), &mut budget)
                .unwrap_err()
                .contains("plain objects or arrays")
        );
        let wire = graph.encode(&item, &mut budget).unwrap();
        assert_eq!(
            crate::value::field(&wire, "nodes[0].scene"),
            Value::Bool(true)
        );
        assert_eq!(graph.decode(&wire, &mut budget).unwrap(), item);
        let copy = item.shallow_copy(&mut budget).unwrap();
        assert!(!graph.is_scene(&copy));
        assert_eq!(graph.ingest(copy.clone(), &mut budget).unwrap(), copy);
        // Snapshot export strips stable transport IDs, retaining tuple and scene roles.
        let mut wire = wire;
        if let Value::Object(root) = &mut wire {
            let Value::Array(nodes) = &mut root
                .iter_mut()
                .find(|(k, _)| String::from_utf16_lossy(k) == "nodes")
                .unwrap()
                .1
            else {
                panic!()
            };
            for node in nodes {
                let Value::Object(fields) = node else {
                    panic!()
                };
                fields.retain(|(key, _)| String::from_utf16_lossy(key) != "id");
            }
        }
        let mut other = GraphTracker::default();
        let imported = other.decode(&wire, &mut budget).unwrap();
        assert!(other.is_scene(&imported));
        assert!(other.ingest(imported, &mut budget).is_err());
        let raw=mcp_protocol_rust::json::parse(br#"{"version":1,"root":{"ref":0},"nodes":[{"type":"object","scene":true,"entries":[]}]}"#,Default::default()).unwrap();
        let fresh = graph.decode(&raw, &mut budget).unwrap();
        assert!(graph.tuple_id(&fresh).is_none());
        assert_eq!(graph.ingest(fresh.clone(), &mut budget).unwrap(), fresh);
        assert!(graph.ingest(fresh, &mut budget).is_err());
    }
}

#[cfg(test)]
mod replacement_tests {
    use super::*;
    #[test]
    fn replaced_tuple_keeps_id_but_has_distinct_runtime_and_transport_identity() {
        let mut budget = Budget::new(10000, 1000);
        let mut graph = GraphTracker::default();
        let old = graph
            .ingest(R::object([("x".into(), R::Number(1.))]), &mut budget)
            .unwrap();
        let new = graph
            .replace_tuple(&old, R::object([("x".into(), R::Number(2.))]), &mut budget)
            .unwrap();
        assert_ne!(old, new);
        assert_eq!(graph.tuple_id(&old), graph.tuple_id(&new));
        assert_eq!(old.field("x"), R::Number(1.));
        let wire = graph
            .encode(&R::array(vec![old, new]), &mut budget)
            .unwrap();
        assert_ne!(
            crate::value::field(&wire, "nodes[1].id"),
            crate::value::field(&wire, "nodes[2].id")
        );
        assert_eq!(
            crate::value::field(&wire, "nodes[1].tupleId"),
            crate::value::field(&wire, "nodes[2].tupleId")
        );
        let snapshot=mcp_protocol_rust::json::parse(br#"{"version":1,"root":{"ref":0},"nodes":[{"type":"array","values":[{"ref":1},{"ref":2}]},{"type":"object","tupleId":8,"entries":[["x",1]]},{"type":"object","tupleId":8,"entries":[["x",2]]}]}"#,Default::default()).unwrap();
        let restored = graph.decode(&snapshot, &mut budget).unwrap();
        let a = restored.get("0").unwrap();
        let b = restored.get("1").unwrap();
        assert_ne!(a, b);
        assert_eq!(graph.tuple_id(&a), graph.tuple_id(&b));
        assert_ne!(graph.tuple_id(&a), Some(8));
    }
}

#[cfg(test)]
mod accessor_tests {
    use super::*;
    fn accessor(budget: &mut Budget) -> R {
        super::super::accessor::BinDescriptor::new("a.b".into(), 0., 1., 0.1, budget)
            .unwrap()
            .accessor("bin_a.b".into(), R::array(vec![R::string("a.b")]), budget)
            .unwrap()
    }
    #[test]
    fn accessor_graph_roundtrip_keeps_aliases_metadata_and_closed_invocation() {
        let mut budget = Budget::new(100000, 10000);
        let mut graph = GraphTracker::default();
        let mut f = accessor(&mut budget);
        f.set_field("self", f.clone(), &mut budget).unwrap();
        let root = R::array(vec![f.clone(), f.clone()]);
        let wire = graph.encode(&root, &mut budget).unwrap();
        let decoded = graph.decode(&wire, &mut budget).unwrap();
        assert_eq!(decoded, root);
        assert_eq!(decoded.get("0"), Some(f.clone()));
        let snapshot = encode(&root, &mut budget).unwrap();
        let restored = graph.decode(&snapshot, &mut budget).unwrap();
        let fresh = restored.get("0").unwrap();
        assert_ne!(fresh, f);
        assert_eq!(restored.get("1"), Some(fresh.clone()));
        assert_eq!(fresh.get("self"), Some(fresh.clone()));
        assert_eq!(fresh.get("fname"), Some(R::string("bin_a.b")));
        let datum = R::object([("a".into(), R::object([("b".into(), R::Number(0.25))]))]);
        assert_eq!(fresh.invoke(&[datum], &mut budget).unwrap(), R::Number(0.2));
        assert!(fresh.invoke(&[R::object([])], &mut budget).is_err());
        assert!(graph.ingest(f.clone(), &mut budget).is_err());
    }
    #[test]
    fn accessor_descriptor_validation_is_atomic_for_known_live_nodes() {
        let mut budget = Budget::new(100000, 10000);
        let mut graph = GraphTracker::default();
        let f = accessor(&mut budget);
        let obj = R::object([("before".into(), R::Number(1.))]);
        let root = R::array(vec![obj.clone(), f.clone()]);
        let mut wire = graph.encode(&root, &mut budget).unwrap();
        let Value::Object(ref mut top) = wire else {
            panic!()
        };
        let Value::Array(nodes) = &mut top
            .iter_mut()
            .find(|(k, _)| String::from_utf16_lossy(k) == "nodes")
            .unwrap()
            .1
        else {
            panic!()
        };
        crate::value::set_field(&mut nodes[1], "entries", Value::Array(vec![])).unwrap();
        let mut descriptor = nodes[2].get("descriptor").unwrap().clone();
        crate::value::set_field(&mut descriptor, "step", Value::Number(0.2)).unwrap();
        crate::value::set_field(&mut nodes[2], "descriptor", descriptor).unwrap();
        let err = graph.decode(&wire, &mut budget).unwrap_err();
        assert!(err.contains("descriptor"), "{err}");
        assert_eq!(obj.get("before"), Some(R::Number(1.)));
        assert!(graph.take_decoded_ids().is_empty());
        let mut valid = graph.encode(&f, &mut budget).unwrap();
        let Value::Object(ref mut top) = valid else {
            panic!()
        };
        let Value::Array(nodes) = &mut top
            .iter_mut()
            .find(|(k, _)| String::from_utf16_lossy(k) == "nodes")
            .unwrap()
            .1
        else {
            panic!()
        };
        // Preserve the fields-array edge while updating mutable metadata.
        let mut entries = nodes[0].get("entries").unwrap().clone();
        let Value::Array(ref mut entries) = entries else {
            panic!()
        };
        let Value::Array(first) = &mut entries[0] else {
            panic!()
        };
        first[1] = Value::Number(99.);
        crate::value::set_field(&mut nodes[0], "entries", Value::Array(entries.clone())).unwrap();
        assert_eq!(graph.decode(&valid, &mut budget).unwrap(), f);
        assert_eq!(f.get("start"), Some(R::Number(99.)));
        assert!(graph.take_changes());
    }
    #[test]
    fn accessor_cycles_are_tracked_on_assignment_and_reclaimed() {
        let graph = Rc::new(RefCell::new(GraphTracker::default()));
        let mut budget = Budget::new(100000, 10000);
        budget.graph = Some(graph.clone());
        let mut f = accessor(&mut budget);
        let mut object = R::object([]);
        f.set_field("object", object.clone(), &mut budget).unwrap();
        object.set_field("f", f.clone(), &mut budget).unwrap();
        let R::Accessor(value) = &f else { panic!() };
        let weak = Rc::downgrade(value);
        graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_some());
        drop(f);
        drop(object);
        graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
    }
    #[test]
    fn arbitrary_callable_descriptors_and_oversized_graphs_are_rejected() {
        let mut budget = Budget::new(100000, 10000);
        let mut graph = GraphTracker::default();
        let f = accessor(&mut budget);
        let wire = encode(&f, &mut budget).unwrap();
        assert!(graph.decode(&wire, &mut Budget::new(5, 1000)).is_err());
        assert!(graph.decode(&wire, &mut Budget::new(10000, 1)).is_err());
        for descriptor in [
            r#"{"kind":"javascript","source":"return 1"}"#,
            r#"{"kind":"bin","field":"x","start":0,"stop":1,"step":0}"#,
            r#"{"kind":"bin","field":"x","start":0,"stop":1,"step":1,"source":"evil"}"#,
        ] {
            let source = format!(
                r#"{{"version":1,"root":{{"ref":0}},"nodes":[{{"type":"accessor","descriptor":{descriptor},"entries":[]}}]}}"#
            );
            let invalid =
                mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap();
            assert!(graph.decode(&invalid, &mut budget).is_err());
        }
    }
}

#[cfg(test)]
mod set_tests {
    use super::*;
    fn wire(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn sets_preserve_intern_keys_aliases_cycles_and_stable_identity() {
        let input = wire(
            r#"{"version":1,"root":{"ref":0},"nodes":[{"type":"internset","values":[{"ref":1},{"ref":0}],"entries":[["note",{"ref":1}]],"intern":[[100,{"ref":1}],[{"ref":0},{"ref":0}]]},{"type":"date","value":300}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut tracker = GraphTracker::default();
        let value = tracker.decode(&input, &mut budget).unwrap();
        assert_eq!(value.get("size"), Some(R::Number(2.)));
        assert_eq!(encode(&value, &mut budget).unwrap(), input);
        assert_eq!(
            value.clone().into_value(&mut budget, 0).unwrap(),
            wire(r#"{"note":300}"#)
        );
        let stable = tracker.encode(&value, &mut budget).unwrap();
        let alias = tracker.decode(&stable, &mut budget).unwrap();
        assert_eq!(alias, value);
        assert_eq!(alias.get("note"), value.get("note"));
        drop(alias);
        drop(value);
        tracker.collect(&mut budget).unwrap();
        assert!(tracker.live_ids(&mut budget).unwrap().is_empty());
    }
    #[test]
    fn set_hydration_rejects_invalid_graphs_before_changing_live_values() {
        let input = wire(
            r#"{"version":1,"root":{"ref":0},"nodes":[{"type":"set","values":[1,2],"entries":[]}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut tracker = GraphTracker::default();
        let value = tracker.decode(&input, &mut budget).unwrap();
        let stable = tracker.encode(&value, &mut budget).unwrap();
        for replacement in [
            r#"[1,1]"#,
            r#"[0,{"type":"number","value":"-0"}]"#,
            r#"[{"type":"number","value":"NaN"},{"type":"number","value":"NaN"}]"#,
            r#"[{"ref":9}]"#,
        ] {
            let mut bad = stable.clone();
            let Value::Array(mut nodes) = bad.get("nodes").unwrap().clone() else {
                panic!()
            };
            crate::value::set_field(&mut nodes[0], "values", wire(replacement)).unwrap();
            crate::value::set_field(&mut bad, "nodes", Value::Array(nodes)).unwrap();
            assert!(tracker.decode(&bad, &mut budget).is_err());
            assert_eq!(encode(&value, &mut budget).unwrap(), input);
        }
        let mut short = Budget::new(10, 1000);
        assert!(tracker.decode(&stable, &mut short).is_err());
        assert_eq!(encode(&value, &mut budget).unwrap(), input);
        let mut wrong = stable.clone();
        let Value::Array(mut nodes) = wrong.get("nodes").unwrap().clone() else {
            panic!()
        };
        crate::value::set_field(&mut nodes[0], "type", string("internset")).unwrap();
        crate::value::set_field(&mut nodes[0], "intern", wire("[[1,1],[2,2]]")).unwrap();
        crate::value::set_field(&mut wrong, "nodes", Value::Array(nodes)).unwrap();
        assert!(
            tracker
                .decode(&wrong, &mut budget)
                .unwrap_err()
                .contains("type mismatch")
        );
        assert_eq!(value.get("size"), Some(R::Number(2.)));
    }
}

#[cfg(test)]
mod selection_accessor_tests {
    use super::*;
    #[test]
    fn selection_getter_graph_keeps_descriptor_separate_from_mutable_metadata() {
        let wire=mcp_protocol_rust::json::parse(br#"{"version":1,"root":{"ref":0},"nodes":[{"type":"accessor","descriptor":{"kind":"selection-field","path":["a","b"]},"entries":[["fields",{"ref":1}],["fname","changed"]]},{"type":"array","values":["changed"]}]}"#,Default::default()).unwrap();
        let mut budget = Budget::new(10000, 1000);
        let mut tracker = GraphTracker::default();
        let getter = tracker.decode(&wire, &mut budget).unwrap();
        let row = R::object([("a".into(), R::object([("b".into(), R::Number(7.))]))]);
        assert_eq!(getter.invoke(&[row], &mut budget).unwrap(), R::Number(7.));
        assert_eq!(getter.get("name"), Some(R::string("")));
        assert_eq!(getter.get("fname"), Some(R::string("changed")));
        assert_eq!(encode(&getter, &mut budget).unwrap(), wire);
    }
}
