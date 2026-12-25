use super::{ObjectId, PageSource, Value};
use std::collections::BTreeMap;

type Pair<'a> = (Vec<u8>, Value<'a>);
enum Node<'a> { Names(Vec<Pair<'a>>), Kids(Vec<usize>) }

fn insert<'a>(nodes: &mut Vec<Node<'a>>, at: usize, pair: Pair<'a>) {
    match &mut nodes[at] {
        Node::Names(pairs) => pairs.push(pair),
        Node::Kids(kids) => {
            let child = *kids.last().unwrap();
            insert(nodes, child, pair);
            let count = match &nodes[child] { Node::Names(v) => v.len(), Node::Kids(v) => v.len() };
            if count > 32 {
                let sibling = split(&mut nodes[child]);
                let id = nodes.len();
                nodes.push(sibling);
                let Node::Kids(kids) = &mut nodes[at] else { unreachable!() };
                kids.push(id);
            }
        }
    }
    if at == 0 && match &nodes[0] { Node::Names(v) => v.len(), Node::Kids(v) => v.len() } > 32 {
        let right = split(&mut nodes[0]);
        let left = std::mem::replace(&mut nodes[0], Node::Kids(vec![]));
        let first = nodes.len();
        nodes.extend([left, right]);
        nodes[0] = Node::Kids(vec![first, first + 1]);
    }
}

fn split<'a>(node: &mut Node<'a>) -> Node<'a> {
    match node { Node::Names(v) => Node::Names(v.split_off(16)), Node::Kids(v) => Node::Kids(v.split_off(16)) }
}

