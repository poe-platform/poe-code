use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{PageOutput, Tokens, Value};
use std::collections::{BTreeMap, BTreeSet};

type Owned = Value<'static>;
fn integer(value: &Value<'_>) -> Option<usize> {
    let number = value.number()?;
    (number >= 0. && number.fract() == 0. && number <= 9_007_199_254_740_991.)
        .then_some(number as usize)
}
fn number(value: usize) -> Owned {
    Value::Word(value.to_string().into_bytes().into())
}
fn same(a: Option<&Value<'_>>, b: &Value<'_>) -> bool {
    a.and_then(Value::reference)
        .is_some_and(|id| Some(id) == b.reference())
}
fn put(value: &mut Owned, key: &'static [u8], item: Owned) -> Option<()> {
    let Value::Dict(entries) = value else {
        return None;
    };
    set(entries, key, item);
    Some(())
}
fn array(value: Owned) -> Vec<Owned> {
    if let Value::Array(items) = value {
        items
    } else {
        vec![value]
    }
}

struct Repair<'a> {
    output: &'a mut PageOutput,
    tokens: Tokens,
    owners: BTreeMap<usize, Owned>,
}
struct Annotation {
    reference: Owned,
    value: Owned,
    key: usize,
    parent: Option<Owned>,
}
struct Occurrence {
    page: Owned,
    original: Owned,
    original_annotations: Vec<Owned>,
    tree: Owned,
    content: Vec<Owned>,
    copied_content: Vec<Owned>,
    annotations: Vec<Annotation>,
    visited: BTreeSet<(usize, usize)>,
}

