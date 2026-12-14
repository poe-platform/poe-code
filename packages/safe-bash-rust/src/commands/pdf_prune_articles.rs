use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{PageOutput, Tokens, Value};
use std::collections::BTreeSet;

type Owned = Value<'static>;
struct Articles<'a> {
    output: &'a mut PageOutput,
    tokens: Tokens,
}
impl Articles<'_> {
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
    fn save(&mut self, node: &Owned, value: &Owned) -> Option<()> {
        let (id, _) = node.reference()?;
        let mut body = Vec::new();
        encode(value, &mut body).ok()?;
        self.tokens.reserve(body.len() + 256)?;
        let previous = self.output.bodies[id - 1].len();
        self.output.remaining = if body.len() > previous {
            self.output.remaining.checked_sub(body.len() - previous)?
        } else {
            self.output.remaining.saturating_add(previous - body.len())
        };
        self.output.bodies[id - 1] = body;
        Some(())
    }
}
impl PageOutput {
    pub(super) fn prune_articles(&mut self) -> Option<()> {
        let mut tokens = Tokens::new(self.limit);
        tokens.memory = self.memory.clone();
        let mut catalog = Cursor(&self.bodies[0])
            .value(0, &mut tokens, true)?
            .into_owned();
        let Some(threads_ref) = catalog.get(b"Threads").cloned() else {
            return Some(());
        };
        let mut articles = Articles {
            output: self,
            tokens,
        };
        let Value::Array(threads) = articles.read(&threads_ref)? else {
            return Some(());
        };
        let mut kept = Vec::new();
        for thread_ref in threads {
            let thread = articles.read(&thread_ref)?;
            let Value::Dict(mut thread) = thread else {
                kept.push(thread_ref);
                continue;
            };
            if thread_ref.reference().is_none() {
                kept.push(thread_ref);
                continue;
            }
            let mut current = thread
                .iter()
                .find(|(key, _)| key.as_ref() == b"F")
                .map(|(_, value)| value.clone());
            let mut visited = BTreeSet::new();
            let mut beads = Vec::new();
            while let Some(reference) = current {
                let Some(id) = reference.reference() else {
                    break;
                };
                if visited.contains(&id) {
                    break;
                }
                articles.tokens.reserve(128)?;
                visited.insert(id);
                let bead = articles.read(&reference)?;
                if !matches!(bead, Value::Dict(_)) {
                    break;
                }
                current = bead.get(b"N").cloned();
                let page = match bead.get(b"P").filter(|page| page.reference().is_some()) {
                    Some(page) => articles.read(page)?,
                    None => Value::Word(b"null".as_slice().into()),
                };
                if matches!(page, Value::Dict(_)) {
                    beads.push(reference);
                } else {
                    articles.save(&reference, &Value::Word(b"null".as_slice().into()))?;
                }
            }
            if beads.is_empty() {
                articles.save(&thread_ref, &Value::Word(b"null".as_slice().into()))?;
                continue;
            }
            // Keep source article order, independently of the output page order.
            for (at, reference) in beads.iter().enumerate() {
                let Value::Dict(mut bead) = articles.read(reference)? else {
                    return None;
                };
                set(&mut bead, b"N", beads[(at + 1) % beads.len()].clone());
                set(
                    &mut bead,
                    b"V",
                    beads[(at + beads.len() - 1) % beads.len()].clone(),
                );
                if at == 0 || bead.iter().any(|(key, _)| key.as_ref() == b"T") {
                    set(&mut bead, b"T", thread_ref.clone());
                }
                articles.save(reference, &Value::Dict(bead))?;
            }
            set(&mut thread, b"F", beads[0].clone());
            articles.save(&thread_ref, &Value::Dict(thread))?;
            kept.push(thread_ref);
        }
        let empty = kept.is_empty();
        let threads = Value::Array(kept);
        let threads = if threads_ref.reference().is_some() {
            articles.save(&threads_ref, &threads)?;
            threads_ref
        } else {
            threads
        };
        let Value::Dict(entries) = &mut catalog else {
            return None;
        };
        if empty {
            entries.retain(|(key, _)| key.as_ref() != b"Threads");
        } else {
            set(entries, b"Threads", threads);
        }
        articles.save(&Value::Ref((1, 0)), &catalog)
    }
}
