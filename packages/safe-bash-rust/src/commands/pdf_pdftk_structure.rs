use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{ObjectId, PageOutput, PageSource, Tokens, Value};
use std::collections::{BTreeMap, BTreeSet};

type Owned = Value<'static>;
fn number(value: usize) -> Owned {
    Value::Word(value.to_string().into_bytes().into())
}
fn dict(entries: Vec<(&'static [u8], Owned)>) -> Owned {
    Value::Dict(
        entries
            .into_iter()
            .map(|(key, value)| (key.into(), value))
            .collect(),
    )
}
fn put(value: &mut Owned, key: &'static [u8], item: Owned) -> Option<()> {
    let Value::Dict(entries) = value else {
        return None;
    };
    set(entries, key, item);
    Some(())
}
fn integer(value: &Value<'_>) -> Option<usize> {
    let n = value.number()?;
    (n >= 0. && n.fract() == 0. && n <= 9_007_199_254_740_991.).then_some(n as usize)
}
fn same(a: Option<&Value<'_>>, b: &Value<'_>) -> bool {
    a.and_then(Value::reference)
        .is_some_and(|id| Some(id) == b.reference())
}
struct Annotation {
    source: ObjectId,
    target: usize,
    value: Owned,
    key: usize,
    parent: Option<Owned>,
}
struct Page {
    target: usize,
    value: Owned,
    expected: Option<Vec<Owned>>,
    content: Vec<Owned>,
    annotations: Vec<Annotation>,
}
struct Assembly<'c, 'a> {
    output: &'c mut PageOutput,
    source: &'c mut PageSource<'a>,
    tokens: Tokens,
    pages: BTreeMap<ObjectId, Page>,
    visited: BTreeSet<ObjectId>,
    parents: BTreeMap<usize, Owned>,
    parent_nodes: BTreeSet<ObjectId>,
    diagnostic: &'static str,
}
impl Assembly<'_, '_> {
    fn source(&mut self, value: &Owned) -> Option<Owned> {
        self.source.objects.resolve(value).map(Value::into_owned)
    }
    fn target(&mut self, value: &Value<'_>) -> Option<Owned> {
        let mut value = value.clone().into_owned();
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
    fn save(&mut self, value: &Owned, id: Option<usize>) -> Option<Owned> {
        let mut body = Vec::new();
        encode(value, &mut body).ok()?;
        self.tokens.reserve(body.len().checked_add(256)?)?;
        let id = if let Some(id) = id {
            self.output.remaining = self
                .output
                .remaining
                .checked_add(self.output.bodies[id - 1].len())?
                .checked_sub(body.len())?;
            self.output.bodies[id - 1] = body;
            id
        } else {
            self.output.remaining = self.output.remaining.checked_sub(body.len())?;
            self.output.bodies.push(body);
            self.output.bodies.len()
        };
        Some(Value::Ref((id, 0)))
    }
    fn metadata(&mut self, node: &Owned, depth: usize) -> Option<Owned> {
        if depth > 128 {
            return None;
        }
        if let Some(id) = node.reference() {
            let (_, mut cursor) = self.source.objects.object(id)?;
            cursor.skip();
            if cursor.0.starts_with(b"stream") {
                self.diagnostic = "Cannot preserve PDFtk tagged structure: stream metadata";
                return None;
            }
        }
        match self.source(node)? {
            Value::Array(items) => Some(Value::Array(
                items
                    .iter()
                    .map(|item| self.metadata(item, depth + 1))
                    .collect::<Option<_>>()?,
            )),
            Value::Dict(entries) => Some(Value::Dict(
                entries
                    .into_iter()
                    .map(|(key, value)| Some((key, self.metadata(&value, depth + 1)?)))
                    .collect::<Option<_>>()?,
            )),
            value => Some(value),
        }
    }
    fn number_tree(&mut self, node: &Owned, depth: usize) -> Option<()> {
        if depth > 128
            || node
                .reference()
                .is_some_and(|id| !self.parent_nodes.insert(id))
        {
            return None;
        }
        let tree = self.source(node)?;
        if let Some(nums) = tree.get(b"Nums") {
            let Value::Array(nums) = self.source(nums)? else {
                return None;
            };
            if !nums.len().is_multiple_of(2) {
                return None;
            }
            for pair in nums.as_chunks::<2>().0 {
                self.tokens.reserve(256)?;
                let key = integer(&self.source(&pair[0])?)?;
                if self.parents.insert(key, pair[1].clone()).is_some() {
                    return None;
                }
            }
        }
        if let Some(kids) = tree.get(b"Kids") {
            let Value::Array(kids) = self.source(kids)? else {
                return None;
            };
            for kid in kids {
                self.number_tree(&kid, depth + 1)?;
            }
        }
        Some(())
    }
    fn branch(
        &mut self,
        node: &Owned,
        parent: &Owned,
        original_parent: &Owned,
        inherited: Option<&Owned>,
        depth: usize,
    ) -> Option<Vec<Owned>> {
        if depth > 128 {
            return None;
        }
        let value = self.source(node)?;
        if let Value::Array(kids) = value {
            let mut result = Vec::new();
            for kid in kids {
                result.extend(self.branch(&kid, parent, original_parent, inherited, depth + 1)?);
            }
            return Some(result);
        }
        let pg = value.get(b"Pg").or(inherited);
        let selected = pg
            .and_then(Value::reference)
            .filter(|id| self.pages.contains_key(id));
        if value.number().is_some() || value.get(b"MCID").is_some() {
            let Some(id) = selected else {
                return Some(vec![]);
            };
            if value.get(b"Stm").is_some() || value.get(b"StmOwn").is_some() {
                self.diagnostic =
                    "Cannot preserve PDFtk tagged structure: marked content in external streams";
                return None;
            }
            let mcid = if let Some(mcid) = value.get(b"MCID") {
                integer(&self.source(mcid)?)?
            } else {
                integer(&value)?
            };
            let page = self.pages.get_mut(&id)?;
            if !same(page.expected.as_ref()?.get(mcid), original_parent)
                || page.content.get(mcid)?.word() != Some(b"null")
            {
                return None;
            }
            page.content[mcid] = parent.clone();
            return Some(vec![if value.number().is_some() {
                value
            } else {
                dict(vec![
                    (b"Type", Value::Word(b"/MCR".as_slice().into())),
                    (b"Pg", Value::Ref((page.target, 0))),
                    (b"MCID", number(mcid)),
                ])
            }]);
        }
        if value.get(b"Type").and_then(Value::word) == Some(b"/OBJR") {
            let Some(id) = selected else {
                return Some(vec![]);
            };
            let object = value.get(b"Obj")?.reference()?;
            let key = self
                .pages
                .get(&id)?
                .annotations
                .iter()
                .find(|annot| annot.source == object)?
                .key;
            if !same(self.parents.get(&key), original_parent) {
                return None;
            }
            let page = self.pages.get_mut(&id)?;
            let annot = page
                .annotations
                .iter_mut()
                .find(|annot| annot.source == object)?;
            if annot.parent.is_some() {
                return None;
            }
            annot.parent = Some(parent.clone());
            return Some(vec![dict(vec![
                (b"Type", Value::Word(b"/OBJR".as_slice().into())),
                (b"Pg", Value::Ref((page.target, 0))),
                (b"Obj", Value::Ref((annot.target, 0))),
            ])]);
        }
        self.tokens.reserve(64)?;
        if !same(value.get(b"P"), original_parent) || !self.visited.insert(node.reference()?) {
            return None;
        }
        for (key, diagnostic) in [
            (
                b"ID".as_slice(),
                "Cannot preserve PDFtk tagged structure: element ID relationships",
            ),
            (
                b"Ref".as_slice(),
                "Cannot preserve PDFtk tagged structure: cross-element Ref relationships",
            ),
            (
                b"NS".as_slice(),
                "Cannot preserve PDFtk tagged structure: element NS relationships",
            ),
            (
                b"AF".as_slice(),
                "Cannot preserve PDFtk tagged structure: element AF relationships",
            ),
        ] {
            if value.get(key).is_some() {
                self.diagnostic = diagnostic;
                return None;
            }
        }
        let target = self.save(&Value::Word(b"null".as_slice().into()), None)?;
        let kids = match value.get(b"K") {
            Some(kids) => self.branch(kids, &target, node, pg, depth + 1)?,
            None => vec![],
        };
        let original_kids = match value.get(b"K") {
            Some(kids) => Some(self.source(kids)?),
            None => None,
        };
        if kids.is_empty()
            && !(selected.is_some()
                && (original_kids.is_none()
                    || matches!(&original_kids, Some(Value::Array(items)) if items.is_empty())))
        {
            return Some(vec![]);
        }
        let Value::Dict(entries) = &value else {
            return None;
        };
        let mut result = dict(vec![]);
        for (key, item) in entries {
            if matches!(key.as_ref(), b"P" | b"Pg" | b"K") {
                continue;
            }
            let copied = self.metadata(item, 0)?;
            if let Value::Dict(entries) = &mut result {
                entries.push((key.clone(), copied));
            }
        }
        put(&mut result, b"P", parent.clone())?;
        if value.get(b"Pg").is_some()
            && let Some(id) = selected
        {
            put(&mut result, b"Pg", Value::Ref((self.pages[&id].target, 0)))?;
        }
        if same(
            Some(original_parent),
            &self
                .source
                .catalog
                .get(b"StructTreeRoot")?
                .clone()
                .into_owned(),
        ) && result.get(b"Lang").is_none()
        {
            if let Some(lang) = self.source.catalog.get(b"Lang").cloned() {
                let lang = self.metadata(&lang.into_owned(), 0)?;
                put(&mut result, b"Lang", lang)?;
            }
        }
        let kids = if matches!(original_kids, Some(Value::Array(_))) || kids.is_empty() {
            Value::Array(kids)
        } else {
            kids.into_iter().next()?
        };
        put(&mut result, b"K", kids)?;
        self.save(&result, Some(target.reference()?.0))?;
        Some(vec![target])
    }
    fn assemble(
        &mut self,
        root: &Owned,
        source_root: &Owned,
        selection: &BTreeMap<usize, usize>,
    ) -> Option<()> {
        self.tokens
            .reserve(self.output.bodies[0].len().checked_mul(2)?)?;
        let mut catalog_bytes = self.output.bodies[0].clone();
        catalog_bytes.extend_from_slice(b">>");
        let mut catalog = Cursor(&catalog_bytes)
            .value(0, &mut self.tokens, true)?
            .into_owned();
        let reference = match catalog.get(b"StructTreeRoot") {
            Some(reference) => reference.clone(),
            None => self.save(
                &dict(vec![
                    (b"Type", Value::Word(b"/StructTreeRoot".as_slice().into())),
                    (b"K", Value::Array(vec![])),
                    (b"ParentTree", dict(vec![(b"Nums", Value::Array(vec![]))])),
                    (b"ParentTreeNextKey", number(0)),
                ]),
                None,
            )?,
        };
        let mut target = self.target(&reference)?;
        for key in [b"RoleMap".as_slice(), b"ClassMap".as_slice()] {
            let Some(incoming) = root.get(key) else {
                continue;
            };
            let Value::Dict(incoming) = self.metadata(incoming, 0)? else {
                return None;
            };
            let mut existing = target.get(key).cloned().unwrap_or_else(|| dict(vec![]));
            for (name, value) in incoming {
                if let Some(previous) = existing.get(&name) {
                    let mut left = Vec::new();
                    let mut right = Vec::new();
                    encode(previous, &mut left).ok()?;
                    encode(&value, &mut right).ok()?;
                    if left != right {
                        self.diagnostic = "Cannot preserve PDFtk tagged structure: conflicting RoleMap or ClassMap definition";
                        return None;
                    }
                } else if let Value::Dict(entries) = &mut existing {
                    entries.push((name, value));
                } else {
                    return None;
                }
            }
            put(&mut target, key, existing)?;
        }
        if let Some(tree) = root.get(b"ParentTree") {
            self.number_tree(tree, 0)?;
        }
        let mut source_keys = BTreeSet::new();
        for (&number, &target) in selection {
            self.tokens.reserve(512)?;
            let source_id = *self.source.pages.get(number.checked_sub(1)?)?;
            let source = self.source(&Value::Ref(source_id))?;
            let value = self.target(&Value::Ref((target, 0)))?;
            let expected = if let Some(key) = source.get(b"StructParents") {
                let key = integer(&self.source(key)?)?;
                if !source_keys.insert(key) {
                    return None;
                }
                let content = self.parents.get(&key)?.clone();
                let Value::Array(content) = self.source(&content)? else {
                    return None;
                };
                Some(content)
            } else {
                None
            };
            let mut annotations = Vec::new();
            if let Some(annots) = source.get(b"Annots") {
                let Value::Array(annots) = self.source(annots)? else {
                    return None;
                };
                let Value::Array(target_annots) = self.target(value.get(b"Annots")?)? else {
                    return None;
                };
                for (index, annot) in annots.into_iter().enumerate() {
                    let original = self.source(&annot)?;
                    let Some(key) = original.get(b"StructParent") else {
                        continue;
                    };
                    let key = integer(&self.source(key)?)?;
                    if !source_keys.insert(key) {
                        return None;
                    }
                    let target = target_annots.get(index)?.reference()?.0;
                    let value = self.target(&Value::Ref((target, 0)))?;
                    annotations.push(Annotation {
                        source: annot.reference()?,
                        target,
                        value,
                        key,
                        parent: None,
                    });
                }
            }
            let content = expected
                .as_ref()
                .map(|items| vec![Value::Word(b"null".as_slice().into()); items.len()])
                .unwrap_or_default();
            self.pages.insert(
                source_id,
                Page {
                    target,
                    value,
                    expected,
                    content,
                    annotations,
                },
            );
        }
        let added = self.branch(root.get(b"K")?, &reference, source_root, None, 0)?;
        let Value::Array(mut kids) = self.target(target.get(b"K")?)? else {
            return None;
        };
        kids.extend(added);
        put(&mut target, b"K", Value::Array(kids))?;
        let tree = self.target(target.get(b"ParentTree")?)?;
        let Value::Array(mut nums) = self.target(tree.get(b"Nums")?)? else {
            return None;
        };
        let mut next = integer(target.get(b"ParentTreeNextKey")?)?;
        for (_, mut page) in std::mem::take(&mut self.pages) {
            if let Some(expected) = page.expected {
                if expected
                    .iter()
                    .zip(&page.content)
                    .any(|(a, b)| (a.word() == Some(b"null")) != (b.word() == Some(b"null")))
                {
                    return None;
                }
                put(&mut page.value, b"StructParents", number(next))?;
                nums.extend([number(next), Value::Array(page.content)]);
                next = next.checked_add(1)?;
                self.save(&page.value, Some(page.target))?;
            }
            for mut annot in page.annotations {
                put(&mut annot.value, b"StructParent", number(next))?;
                nums.extend([number(next), annot.parent?]);
                next = next.checked_add(1)?;
                self.save(&annot.value, Some(annot.target))?;
            }
        }
        put(
            &mut target,
            b"ParentTree",
            dict(vec![(b"Nums", Value::Array(nums))]),
        )?;
        put(&mut target, b"ParentTreeNextKey", number(next))?;
        self.save(&target, Some(reference.reference()?.0))?;
        put(&mut catalog, b"StructTreeRoot", reference)?;
        let mut mark = catalog
            .get(b"MarkInfo")
            .cloned()
            .unwrap_or_else(|| dict(vec![]));
        if let Some(incoming) = self.source.catalog.get(b"MarkInfo").cloned() {
            let Value::Dict(entries) = self.metadata(&incoming.into_owned(), 0)? else {
                return None;
            };
            for (key, value) in entries {
                if !matches!(value.word(), Some(b"true" | b"false")) {
                    return None;
                }
                let previous = mark.get(&key);
                if previous.is_some_and(|v| !matches!(v.word(), Some(b"true" | b"false"))) {
                    return None;
                }
                let value = Value::Word(
                    if value.word() == Some(b"true")
                        || previous.and_then(Value::word) == Some(b"true")
                    {
                        b"true".as_slice().into()
                    } else {
                        b"false".as_slice().into()
                    },
                );
                let Value::Dict(entries) = &mut mark else {
                    return None;
                };
                if let Some(entry) = entries.iter_mut().find(|(name, _)| name == &key) {
                    entry.1 = value;
                } else {
                    entries.push((key, value));
                }
            }
        }
        put(&mut mark, b"Marked", Value::Word(b"true".as_slice().into()))?;
        put(&mut catalog, b"MarkInfo", mark)?;
        self.save(&catalog, Some(1))?;
        // The assembly writer keeps its catalog open until finish().
        let length = self.output.bodies[0].len().checked_sub(2)?;
        self.output.bodies[0].truncate(length);
        Some(())
    }
}
impl PageOutput {
    pub(super) fn pdftk_structure(
        &mut self,
        source: &mut PageSource<'_>,
        pages: &BTreeMap<usize, usize>,
    ) -> Result<(), &'static str> {
        const INVALID: &str = "Cannot preserve PDFtk tagged structure: unsupported or inconsistent relationships or resource limit exceeded";
        let Some(reference) = source.catalog.get(b"StructTreeRoot").cloned() else {
            for &number in pages.keys() {
                let id = *source
                    .pages
                    .get(number.checked_sub(1).ok_or(INVALID)?)
                    .ok_or(INVALID)?;
                let (page, _) = source.objects.object(id).ok_or(INVALID)?;
                if page.get(b"StructParents").is_some() {
                    return Err(
                        "Cannot preserve PDFtk tagged structure: page tags without StructTreeRoot",
                    );
                }
                if let Some(annots) = page.get(b"Annots")
                    && let Some(Value::Array(annots)) = source.objects.resolve(annots)
                {
                    for annot in annots {
                        if source
                            .objects
                            .resolve(&annot)
                            .is_some_and(|value| value.get(b"StructParent").is_some())
                        {
                            return Err(
                                "Cannot preserve PDFtk tagged structure: annotation tags without StructTreeRoot",
                            );
                        }
                    }
                }
            }
            return Ok(());
        };
        let root = source
            .objects
            .resolve(&reference)
            .ok_or(INVALID)?
            .into_owned();
        let Value::Dict(entries) = &root else {
            return Err(INVALID);
        };
        for (key, _) in entries {
            if !matches!(
                key.as_ref(),
                b"Type" | b"K" | b"ParentTree" | b"ParentTreeNextKey" | b"RoleMap" | b"ClassMap"
            ) {
                return Err(
                    "Cannot preserve PDFtk tagged structure: unsupported StructTreeRoot metadata (including IDTree and namespaces)",
                );
            }
        }
        let mut tokens = Tokens::new(self.limit);
        tokens.memory = self.memory.clone();
        let mut assembly = Assembly {
            output: self,
            source,
            tokens,
            pages: BTreeMap::new(),
            visited: BTreeSet::new(),
            parents: BTreeMap::new(),
            parent_nodes: BTreeSet::new(),
            diagnostic: INVALID,
        };
        let result = assembly.assemble(&root, &reference.into_owned(), pages);
        result.ok_or(assembly.diagnostic)
    }
}
