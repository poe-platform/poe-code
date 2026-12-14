use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{PageOutput, Tokens, Value};
use std::collections::{BTreeMap, BTreeSet};

type Owned = Value<'static>;

struct Repair<'a> {
    output: &'a mut PageOutput,
    tokens: Tokens,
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
            value = Cursor(self.output.bodies.get(id.checked_sub(1)?)?)
                .value(0, &mut self.tokens, true)?
                .into_owned();
        }
        None
    }

    fn save(&mut self, value: Owned, id: Option<usize>) -> Option<Owned> {
        let mut body = Vec::new();
        encode(&value, &mut body).ok()?;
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

    fn articles(&mut self, catalog: &mut Owned) -> Option<()> {
        let Some(threads) = catalog.get(b"Threads") else {
            return Some(());
        };
        let Value::Array(mut threads) = self.read(threads)? else {
            return None;
        };
        let mut copies: BTreeMap<usize, Vec<Owned>> = BTreeMap::new();
        for index in 0..self.output.pages.len() {
            let page_ref = Value::Ref((self.output.pages[index], 0));
            let Value::Dict(mut page) = self.read(&page_ref)? else {
                return None;
            };
            let Some((_, beads)) = page.iter().find(|(key, _)| key.as_ref() == b"B") else {
                continue;
            };
            let Value::Array(mut beads) = self.read(beads)? else {
                continue;
            };
            let mut changed = false;
            for (slot, reference) in beads.iter_mut().enumerate() {
                let bead = self.read(reference)?;
                let owner = bead.get(b"P")?;
                if owner.reference() == page_ref.reference() {
                    continue;
                }
                let original = self.read(owner)?;
                let Value::Array(owned) = self.read(original.get(b"B")?)? else {
                    return None;
                };
                let canonical = owned.get(slot)?.reference()?.0;
                let Value::Dict(mut bead) = bead else {
                    return None;
                };
                set(&mut bead, b"P", page_ref.clone());
                let copy = self.save(Value::Dict(bead), None)?;
                self.tokens.reserve(128)?;
                copies.entry(canonical).or_default().push(copy.clone());
                *reference = copy;
                changed = true;
            }
            if changed {
                set(&mut page, b"B", Value::Array(beads));
                self.save(Value::Dict(page), Some(page_ref.reference()?.0))?;
            }
        }
        if copies.is_empty() {
            return Some(());
        }
        let mut extra = Vec::new();
        let mut reached = BTreeSet::new();
        for thread_ref in &threads {
            let thread = self.read(thread_ref)?;
            let first = thread.get(b"F")?.reference()?;
            let mut current = first;
            let mut occurrences: Vec<Vec<Owned>> = Vec::new();
            loop {
                self.tokens.reserve(128)?;
                if !reached.insert(current) {
                    return None;
                }
                let bead = self.read(&Value::Ref(current))?;
                for (index, copy) in copies
                    .remove(&current.0)
                    .unwrap_or_default()
                    .into_iter()
                    .enumerate()
                {
                    self.tokens.reserve(128)?;
                    if index == occurrences.len() {
                        occurrences.push(Vec::new());
                    }
                    occurrences[index].push(copy);
                }
                current = bead.get(b"N")?.reference()?;
                if current == first {
                    break;
                }
            }
            for beads in occurrences {
                let Value::Dict(mut cloned) = thread.clone() else {
                    return None;
                };
                set(&mut cloned, b"F", beads.first()?.clone());
                let thread_copy = self.save(Value::Dict(cloned), None)?;
                extra.push(thread_copy.clone());
                for (index, reference) in beads.iter().enumerate() {
                    let Value::Dict(mut bead) = self.read(reference)? else {
                        return None;
                    };
                    set(&mut bead, b"T", thread_copy.clone());
                    set(&mut bead, b"N", beads[(index + 1) % beads.len()].clone());
                    set(
                        &mut bead,
                        b"V",
                        beads[(index + beads.len() - 1) % beads.len()].clone(),
                    );
                    self.save(Value::Dict(bead), Some(reference.reference()?.0))?;
                }
            }
        }
        if !copies.is_empty() {
            return None;
        }
        threads.extend(extra);
        let Value::Dict(catalog) = catalog else {
            return None;
        };
        set(catalog, b"Threads", Value::Array(threads));
        Some(())
    }
}

impl PageOutput {
    pub(super) fn duplicate_articles(&mut self) -> Option<()> {
        let mut tokens = Tokens::new(self.limit);
        tokens.memory = self.memory.clone();
        tokens.reserve(self.bodies[0].len().checked_mul(2)?.checked_add(2)?)?;
        let mut body = self.bodies[0].clone();
        body.extend_from_slice(b">>");
        let mut catalog = Cursor(&body).value(0, &mut tokens, true)?.into_owned();
        if catalog.get(b"Threads").is_none() {
            return Some(());
        }
        let mut repair = Repair {
            output: self,
            tokens,
        };
        repair.articles(&mut catalog)?;
        repair.save(catalog, Some(1))?;
        // finish() appends the catalog's remaining assembled entries and closing delimiter.
        let catalog = &mut repair.output.bodies[0];
        catalog.truncate(catalog.len().checked_sub(2)?);
        Some(())
    }
}
