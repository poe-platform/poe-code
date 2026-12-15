// Bake the page rotation into the paint operations. A single-owner Contents
// object can be replaced in place; a shared one must survive for the other page.
use super::super::pdf_rewrite::{encode, set, write_stream};
use super::{
    ID, Matrix, ObjectId, Objects, PageTree, Rotation, Value, concat, geometry, media_box,
};
use std::collections::BTreeMap;
const BAD: &str = "invalid rotated PDF page";
const LARGE: &str = "PDF output byte limit exceeded";
fn rect(vals: [f64; 4]) -> Value<'static> {
    Value::Array(
        vals.map(|n| Value::Word(n.to_string().into_bytes().into()))
            .into(),
    )
}
impl<'a> Objects<'a> {
    fn rotated_coordinates(
        &mut self,
        value: &Value<'a>,
        matrix: Matrix,
        group: usize,
    ) -> Result<Value<'a>, String> {
        let Some((_, Value::Array(mut values))) = self.lookup_value(value) else {
            return Ok(value.clone());
        };
        if values.len() % group != 0 {
            return Ok(value.clone());
        }
        if let Some(memory) = &self.tokens.memory {
            memory.reserve(values.len().saturating_mul(256))?;
        }
        for pair in values.as_chunks_mut::<2>().0 {
            let Some(x) = self.lookup_value(&pair[0]).and_then(|(_, v)| v.number()) else {
                return Ok(value.clone());
            };
            let Some(y) = self.lookup_value(&pair[1]).and_then(|(_, v)| v.number()) else {
                return Ok(value.clone());
            };
            pair[0] = Value::Word(
                (matrix[0] * x + matrix[2] * y + matrix[4])
                    .to_string()
                    .into_bytes()
                    .into(),
            );
            pair[1] = Value::Word(
                (matrix[1] * x + matrix[3] * y + matrix[5])
                    .to_string()
                    .into_bytes()
                    .into(),
            );
        }
        Ok(Value::Array(values))
    }
    fn rotated_appearance(
        &mut self,
        value: &Value<'a>,
        matrix: Matrix,
        depth: usize,
        changed: &mut BTreeMap<ObjectId, Vec<u8>>,
        next: &mut usize,
        remaining: &mut usize,
    ) -> Result<Value<'a>, String> {
        let Some((id, mut dict, cursor)) = self.lookup_object(value) else {
            return Ok(value.clone());
        };
        if let (Some(id), Some(cursor)) = (id, cursor) {
            // Copy encoded bytes and resources unchanged. Never rotate a shared
            // stream in place: its other widgets may belong to unrotated pages.
            let raw = self.raw_stream(id, &mut dict, cursor).ok_or(BAD)?;
            let mut old = ID;
            if let Some((_, Value::Array(values))) =
                dict.get(b"Matrix").and_then(|v| self.lookup_value(v))
                && values.len() >= 6
            {
                for (number, value) in old.iter_mut().zip(values) {
                    if let Some(value) = self.lookup_value(&value).and_then(|(_, v)| v.number()) {
                        *number = value;
                    }
                }
            }
            let Value::Dict(mut fields) = dict else {
                return Err(BAD.into());
            };
            set(
                &mut fields,
                b"Matrix",
                Value::Array(
                    concat(old, matrix)
                        .map(|n| Value::Word(n.to_string().into_bytes().into()))
                        .into(),
                ),
            );
            let mut body = Vec::new();
            write_stream(
                &mut body,
                Value::Dict(fields),
                &raw,
                None,
                *remaining,
                &self.tokens.memory,
            )?;
            let id = (*next, 0);
            *next = next.checked_add(1).ok_or(LARGE)?;
            *remaining = remaining.checked_sub(body.len()).ok_or(LARGE)?;
            changed.insert(id, body);
            return Ok(Value::Ref(id));
        }
        if depth < 2
            && let Value::Dict(mut fields) = dict
        {
            for (key, value) in &mut fields {
                if depth != 0 || matches!(key.as_ref(), b"N" | b"R" | b"D") {
                    *value = self.rotated_appearance(
                        value,
                        matrix,
                        depth + 1,
                        changed,
                        next,
                        remaining,
                    )?;
                }
            }
            return Ok(Value::Dict(fields));
        }
        Ok(value.clone())
    }
    pub(in super::super) fn flatten_rotations(
        &mut self,
        pages: &[ObjectId],
        tree: &mut PageTree<'a>,
        rotations: &[Option<Rotation>],
        changed: &mut BTreeMap<ObjectId, Vec<u8>>,
        next: &mut usize,
        remaining: &mut usize,
        state: &mut super::pdf_stamp::LayerState<'a>,
    ) -> Result<(), String> {
        let mut modified: BTreeMap<ObjectId, Value> = BTreeMap::new();
        for (i, &id) in pages.iter().enumerate() {
            let old = self.page_dict(id, tree).ok_or(BAD)?;
            let (_, _, old_rotation) = geometry(self, tree, &old);
            let rotation = if let Some(r) = rotations.get(i).copied().flatten() {
                let base = if r.relative && self.qpdf { self.qpdf_rotation(id)? } else { old_rotation };
                f64::from(r.apply(base))
            } else { old_rotation };
            let Value::Dict(mut fields) = old.clone() else {
                return Err(BAD.into());
            };
            if rotation == 0. {
                if rotations.get(i).is_some_and(Option::is_some) {
                    set(&mut fields, b"Rotate", Value::Word(b"0".as_slice().into()));
                    tree.insert(id, Some(Value::Dict(fields)));
                }
                continue;
            }
            let [x0, y0, x1, y1] = media_box(self, tree, &old);
            let x_sum = x0 + x1;
            let y_sum = y0 + y1;
            let matrix = match rotation {
                90. => [0., -1., 1., 0., 0., x_sum],
                180. => [-1., 0., 0., -1., x_sum, y_sum],
                _ => [0., 1., -1., 0., y_sum, 0.],
            };
            let map = |obj: &mut Self, v: &Value<'a>, no_rotate: bool| {
                let (_, Value::Array(a)) = obj.lookup_value(v)? else {
                    return None;
                };
                let mut vals = [0.; 4];
                for (j, n) in vals.iter_mut().enumerate() {
                    *n = obj
                        .lookup_value(a.get(j)?)
                        .and_then(|(_, v)| v.number())
                        .unwrap_or(0.);
                }
                let point = |x, y| match rotation {
                    90. => (y, x_sum - x),
                    180. => (x_sum - x, y_sum - y),
                    _ => (y_sum - y, x),
                };
                if no_rotate {
                    // NoRotate fixes the upper-left anchor and keeps the appearance upright.
                    let (x, y) = point(vals[0].min(vals[2]), vals[1].max(vals[3]));
                    return Some(rect([
                        x,
                        y - (vals[3] - vals[1]).abs(),
                        x + (vals[2] - vals[0]).abs(),
                        y,
                    ]));
                }
                let (x0, y0) = point(vals[0], vals[1]);
                let (x1, y1) = point(vals[2], vals[3]);
                Some(rect([x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)]))
            };
            if rotation != 180. {
                set(&mut fields, b"MediaBox", rect([y0, x0, y1, x1]));
            }
            for key in [b"CropBox".as_slice(), b"BleedBox", b"TrimBox", b"ArtBox"] {
                if let Some(v) = old.get(key).and_then(|v| map(self, v, false)) {
                    set(&mut fields, key, v);
                }
            }
            if let Some((owner, Value::Array(a))) =
                old.get(b"Annots").and_then(|v| self.lookup_value(v))
            {
                let mut a = match owner.and_then(|id| modified.remove(&id)) {
                    Some(Value::Array(a)) => a,
                    _ => a,
                };
                for item in &mut a {
                    let Some((r, Value::Dict(d))) = self.lookup_value(item) else {
                        continue;
                    };
                    let mut d = match r.and_then(|id| {
                        modified
                            .remove(&id)
                            .or_else(|| tree.get(&id).cloned().flatten())
                    }) {
                        Some(Value::Dict(d)) => d,
                        _ => d,
                    };
                    let no_rotate = d
                        .iter()
                        .find(|(key, _)| key.as_ref() == b"F")
                        .and_then(|(_, value)| self.lookup_value(value))
                        .and_then(|(_, value)| value.number())
                        .is_some_and(|flags| flags as u32 & 16 != 0);
                    if let Some(v) = d
                        .iter()
                        .find(|(k, _)| k.as_ref() == b"Rect")
                        .and_then(|(_, v)| map(self, v, no_rotate))
                    {
                        if r == Some(id) {
                            set(&mut fields, b"Rect", v);
                            continue;
                        }
                        let mut geometry_matrix = matrix;
                        if no_rotate {
                            if let Some((_, Value::Array(rect))) = d
                                .iter()
                                .find(|(key, _)| key.as_ref() == b"Rect")
                                .and_then(|(_, v)| self.lookup_value(v))
                            {
                                let mut values = [0.; 4];
                                for (number, value) in values.iter_mut().zip(rect) {
                                    *number = self
                                        .lookup_value(&value)
                                        .and_then(|(_, v)| v.number())
                                        .unwrap_or(0.);
                                }
                                let x = values[0].min(values[2]);
                                let y = values[1].max(values[3]);
                                geometry_matrix = [
                                    1.,
                                    0.,
                                    0.,
                                    1.,
                                    matrix[0] * x + matrix[2] * y + matrix[4] - x,
                                    matrix[1] * x + matrix[3] * y + matrix[5] - y,
                                ];
                            }
                        }
                        for (key, value) in &mut d {
                            match key.as_ref() {
                                b"QuadPoints" | b"L" | b"Vertices" => {
                                    let group = match key.as_ref() {
                                        b"QuadPoints" => 8,
                                        b"L" => 4,
                                        _ => 2,
                                    };
                                    *value =
                                        self.rotated_coordinates(value, geometry_matrix, group)?;
                                }
                                b"InkList" => {
                                    if let Some((_, Value::Array(mut strokes))) =
                                        self.lookup_value(value)
                                    {
                                        if let Some(memory) = &self.tokens.memory {
                                            memory.reserve(
                                                strokes
                                                    .len()
                                                    .saturating_mul(std::mem::size_of::<Value>()),
                                            )?;
                                        }
                                        for stroke in &mut strokes {
                                            *stroke = self.rotated_coordinates(
                                                stroke,
                                                geometry_matrix,
                                                2,
                                            )?;
                                        }
                                        *value = Value::Array(strokes);
                                    }
                                }
                                _ => {}
                            }
                        }
                        set(&mut d, b"Rect", v);
                        if !no_rotate
                            && let Some((_, appearance)) =
                                d.iter_mut().find(|(key, _)| key.as_ref() == b"AP")
                        {
                            *appearance = self.rotated_appearance(
                                appearance, matrix, 0, changed, next, remaining,
                            )?;
                        }
                    }
                    if let Some(id) = r {
                        if let Some(page) = tree.get_mut(&id) {
                            *page = Some(Value::Dict(d));
                        } else {
                            modified.insert(id, Value::Dict(d));
                        }
                    } else {
                        *item = Value::Dict(d);
                    }
                }
                if let Some(id) = owner {
                    modified.insert(id, Value::Array(a));
                } else {
                    set(&mut fields, b"Annots", Value::Array(a));
                }
            }
            let mut bytes = match rotation {
                90. => format!("q\n0 -1 1 0 0 {x_sum} cm\n"),
                180. => format!("q\n-1 0 0 -1 {x_sum} {y_sum} cm\n"),
                _ => format!("q\n0 1 -1 0 {y_sum} 0 cm\n"),
            }
            .into_bytes();
            let resources = old.get(b"Resources").and_then(|v| self.lookup_value(v));
            let has_patterns = resources
                .as_ref()
                .and_then(|(_, resources)| resources.get(b"Pattern"))
                .and_then(|v| self.lookup_value(v))
                .is_some_and(
                    |(_, value)| matches!(value, Value::Dict(entries) if !entries.is_empty()),
                );
            let content = old.get(b"Contents");
            if has_patterns {
                // Move the default user space as a whole. Rewriting individual
                // patterns breaks identities shared with nested/inheriting Forms.
                let mut paint = Vec::new();
                state
                    .content(self, content, changed, &mut paint)
                    .ok_or(BAD)?;
                let (_, Value::Dict(mut resources)) = resources.ok_or(BAD)? else {
                    return Err(BAD.into());
                };
                let mut forms = resources
                    .iter()
                    .find(|(key, _)| key.as_ref() == b"XObject")
                    .and_then(|(_, value)| self.lookup_value(value))
                    .and_then(|(_, value)| {
                        if let Value::Dict(fields) = value {
                            Some(fields)
                        } else {
                            None
                        }
                    })
                    .unwrap_or_default();
                if let Some(memory) = &self.tokens.memory {
                    memory.reserve(256 + (resources.len() + forms.len()) * 256)?;
                }
                let mut name = "QRot".to_owned();
                let mut suffix = 0usize;
                while forms.iter().any(|(key, _)| key.as_ref() == name.as_bytes()) {
                    suffix = suffix.checked_add(1).ok_or(LARGE)?;
                    name = format!("QRot{suffix}");
                }
                let form = Value::Dict(vec![
                    (
                        b"Type".as_slice().into(),
                        Value::Word(b"/XObject".as_slice().into()),
                    ),
                    (
                        b"Subtype".as_slice().into(),
                        Value::Word(b"/Form".as_slice().into()),
                    ),
                    (b"BBox".as_slice().into(), rect([x0, y0, x1, y1])),
                    (
                        b"Resources".as_slice().into(),
                        old.get(b"Resources").ok_or(BAD)?.clone(),
                    ),
                ]);
                let mut body = Vec::new();
                write_stream(
                    &mut body,
                    form,
                    &paint,
                    None,
                    *remaining,
                    &self.tokens.memory,
                )?;
                let reference = (*next, 0);
                *next = next.checked_add(1).ok_or(LARGE)?;
                *remaining = remaining.checked_sub(body.len()).ok_or(LARGE)?;
                changed.insert(reference, body);
                forms.push((name.clone().into_bytes().into(), Value::Ref(reference)));
                set(&mut resources, b"XObject", Value::Dict(forms));
                set(&mut fields, b"Resources", Value::Dict(resources));
                bytes.extend_from_slice(format!("/{name} Do\n").as_bytes());
            } else {
                state
                    .content(self, content, changed, &mut bytes)
                    .ok_or(BAD)?;
            }
            bytes.extend_from_slice(b"\nQ\n");
            state.replace(self, &mut fields, &bytes, changed, next, remaining, true)?;
            set(&mut fields, b"Rotate", Value::Word(b"0".as_slice().into()));
            let page = Value::Dict(fields);
            tree.insert(id, Some(page));
        }
        for (id, v) in modified {
            let mut body = Vec::new();
            encode(&v, &mut body)?;
            *remaining = remaining.checked_sub(body.len()).ok_or(LARGE)?;
            changed.insert(id, body);
        }
        Ok(())
    }
}
