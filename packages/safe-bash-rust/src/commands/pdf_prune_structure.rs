use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{PageOutput, Tokens, Value};
use std::collections::BTreeSet;

type Owned = Value<'static>;
fn null() -> Owned {
    Value::Word(b"null".as_slice().into())
}
fn put(value: &mut Owned, key: &'static [u8], item: Owned) -> Option<()> {
    let Value::Dict(entries) = value else {
        return None;
    };
    set(entries, key, item);
    Some(())
}
fn remove(value: &mut Owned, key: &[u8]) {
    if let Value::Dict(entries) = value {
        entries.retain(|(name, _)| name.as_ref() != key);
    }
}
struct Prune<'a> {
    output: &'a mut PageOutput,
    tokens: Tokens,
    keys: BTreeSet<usize>,
}

impl Prune<'_> {
    fn read(&mut self, node: &Value<'_>) -> Option<Owned> {
        let mut value = node.clone().into_owned();
        for _ in 0..128 {
            let Some((id, generation)) = value.reference() else {
                return Some(value);
            };
            if generation != 0 {
                return None;
            }
            value = Cursor(self.output.bodies.get(id.checked_sub(1)?)?)
                .value(0, &mut self.tokens, true)?
                .into_owned();
        }
        None
    }
    fn save(&mut self, node: &Owned, value: Owned) -> Option<Owned> {
        let Some((id, _)) = node.reference() else {
            return Some(value);
        };
        let mut body = Vec::new();
        encode(&value, &mut body).ok()?;
        self.tokens.reserve(body.len() + 256)?;
        self.output.remaining = self
            .output
            .remaining
            .checked_add(self.output.bodies[id - 1].len())?
            .checked_sub(body.len())?;
        self.output.bodies[id - 1] = body;
        Some(node.clone())
    }
    fn keep_key(&mut self, value: Option<&Owned>) -> Option<()> {
        if let Some(node) = value {
            let value = self.read(node)?;
            if let Some(key) = value
                .number()
                .filter(|key| *key >= 0. && key.fract() == 0. && *key <= 9_007_199_254_740_991.)
            {
                if !self.keys.contains(&(key as usize)) {
                    self.tokens.reserve(32)?;
                    self.keys.insert(key as usize);
                }
            }
        }
        Some(())
    }
    fn branch(
        &mut self,
        node: &Owned,
        inherited: Option<&Owned>,
        depth: usize,
    ) -> Option<Option<Owned>> {
        if depth > 128 {
            return None;
        }
        let mut value = self.read(node)?;
        if let Value::Array(children) = value {
            let mut kept = Vec::new();
            for child in children {
                if let Some(child) = self.branch(&child, inherited, depth + 1)? {
                    kept.push(child);
                }
            }
            if !kept.is_empty() {
                return Some(Some(self.save(node, Value::Array(kept))?));
            }
        } else if matches!(value, Value::Dict(_)) || value.number().is_some() {
            let pg = value.get(b"Pg").or(inherited).cloned();
            let page = match pg.as_ref().filter(|pg| pg.reference().is_some()) {
                Some(pg) => self.read(pg)?,
                None => null(),
            };
            if value.number().is_some() || value.get(b"MCID").is_some() {
                if matches!(page, Value::Dict(_)) {
                    let stream = match value.get(b"Stm") {
                        Some(stream) => self.read(stream)?,
                        None => null(),
                    };
                    self.keep_key(
                        stream
                            .get(b"StructParents")
                            .or_else(|| page.get(b"StructParents")),
                    )?;
                    return Some(Some(node.clone()));
                }
            } else if value.get(b"Type").and_then(Value::word) == Some(b"/OBJR") {
                let object = value.get(b"Obj").cloned().unwrap_or_else(null);
                let annots = match page.get(b"Annots") {
                    Some(annots) => self.read(annots)?,
                    None => null(),
                };
                if let Value::Array(annots) = annots
                    && object.reference().is_some()
                    && annots
                        .iter()
                        .any(|annot| annot.reference() == object.reference())
                {
                    let annotation = self.read(&object)?;
                    self.keep_key(annotation.get(b"StructParent"))?;
                    return Some(Some(node.clone()));
                }
            } else {
                let original = value.get(b"K").cloned();
                let resolved = match &original {
                    Some(kids) => self.read(kids)?,
                    None => null(),
                };
                let empty = original.is_none()
                    || matches!(&resolved, Value::Array(items) if items.is_empty());
                let kids = match original {
                    Some(kids) => self.branch(&kids, pg.as_ref(), depth + 1)?,
                    None => None,
                };
                if kids.is_some() || (matches!(page, Value::Dict(_)) && empty) {
                    if let Some(kids) = kids {
                        put(&mut value, b"K", kids)?;
                    } else {
                        remove(&mut value, b"K");
                    }
                    if !matches!(page, Value::Dict(_)) {
                        remove(&mut value, b"Pg");
                    }
                    return Some(Some(self.save(node, value)?));
                }
            }
        }
        self.save(node, null())?;
        Some(None)
    }
    fn index(
        &mut self,
        node: &Owned,
        names: bool,
        depth: usize,
    ) -> Option<(Owned, Option<Owned>, Option<Owned>)> {
        if depth > 128 {
            return None;
        }
        let mut value = self.read(node)?;
        if !matches!(value, Value::Dict(_)) {
            return Some((null(), None, None));
        }
        let field: &'static [u8] = if names { b"Names" } else { b"Nums" };
        let (mut first, mut last) = (None, None);
        if let Some(pairs) = value.get(field) {
            let Value::Array(pairs) = self.read(pairs)? else {
                return None;
            };
            let mut kept = Vec::new();
            for pair in pairs.as_chunks::<2>().0 {
                let target = self.read(&pair[1])?;
                let included = if names {
                    matches!(target, Value::Dict(_))
                } else {
                    pair[0].number().is_some_and(|key| {
                        key >= 0. && key.fract() == 0. && self.keys.contains(&(key as usize))
                    })
                };
                if !included {
                    continue;
                }
                let target = if let Value::Array(entries) = target {
                    let mut retained = Vec::new();
                    for entry in entries {
                        retained.push(if matches!(self.read(&entry)?, Value::Dict(_)) {
                            entry
                        } else {
                            null()
                        });
                    }
                    self.save(&pair[1], Value::Array(retained))?
                } else if matches!(target, Value::Dict(_)) {
                    pair[1].clone()
                } else {
                    continue;
                };
                kept.extend([pair[0].clone(), target]);
                first.get_or_insert_with(|| pair[0].clone());
                last = Some(pair[0].clone());
            }
            put(&mut value, field, Value::Array(kept))?;
        }
        if let Some(kids) = value.get(b"Kids") {
            let Value::Array(kids) = self.read(kids)? else {
                return None;
            };
            let mut kept = Vec::new();
            for child in kids {
                let (child, start, end) = self.index(&child, names, depth + 1)?;
                if let Some(start) = start {
                    kept.push(child);
                    first.get_or_insert(start);
                    last = end;
                }
            }
            put(&mut value, b"Kids", Value::Array(kept))?;
        }
        if let (Some(first), Some(last)) = (&first, &last) {
            put(
                &mut value,
                b"Limits",
                Value::Array(vec![first.clone(), last.clone()]),
            )?;
        } else {
            remove(&mut value, b"Limits");
        }
        Some((self.save(node, value)?, first, last))
    }
}