fn boundary<'a>(nodes: &'a [Node<'_>], mut at: usize, last: bool) -> &'a [u8] {
    loop {
        match &nodes[at] {
            Node::Names(pairs) => return &if last { pairs.last() } else { pairs.first() }.unwrap().0,
            Node::Kids(kids) => at = *if last { kids.last() } else { kids.first() }.unwrap(),
        }
    }
}

impl<'a> PageSource<'a> {
    pub(in super::super) fn qpdf_named_files(
        &mut self,
        edits: &mut BTreeMap<ObjectId, Vec<u8>>,
        highest: &mut usize,
        input: &str,
        selected: Option<&str>,
        validate_tree: bool,
        warnings: &mut Vec<String>,
    ) -> Option<Vec<Pair<'a>>> {
        let Some(names_ref) = self.catalog.get(b"Names").cloned() else { return Some(vec![]) };
        let Some(mut names @ Value::Dict(_)) = self.objects.resolve(&names_ref) else { return Some(vec![]) };
        let Some(root_ref) = names.get(b"EmbeddedFiles").cloned() else { return Some(vec![]) };
        let Some((_, mut root @ Value::Dict(_), None)) = self.objects.lookup_object(&root_ref) else { return Some(vec![]) };
        let pairs = self.objects.tree_pairs(Some(&root_ref), b"Names")?;
        let mut sorted = BTreeMap::new();
        let mut previous = None;
        let mut repair = None;
        for (key, spec) in pairs {
            let Some(Value::String { bytes, .. }) = self.objects.resolve(&key) else {
                repair.get_or_insert("invalid key");
                continue;
            };
            if previous.as_ref().is_some_and(|prior| prior >= &bytes) { repair.get_or_insert("keys are not sorted"); }
            if !matches!(self.objects.lookup_object(&spec), Some((_, Value::Dict(_), None))) {
                repair.get_or_insert("invalid value");
                continue;
            }
            previous = Some(bytes.clone());
            sorted.insert(bytes, spec);
        }
        let pairs: Vec<_> = sorted.into_iter().collect();
        let context = root_ref.reference().map_or_else(|| "Name/Number tree node".to_string(), |id| format!("Name/Number tree node (object {})", id.0));
        if root.get(b"Names").is_none() && root.get(b"Kids").is_none() {
            let warning = format!("WARNING: {input} ({context}): name/number tree node has neither non-empty /Names nor /Kids\n").repeat(if validate_tree { 2 } else { 1 });
            self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(warning.len())?;
            warnings.push(warning);
        }
        if let Some(reason) = repair {
            let warning = format!("WARNING: {input} ({context}): attempting to repair after error: {input} ({context}): {reason} in validate\n");
            self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(warning.len())?;
            if validate_tree { warnings.push(warning); }
            let mut nodes = vec![Node::Names(vec![])];
            for pair in &pairs { insert(&mut nodes, 0, pair.clone()); }
            let base = *highest;
            *highest = base.checked_add(nodes.len() - 1)?;
            for (index, node) in nodes.iter().enumerate() {
                let Value::Dict(fields) = &mut root else { unreachable!() };
                let mut dict = if index == 0 { fields.clone() } else { vec![] };
                dict.retain(|(key, _)| !matches!(key.as_ref(), b"Names" | b"Kids"));
                match node {
                    Node::Names(pairs) => dict.push((b"Names".as_slice().into(), Value::Array(pairs.iter().flat_map(|(key, spec)| [Value::String { bytes: key.clone(), hex: false }, spec.clone()]).collect()))),
                    Node::Kids(kids) => dict.push((b"Kids".as_slice().into(), Value::Array(kids.iter().map(|id| Value::Ref((base + id, 0))).collect()))),
                }
                if index != 0 {
                    dict.push((b"Limits".as_slice().into(), Value::Array([false, true].into_iter().map(|last| Value::String { bytes: boundary(&nodes, index, last).to_vec(), hex: false }).collect())));
                }
                let value = Value::Dict(dict);
                if index == 0 { root = value; }
                else {
                    let mut bytes = vec![];
                    super::super::super::pdf_rewrite::encode(&value, &mut bytes).ok()?;
                    self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(bytes.len())?;
                    edits.insert((base + index, 0), bytes);
                }
            }
            let (id, value) = if let Some(id) = root_ref.reference() { (id, root) }
            else {
                let Value::Dict(fields) = &mut names else { unreachable!() };
                super::super::set(fields, b"EmbeddedFiles", root);
                if let Some(id) = names_ref.reference() { (id, names) }
                else {
                    let Value::Dict(fields) = &mut self.catalog else { return None };
                    super::super::set(fields, b"Names", names);
                    (self.trailer.get(b"Root")?.reference()?, self.catalog.clone())
                }
            };
            let mut bytes = vec![];
            super::super::super::pdf_rewrite::encode(&value, &mut bytes).ok()?;
            self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(bytes.len())?;
            edits.insert(id, bytes);
        }
        for (key, spec) in &pairs {
            if selected.is_some_and(|selected| selected != super::pdf_string::decode(key)) { continue; }
            let Some(value) = self.objects.resolve(spec) else { continue };
            if value.get(b"Type").and_then(Value::word) == Some(b"/Filespec") { continue; }
            let context = match spec.reference().and_then(|id| self.objects.xref.get(&id).map(|row| (id, row.0))) {
                Some((id, super::super::super::Location::File(at))) => {
                    let mut c = super::super::super::Cursor(&self.objects.bytes[at..]);
                    c.object_header()?; c.skip();
                    format!(", object {} {} at offset {}", id.0, id.1, self.objects.bytes.len() - c.0.len() + if matches!(value, Value::Dict(_)) { 2 } else { 0 })
                }
                Some((id, super::super::super::Location::Member { container, ordinal })) => {
                    let offset = self.objects.streams.get(&container)?.members.get(ordinal)?.1 + if matches!(value, Value::Dict(_)) { 2 } else { 0 };
                    format!(" object stream {container}, object {} {} at offset {offset}", id.0, id.1)
                }
                _ => String::new(),
            };
            let warning = format!("WARNING: {input}{context}: Embedded file object's type is not /Filespec\n");
            self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(warning.len())?;
            warnings.push(warning);
        }
        Some(pairs)
    }
}