impl Repair<'_> {
    fn read(&mut self, value: &Value<'_>) -> Option<Owned> {
        let mut value = value.clone().into_owned();
        for _ in 0..128 {
            let Some((id, generation)) = value.reference() else {
                return Some(value);
            };
            if generation != 0 {
                return None;
            }
            let body = self.output.bodies.get(id.checked_sub(1)?)?;
            value = Cursor(body).value(0, &mut self.tokens, true)?.into_owned();
        }
        None
    }
    fn save(&mut self, value: Owned, id: Option<usize>) -> Option<Owned> {
        let mut body = Vec::new();
        encode(&value, &mut body).ok()?;
        self.tokens.reserve(body.len() + 256)?;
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
    fn lookup(&mut self, node: &Value<'_>, key: usize, depth: usize) -> Option<Option<Owned>> {
        if depth > 128 {
            return None;
        }
        let tree = self.read(node)?;
        if let Some(nums) = tree.get(b"Nums") {
            let Value::Array(nums) = self.read(nums)? else {
                return None;
            };
            for pair in nums.as_chunks::<2>().0 {
                if integer(&pair[0])? == key {
                    return Some(Some(pair[1].clone()));
                }
            }
        }
        if let Some(kids) = tree.get(b"Kids") {
            let Value::Array(kids) = self.read(kids)? else {
                return None;
            };
            for kid in kids {
                let child = self.read(&kid)?;
                if let Some(limits) = child.get(b"Limits") {
                    let Value::Array(limits) = self.read(limits)? else {
                        return None;
                    };
                    if key < integer(limits.first()?)? || key > integer(limits.get(1)?)? {
                        continue;
                    }
                }
                if let Some(found) = self.lookup(&kid, key, depth + 1)? {
                    return Some(Some(found));
                }
            }
        }
        Some(None)
    }
    fn maximum(&mut self, node: &Value<'_>, depth: usize) -> Option<usize> {
        if depth > 128 {
            return None;
        }
        let tree = self.read(node)?;
        let mut next = 0;
        if let Some(nums) = tree.get(b"Nums") {
            let Value::Array(nums) = self.read(nums)? else {
                return None;
            };
            for pair in nums.as_chunks::<2>().0 {
                next = next.max(integer(&pair[0])?.checked_add(1)?);
            }
        }
        if let Some(kids) = tree.get(b"Kids") {
            let Value::Array(kids) = self.read(kids)? else {
                return None;
            };
            for kid in kids {
                next = next.max(self.maximum(&kid, depth + 1)?);
            }
        }
        Some(next)
    }
    fn clone_branch(
        &mut self,
        node: &Owned,
        parent: &Owned,
        original_parent: &Owned,
        inherited: Option<&Owned>,
        occurrence: &mut Occurrence,
        depth: usize,
    ) -> Option<Vec<Owned>> {
        if depth > 128 {
            return None;
        }
        let mut value = self.read(node)?;
        if let Value::Array(items) = value {
            let mut result = Vec::new();
            for child in items {
                result.extend(self.clone_branch(
                    &child,
                    parent,
                    original_parent,
                    inherited,
                    occurrence,
                    depth + 1,
                )?);
            }
            return Some(result);
        }
        let pg = value.get(b"Pg").or(inherited).cloned();
        if value.number().is_some() || value.get(b"MCID").is_some() {
            if !same(pg.as_ref(), &occurrence.original) {
                return Some(vec![]);
            }
            if value.get(b"Stm").is_some() || value.get(b"StmOwn").is_some() {
                return None;
            }
            let mcid = integer(value.get(b"MCID").unwrap_or(&value))?;
            if !same(occurrence.content.get(mcid), original_parent)
                || occurrence.copied_content.get(mcid)?.word() != Some(b"null")
            {
                return None;
            }
            occurrence.copied_content[mcid] = parent.clone();
            if value.get(b"MCID").is_some() {
                put(&mut value, b"Pg", occurrence.page.clone())?;
            }
            return Some(vec![value]);
        }
        if value.get(b"Type").and_then(Value::word) == Some(b"/OBJR") {
            if !same(pg.as_ref(), &occurrence.original) {
                return Some(vec![]);
            }
            let object = value.get(b"Obj")?;
            if !occurrence
                .original_annotations
                .iter()
                .any(|item| same(Some(item), object))
            {
                return None;
            }
            let annot = self.read(object)?;
            let key = integer(&self.read(annot.get(b"StructParent")?)?)?;
            let target = occurrence
                .annotations
                .iter_mut()
                .find(|item| item.key == key)?;
            if target.parent.is_some()
                || !same(
                    self.lookup(&occurrence.tree, key, 0)?.as_ref(),
                    original_parent,
                )
            {
                return None;
            }
            target.parent = Some(parent.clone());
            put(&mut value, b"Obj", target.reference.clone())?;
            put(&mut value, b"Pg", occurrence.page.clone())?;
            return Some(vec![value]);
        }
        if !same(value.get(b"P"), original_parent) || !occurrence.visited.insert(node.reference()?)
        {
            return None;
        }
        if value.get(b"ID").is_some() || value.get(b"Ref").is_some() {
            return None;
        }
        let target = self.save(Value::Word(b"null".as_slice().into()), None)?;
        let original_kids = value.get(b"K")?;
        let kids = self.clone_branch(
            original_kids,
            &target,
            node,
            pg.as_ref(),
            occurrence,
            depth + 1,
        )?;
        if kids.is_empty() {
            return Some(vec![]);
        }
        let kids = if matches!(self.read(original_kids)?, Value::Array(_)) {
            Value::Array(kids)
        } else {
            kids.into_iter().next()?
        };
        put(&mut value, b"K", kids)?;
        put(&mut value, b"P", parent.clone())?;
        if let Some(pg) = pg {
            if !same(Some(&pg), &occurrence.original) {
                return None;
            }
            put(&mut value, b"Pg", occurrence.page.clone())?;
        }
        self.save(value, Some(target.reference()?.0))?;
        Some(vec![target])
    }
    fn page(&mut self, root_ref: &Owned, page_ref: Owned) -> Option<()> {
        let mut page = self.read(&page_ref)?;
        let key = page.get(b"StructParents").cloned();
        let mut annotations = Vec::new();
        if let Some(annots) = page.get(b"Annots") {
            let Value::Array(annots) = self.read(annots)? else {
                return None;
            };
            for reference in annots {
                let value = self.read(&reference)?;
                if let Some(key) = value.get(b"StructParent") {
                    reference.reference()?;
                    let key = integer(&self.read(key)?)?;
                    annotations.push(Annotation {
                        reference,
                        value,
                        key,
                        parent: None,
                    });
                }
            }
        }
        if key.is_none() && annotations.is_empty() {
            return Some(());
        }
        let mut keys = annotations
            .iter()
            .map(|annot| annot.key)
            .collect::<Vec<_>>();
        if let Some(key) = &key {
            keys.push(integer(&self.read(key)?)?);
        }
        let mut owner = None;
        let mut repeated = 0;
        for key in &keys {
            if let Some(previous) = self.owners.get(key) {
                if owner
                    .as_ref()
                    .is_some_and(|owner| !same(Some(owner), previous))
                {
                    return None;
                }
                owner = Some(previous.clone());
                repeated += 1;
            } else {
                self.tokens.reserve(128)?;
                self.owners.insert(*key, page_ref.clone());
            }
        }
        let Some(owner) = owner else { return Some(()) };
        if repeated != keys.len() || same(Some(&owner), &page_ref) {
            return None;
        }
        let mut root = self.read(root_ref)?;
        let tree = root.get(b"ParentTree")?.clone();
        let content = if let Some(key) = &key {
            let key = integer(&self.read(key)?)?;
            let entry = self.lookup(&tree, key, 0)??;
            let Value::Array(items) = self.read(&entry)? else {
                return None;
            };
            items
        } else {
            vec![]
        };
        if root.get(b"IDTree").is_some() {
            return None;
        }
        let original = self.read(&owner)?;
        let original_annotations = if let Some(annots) = original.get(b"Annots") {
            array(self.read(annots)?)
        } else {
            vec![]
        };
        let mut occurrence = Occurrence {
            page: page_ref.clone(),
            original: owner,
            original_annotations,
            tree: tree.clone(),
            copied_content: vec![Value::Word(b"null".as_slice().into()); content.len()],
            content,
            annotations,
            visited: BTreeSet::new(),
        };
        let extra = self.clone_branch(
            root.get(b"K")?,
            root_ref,
            root_ref,
            None,
            &mut occurrence,
            0,
        )?;
        if extra.is_empty()
            || occurrence
                .annotations
                .iter()
                .any(|annot| annot.parent.is_none())
        {
            return None;
        }
        if occurrence
            .content
            .iter()
            .zip(&occurrence.copied_content)
            .any(|(a, b)| (a.word() == Some(b"null")) != (b.word() == Some(b"null")))
        {
            return None;
        }
        let mut next = self.maximum(&tree, 0)?.max(
            root.get(b"ParentTreeNextKey")
                .and_then(integer)
                .unwrap_or(0),
        );
        let first = next;
        let mut nums = Vec::new();
        if key.is_some() {
            put(&mut page, b"StructParents", number(next))?;
            nums.extend([number(next), Value::Array(occurrence.copied_content)]);
            next = next.checked_add(1)?;
        }
        for mut annot in occurrence.annotations {
            put(&mut annot.value, b"StructParent", number(next))?;
            nums.extend([number(next), annot.parent?]);
            next = next.checked_add(1)?;
            self.save(annot.value, Some(annot.reference.reference()?.0))?;
        }
        if next as u64 > 9_007_199_254_740_991 {
            return None;
        }
        let mut original_tree = self.read(&tree)?;
        let mut kids = if let Some(kids) = original_tree.get(b"Kids") {
            array(self.read(kids)?)
        } else {
            let Value::Array(nums) = self.read(original_tree.get(b"Nums")?)? else {
                return None;
            };
            let limits = Value::Array(vec![
                number(integer(nums.first()?)?),
                number(integer(nums.get(nums.len().checked_sub(2)?)?)?),
            ]);
            put(&mut original_tree, b"Limits", limits)?;
            vec![self.save(original_tree, None)?]
        };
        let leaf = Value::Dict(vec![
            (b"Nums".as_slice().into(), Value::Array(nums)),
            (
                b"Limits".as_slice().into(),
                Value::Array(vec![number(first), number(next - 1)]),
            ),
        ]);
        kids.push(self.save(leaf, None)?);
        let tree = self.save(
            Value::Dict(vec![(b"Kids".as_slice().into(), Value::Array(kids))]),
            None,
        )?;
        put(&mut root, b"ParentTree", tree)?;
        put(&mut root, b"ParentTreeNextKey", number(next))?;
        let mut kids = array(self.read(root.get(b"K")?)?);
        kids.extend(extra);
        put(&mut root, b"K", Value::Array(kids))?;
        self.save(root, Some(root_ref.reference()?.0))?;
        self.save(page, Some(page_ref.reference()?.0))?;
        Some(())
    }
}

impl PageOutput {
    pub(super) fn duplicate_structure(&mut self) -> Option<()> {
        let mut tokens = Tokens::new(self.limit);
        tokens.memory = self.memory.clone();
        tokens.reserve(self.bodies[0].len().checked_mul(2)?)?;
        let mut catalog = self.bodies[0].clone();
        catalog.extend_from_slice(b">>");
        let catalog = Cursor(&catalog).value(0, &mut tokens, true)?.into_owned();
        let Some(root) = catalog.get(b"StructTreeRoot") else {
            return Some(());
        };
        let mut repair = Repair {
            output: self,
            tokens,
            owners: BTreeMap::new(),
        };
        for index in 0..repair.output.pages.len() {
            let page = Value::Ref((repair.output.pages[index], 0));
            repair.page(root, page)?;
        }
        Some(())
    }
}