impl PageOutput {
    pub(super) fn prune_structure(&mut self) -> Option<()> {
        let mut tokens = Tokens::new(self.limit);
        tokens.memory = self.memory.clone();
        let mut catalog = Cursor(&self.bodies[0])
            .value(0, &mut tokens, true)?
            .into_owned();
        let Some(reference) = catalog.get(b"StructTreeRoot").cloned() else {
            return Some(());
        };
        let mut prune = Prune {
            output: self,
            tokens,
            keys: BTreeSet::new(),
        };
        let mut root = prune.read(&reference)?;
        if let Some(kids) = root.get(b"K") {
            let kids = prune.branch(kids, None, 0)?.unwrap_or(Value::Array(vec![]));
            put(&mut root, b"K", kids)?;
        }
        for field in [b"ParentTree".as_slice(), b"IDTree".as_slice()] {
            if let Some(tree) = root.get(field) {
                let (tree, _, last) = prune.index(tree, field == b"IDTree", 0)?;
                put(&mut root, field, tree)?;
                if field == b"ParentTree" {
                    let next = last.and_then(|last| last.number()).unwrap_or(-1.) + 1.;
                    put(
                        &mut root,
                        b"ParentTreeNextKey",
                        Value::Word(next.to_string().into_bytes().into()),
                    )?;
                }
            }
        }
        let root = prune.save(&reference, root)?;
        put(&mut catalog, b"StructTreeRoot", root)?;
        prune.save(&Value::Word(b"1 0 R".as_slice().into()), catalog)?;
        Some(())
    }
}
