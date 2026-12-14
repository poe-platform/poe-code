use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{PageOutput, Tokens, Value};
use std::collections::{BTreeMap, BTreeSet};

type Owned = Value<'static>;
type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "Cannot merge PDF structure: invalid structure or resource limit exceeded";
fn integer(value: &Owned) -> Result<usize> {
    value
        .number()
        .filter(|n| *n >= 0. && n.fract() == 0. && *n < 9_007_199_254_740_991.)
        .map(|n| n as usize)
        .ok_or("Cannot merge PDF structure: invalid structural index")
}
fn number(value: usize) -> Owned {
    Value::Word(value.to_string().into_bytes().into())
}
fn put(value: &mut Owned, key: &'static [u8], item: Owned) -> Result<()> {
    let Value::Dict(entries) = value else {
        return Err(INVALID);
    };
    set(entries, key, item);
    Ok(())
}
fn empty() -> Owned {
    Value::Dict(Vec::new())
}
fn array(value: Owned) -> Vec<Owned> {
    if let Value::Array(items) = value {
        items
    } else {
        vec![value]
    }
}
struct Owner {
    reference: Owned,
    value: Owned,
    page: Owned,
    field: &'static [u8],
    used: BTreeSet<usize>,
    content: Vec<Owned>,
}
struct Merge<'a> {
    output: &'a mut PageOutput,
    tokens: &'a mut Tokens,
    owners: BTreeMap<usize, Owner>,
    page_owners: BTreeMap<(usize, usize), usize>,
    parents: BTreeMap<usize, Owned>,
    pages: BTreeSet<(usize, usize)>,
    visited: BTreeSet<(usize, usize)>,
}
impl Merge<'_> {
    fn read(&mut self, node: &Owned) -> Result<Owned> {
        self.tokens.reserve(256).ok_or(INVALID)?;
        let mut value = node.clone();
        for _ in 0..128 {
            let Some((id, generation)) = value.reference() else {
                return Ok(value);
            };
            if generation != 0 {
                return Err(INVALID);
            }
            value = Cursor(
                self.output
                    .bodies
                    .get(id.checked_sub(1).ok_or(INVALID)?)
                    .ok_or(INVALID)?,
            )
            .value(0, self.tokens, true)
            .ok_or(INVALID)?
            .into_owned();
        }
        Err("Cannot merge PDF structure: cyclic reference or depth limit exceeded")
    }
    fn save(&mut self, value: Owned, reference: Option<&Owned>) -> Result<Owned> {
        let mut body = Vec::new();
        encode(&value, &mut body).map_err(|_| INVALID)?;
        self.tokens.reserve(body.len() + 256).ok_or(INVALID)?;
        let id = if let Some((id, _)) = reference.and_then(Value::reference) {
            self.output.remaining = self
                .output
                .remaining
                .checked_add(self.output.bodies[id - 1].len())
                .and_then(|n| n.checked_sub(body.len()))
                .ok_or(INVALID)?;
            self.output.bodies[id - 1] = body;
            id
        } else {
            self.output.remaining = self
                .output
                .remaining
                .checked_sub(body.len())
                .ok_or(INVALID)?;
            self.output.bodies.push(body);
            self.output.bodies.len()
        };
        Ok(Value::Ref((id, 0)))
    }
    fn owner(
        &mut self,
        reference: Owned,
        value: Owned,
        field: &'static [u8],
        page: Owned,
        tagged: bool,
    ) -> Result<()> {
        let Some(key) = value.get(field) else {
            return Ok(());
        };
        if !tagged {
            return Err("Cannot merge PDF structure: structural index without StructTreeRoot");
        }
        if reference.reference().is_none() {
            return Err("Cannot merge PDF structure: direct tagged annotation");
        }
        let key = integer(&self.read(key)?)?;
        self.tokens.reserve(256).ok_or(INVALID)?;
        if field == b"StructParents" {
            self.page_owners
                .insert(page.reference().ok_or(INVALID)?, key);
        }
        if self
            .owners
            .insert(
                key,
                Owner {
                    reference,
                    value,
                    field,
                    page,
                    used: BTreeSet::new(),
                    content: Vec::new(),
                },
            )
            .is_some()
        {
            return Err("Cannot merge PDF structure: duplicate structural index within an input");
        }
        Ok(())
    }
    fn tree(&mut self, node: &Owned, depth: usize) -> Result<()> {
        if depth > 128 {
            return Err("Cannot merge PDF structure: ParentTree depth limit exceeded");
        }
        if let Some(id) = node.reference()
            && !self.visited.insert(id)
        {
            return Err("Cannot merge PDF structure: cyclic ParentTree");
        }
        let tree = self.read(node)?;
        if let Some(nums) = tree.get(b"Nums") {
            let Value::Array(nums) = self.read(nums)? else {
                return Err(INVALID);
            };
            if nums.len() % 2 != 0 {
                return Err("Cannot merge PDF structure: odd ParentTree Nums length");
            }
            for pair in nums.as_chunks::<2>().0 {
                let key = integer(&self.read(&pair[0])?)?;
                if !self.owners.contains_key(&key)
                    || self.parents.insert(key, pair[1].clone()).is_some()
                {
                    return Err(
                        "Cannot merge PDF structure: ParentTree key has no unique copied page or annotation",
                    );
                }
            }
        }
        if let Some(kids) = tree.get(b"Kids") {
            let Value::Array(kids) = self.read(kids)? else {
                return Err(INVALID);
            };
            for kid in kids {
                self.tree(&kid, depth + 1)?;
            }
        }
        Ok(())
    }
    fn walk(
        &mut self,
        node: &Owned,
        parent: &Owned,
        inherited: Option<&Owned>,
        root: &Owned,
        target: &Owned,
        depth: usize,
    ) -> Result<()> {
        if depth > 128 {
            return Err("Cannot merge PDF structure: structure depth limit exceeded");
        }
        if let Some(id) = node.reference()
            && !self.visited.insert(id)
        {
            return Err("Cannot merge PDF structure: cyclic or shared structure child");
        }
        let mut value = self.read(node)?;
        if let Value::Array(kids) = value {
            for kid in kids {
                self.walk(&kid, parent, inherited, root, target, depth + 1)?;
            }
            return Ok(());
        }
        let page = value.get(b"Pg").or(inherited).cloned();
        if let Some(pg) = &page
            && !pg.reference().is_some_and(|id| self.pages.contains(&id))
        {
            return Err("Cannot merge PDF structure: tag page is not in the copied page tree");
        }
        if value.number().is_some() || value.get(b"MCID").is_some() {
            if value.get(b"Stm").is_some() || value.get(b"StmOwn").is_some() {
                return Err("Cannot merge PDF structure: marked content in a separate stream");
            }
            let pg = page
                .as_ref()
                .and_then(Value::reference)
                .ok_or("Cannot merge PDF structure: marked content has no copied page")?;
            let key = *self.page_owners.get(&pg).ok_or(INVALID)?;
            let mcid = integer(&self.read(value.get(b"MCID").unwrap_or(&value))?)?;
            let owner = self.owners.get_mut(&key).ok_or(INVALID)?;
            if owner.content.get(mcid).and_then(Value::reference) != parent.reference()
                || !owner.used.insert(mcid)
            {
                return Err("Cannot merge PDF structure: marked content disagrees with ParentTree");
            }
            return Ok(());
        }
        if value.get(b"Type").and_then(Value::word) == Some(b"/OBJR") {
            let object = value.get(b"Obj").ok_or(INVALID)?;
            let annot = self.read(object)?;
            let key = integer(&self.read(annot.get(b"StructParent").ok_or(INVALID)?)?)?;
            let owner = self.owners.get_mut(&key).ok_or(INVALID)?;
            if owner.field != b"StructParent"
                || owner.reference.reference() != object.reference()
                || Some(&owner.page).and_then(Value::reference)
                    != page.as_ref().and_then(Value::reference)
                || self.parents.get(&key).and_then(Value::reference) != parent.reference()
                || !owner.used.is_empty()
            {
                return Err(
                    "Cannot merge PDF structure: OBJR is not the copied page annotation or disagrees with ParentTree",
                );
            }
            owner.used.insert(0);
            return Ok(());
        }
        if node.reference().is_none()
            || value.get(b"P").and_then(Value::reference) != parent.reference()
            || value.get(b"S").and_then(Value::word).is_none()
        {
            return Err("Cannot merge PDF structure: inconsistent structure ancestry");
        }
        for (field, error) in [
            (
                b"ID".as_slice(),
                "Cannot merge PDF structure: unsupported structure element /ID",
            ),
            (
                b"Ref",
                "Cannot merge PDF structure: unsupported structure element /Ref",
            ),
            (
                b"NS",
                "Cannot merge PDF structure: unsupported structure element /NS",
            ),
        ] {
            if value.get(field).is_some() {
                return Err(error);
            }
        }
        if let Some(kids) = value.get(b"K") {
            self.walk(kids, node, page.as_ref(), root, target, depth + 1)?;
        }
        if parent.reference() == root.reference() {
            put(&mut value, b"P", target.clone())?;
            self.save(value, Some(node))?;
        }
        Ok(())
    }
    fn merge(
        &mut self,
        root: Option<Owned>,
        mark: Option<Owned>,
        page_offset: usize,
    ) -> Result<()> {
        for index in page_offset..self.output.pages.len() {
            let reference = Value::Ref((self.output.pages[index], 0));
            self.pages.insert(reference.reference().unwrap());
            let page = self.read(&reference)?;
            self.owner(
                reference.clone(),
                page.clone(),
                b"StructParents",
                reference.clone(),
                root.is_some(),
            )?;
            if let Some(annots) = page.get(b"Annots") {
                let Value::Array(annots) = self.read(annots)? else {
                    return Err(INVALID);
                };
                for annot in annots {
                    let value = self.read(&annot)?;
                    self.owner(
                        annot,
                        value,
                        b"StructParent",
                        reference.clone(),
                        root.is_some(),
                    )?;
                }
            }
        }
        let Some(root_ref) = root else { return Ok(()) };
        if root_ref.reference().is_none() {
            return Err("Cannot merge PDF structure: direct StructTreeRoot");
        }
        let root = self.read(&root_ref)?;
        let Value::Dict(entries) = &root else {
            return Err(INVALID);
        };
        for (key, _) in entries {
            match key.as_ref() {
                b"Type" | b"K" | b"ParentTree" | b"ParentTreeNextKey" | b"RoleMap"
                | b"ClassMap" => (),
                b"IDTree" => {
                    return Err("Cannot merge PDF structure: unsupported StructTreeRoot /IDTree");
                }
                b"Namespaces" => {
                    return Err(
                        "Cannot merge PDF structure: unsupported StructTreeRoot /Namespaces",
                    );
                }
                _ => return Err("Cannot merge PDF structure: unsupported StructTreeRoot entry"),
            }
        }
        let target_ref = if let Some(reference) = self.output.structure {
            Value::Ref((reference, 0))
        } else {
            let mut value = empty();
            put(
                &mut value,
                b"Type",
                Value::Word(b"/StructTreeRoot".as_slice().into()),
            )?;
            put(&mut value, b"K", Value::Array(vec![]))?;
            put(
                &mut value,
                b"ParentTree",
                Value::Dict(vec![(b"Kids".as_slice().into(), Value::Array(vec![]))]),
            )?;
            put(&mut value, b"ParentTreeNextKey", number(0))?;
            let reference = self.save(value, None)?;
            self.output.structure = Some(reference.reference().unwrap().0);
            reference
        };
        let mut target = self.read(&target_ref)?;
        for field in [b"RoleMap".as_slice(), b"ClassMap".as_slice()] {
            if let Some(incoming) = root.get(field) {
                let Value::Dict(incoming) = self.read(incoming)? else {
                    return Err(INVALID);
                };
                let mut combined = if let Some(value) = target.get(field) {
                    self.read(value)?
                } else {
                    empty()
                };
                for (key, value) in incoming {
                    if let Some(previous) = combined.get(&key) {
                        let a = self.read(previous)?;
                        let b = self.read(&value)?;
                        if a.word().is_none() || a.word() != b.word() {
                            return Err(
                                "Cannot merge PDF structure: conflicting RoleMap or ClassMap definition",
                            );
                        }
                    } else {
                        let Value::Dict(entries) = &mut combined else {
                            return Err(INVALID);
                        };
                        entries.push((key, value));
                    }
                }
                put(&mut target, field, combined)?;
            }
        }
        if let Some(tree) = root.get(b"ParentTree") {
            self.tree(tree, 0)?;
        }
        if self.parents.len() != self.owners.len() {
            return Err("Cannot merge PDF structure: missing ParentTree mapping");
        }
        for key in self.page_owners.values().copied().collect::<Vec<_>>() {
            let mapping = self.parents.get(&key).ok_or(INVALID)?.clone();
            let Value::Array(entries) = self.read(&mapping)? else {
                return Err("Cannot merge PDF structure: page ParentTree mapping is not an array");
            };
            self.owners.get_mut(&key).ok_or(INVALID)?.content = entries;
        }
        self.visited.clear();
        if let Some(kids) = root.get(b"K") {
            self.walk(kids, &root_ref, None, &root_ref, &target_ref, 0)?;
        }
        let mut next = integer(target.get(b"ParentTreeNextKey").ok_or(INVALID)?)?;
        let first = next;
        let mut nums = Vec::new();
        for (key, mut owner) in std::mem::take(&mut self.owners) {
            let mapping = self.parents.get(&key).ok_or(INVALID)?.clone();
            if owner.field == b"StructParents" {
                if owner
                    .content
                    .iter()
                    .enumerate()
                    .any(|(i, entry)| entry.word() != Some(b"null") && !owner.used.contains(&i))
                {
                    return Err(
                        "Cannot merge PDF structure: ParentTree points to unreachable marked content",
                    );
                }
            } else if owner.used.is_empty() {
                return Err(
                    "Cannot merge PDF structure: ParentTree points to an unreachable annotation tag",
                );
            }
            put(&mut owner.value, owner.field, number(next))?;
            self.save(owner.value, Some(&owner.reference))?;
            nums.extend([number(next), mapping]);
            next = next.checked_add(1).ok_or(INVALID)?;
        }
        let mut tree = self.read(target.get(b"ParentTree").ok_or(INVALID)?)?;
        let Value::Array(mut branches) = self.read(tree.get(b"Kids").ok_or(INVALID)?)? else {
            return Err(INVALID);
        };
        if !nums.is_empty() {
            let mut leaf = empty();
            put(&mut leaf, b"Nums", Value::Array(nums))?;
            put(
                &mut leaf,
                b"Limits",
                Value::Array(vec![number(first), number(next - 1)]),
            )?;
            branches.push(self.save(leaf, None)?);
        }
        put(&mut tree, b"Kids", Value::Array(branches))?;
        put(&mut target, b"ParentTree", tree)?;
        put(&mut target, b"ParentTreeNextKey", number(next))?;
        let mut kids = array(self.read(target.get(b"K").ok_or(INVALID)?)?);
        if let Some(incoming) = root.get(b"K") {
            kids.extend(array(self.read(incoming)?));
        }
        put(&mut target, b"K", Value::Array(kids))?;
        self.save(target, Some(&target_ref))?;
        if let Some(mark) = mark {
            let mark = self.read(&mark)?;
            for (i, field) in [b"Suspects".as_slice(), b"UserProperties".as_slice()]
                .iter()
                .enumerate()
            {
                if let Some(value) = mark.get(field)
                    && self.read(value)?.word() == Some(b"true")
                {
                    self.output.structure_flags[i] = true;
                }
            }
        }
        Ok(())
    }
}
impl PageOutput {
    pub(super) fn merge_structure(
        &mut self,
        root: Option<Owned>,
        mark: Option<Owned>,
        page_offset: usize,
        tokens: &mut Tokens,
    ) -> Result<()> {
        Merge {
            output: self,
            tokens,
            owners: BTreeMap::new(),
            page_owners: BTreeMap::new(),
            parents: BTreeMap::new(),
            pages: BTreeSet::new(),
            visited: BTreeSet::new(),
        }
        .merge(root, mark, page_offset)
    }
}
