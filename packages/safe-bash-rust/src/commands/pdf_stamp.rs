use crate::commands::archive::pdf_reader::Tokens;
// PDFtk keeps the original drawing streams separate so that graphics state,
// fonts, links and images remain usable after applying an overlay or underlay.
use super::super::{
    Dict,
    pdf_rewrite::{encode, set, write_stream},
    pdf_string,
    pdf_update::encode_name,
};
use super::{
    ID, Matrix, ObjectId, Objects, PageSource, PageTree, Value, attribute, concat, geometry,
    media_box,
};
use std::collections::{BTreeMap, BTreeSet};

const BAD: &str = "invalid PDF stamp";
const LARGE: &str = "PDF output byte limit exceeded";

struct Stamp<'a> {
    memory: super::super::Memory,
    bodies: &'a mut BTreeMap<ObjectId, Vec<u8>>,
    copies: BTreeMap<usize, ObjectId>,
    next: usize,
    left: usize,
    mode: Option<bool>,
    qpdf: bool,
}
impl Stamp<'_> {
    fn allocate(&mut self) -> Result<ObjectId, String> {
        let id = self.next;
        self.next = id.checked_add(1).ok_or(LARGE)?;
        Ok((id, 0))
    }
    fn store(&mut self, id: ObjectId, body: Vec<u8>) -> Result<(), String> {
        if let Some(old) = self.bodies.get(&id) {
            self.left += old.len();
        }
        self.left = self.left.checked_sub(body.len()).ok_or(LARGE)?;
        self.bodies.insert(id, body);
        Ok(())
    }
    fn stream(&mut self, data: &[u8]) -> Result<Value<'static>, String> {
        let id = self.allocate()?;
        let mut dict = Value::Dict(vec![]);
        dict.set_stream_length(data.len()).ok_or(BAD)?;
        let mut body = Vec::new();
        write_stream(&mut body, dict, data, self.mode, self.left, &self.memory)?;
        self.store(id, body)?;
        Ok(Value::Ref(id))
    }
    fn copy<'a>(
        &mut self,
        obj: &mut Objects<'a>,
        value: Value<'a>,
        depth: usize,
    ) -> Result<Value<'static>, String> {
        if depth > 128 {
            return Err(BAD.into());
        }
        Ok(match value {
            Value::Ref((n, _)) => {
                if let Some(id) = self.copies.get(&n) {
                    return Ok(Value::Ref(*id));
                }
                let id = self.allocate()?;
                self.copies.insert(n, id);
                let mut body = Vec::new();
                if let Some(source) = obj
                    .xref
                    .range((n, 0)..=(n, usize::MAX))
                    .next()
                    .map(|(&id, _)| id)
                    && let Some((mut v, mut c)) = obj.object(source)
                {
                    c.skip();
                    let mut mode = self.mode;
                    let data = if c.0.starts_with(b"stream") {
                        let raw = obj.raw_stream(source, &mut v, c).ok_or(BAD)?;
                        if self.qpdf && !obj.decodable_filters(&v, "generalized").ok_or(BAD)? {
                            mode = None;
                        }
                        Some(if mode.is_some() {
                            obj.decode(&v, raw).ok_or(BAD)?
                        } else {
                            raw
                        })
                    } else {
                        None
                    };
                    let cloned = self.copy(obj, v, depth + 1)?;
                    if let Some(data) = data {
                        write_stream(&mut body, cloned, &data, mode, self.left, &self.memory)?;
                    } else {
                        encode(&cloned, &mut body)?;
                    }
                } else if self.qpdf {
                    self.copies.remove(&n);
                    self.next -= 1;
                    return Ok(Value::Word(b"null".as_slice().into()));
                } else {
                    body.extend_from_slice(b"<<\n>>");
                }
                self.store(id, body)?;
                Value::Ref(id)
            }
            Value::Array(a) => Value::Array(
                a.into_iter()
                    .map(|v| self.copy(obj, v, depth + 1))
                    .collect::<Result<_, _>>()?,
            ),
            Value::Dict(d) => {
                let mut fields = Vec::new();
                for (k, v) in d {
                    let key = pdf_string::name(&k);
                    if key != "Parent" {
                        fields.push((encode_name(&key).into(), self.copy(obj, v, depth + 1)?));
                    }
                }
                Value::Dict(fields)
            }
            v => v.into_owned(),
        })
    }
}

fn pdftk_placement(
    dst_media: [f64; 4],
    mut dst: [f64; 4],
    mut src: [f64; 4],
    dr: f64,
    sr: f64,
) -> String {
    // PDFtk's Rectangle.rotate swaps crop axes, preserving their origins.
    if dr == 90. || dr == 270. {
        dst = [dst[1], dst[0], dst[3], dst[2]];
    }
    if sr == 90. || sr == 270. {
        src = [src[1], src[0], src[3], src[2]];
    }
    let (sw, sh) = (src[2] - src[0], src[3] - src[1]);
    if sw <= 0. || sh <= 0. {
        return "q\n".into();
    }
    let (dw, dh) = (dst[2] - dst[0], dst[3] - dst[1]);
    let s = (dw / sw).min(dh / sh);
    let x = dst[0] - src[0] * s + (dw - sw * s) / 2.;
    let y = dst[1] - src[1] * s + (dh - sh * s) / 2.;
    let source = match sr {
        90. => [0., -s, s, 0., x, y + sh * s],
        180. => [-s, 0., 0., -s, x + sw * s, y + sh * s],
        270. => [0., s, -s, 0., x + sw * s, y],
        _ => [s, 0., 0., s, x, y],
    };
    let target = match dr {
        90. => [0., 1., -1., 0., dst_media[2], 0.],
        180. => [-1., 0., 0., -1., dst_media[2], dst_media[3]],
        270. => [0., -1., 1., 0., 0., dst_media[3]],
        _ => ID,
    };
    let matrix = concat(source, target);
    if matrix == ID {
        return "q\n".into();
    }
    let parts = matrix
        .into_iter()
        .enumerate()
        .map(|(i, n)| {
            let n = if i < 4 {
                format!("{n:.6}")
            } else {
                format!("{n:.4}")
            }
            .parse::<f64>()
            .unwrap();
            if n == 0. { "0".into() } else { n.to_string() }
        })
        .collect::<Vec<_>>();
    format!("q\n{} cm\n", parts.join(" "))
}
// qpdf centers the effective print boxes and never enlarges a smaller stamp
// beyond its physical size in the destination's user units.
fn qpdf_placement(dst: [f64; 4], src: [f64; 4], rotation: f64, relative_unit: f64) -> String {
    let [dx0, dy0, dx1, dy1] = dst;
    let [sx0, sy0, sx1, sy1] = src;
    let (w, h) = ((sx1 - sx0).abs(), (sy1 - sy0).abs());
    if w == 0. || h == 0. {
        return "q\n".into();
    }
    let r = rotation.rem_euclid(360.);
    let side = r == 90. || r == 270.;
    let s = relative_unit
        .min((dx1 - dx0).abs() / if side { h } else { w })
        .min((dy1 - dy0).abs() / if side { w } else { h });
    let a = if r == 180. {
        -s
    } else if side {
        0.
    } else {
        s
    };
    let b = if r == 90. {
        s
    } else if r == 270. {
        -s
    } else {
        0.
    };
    let (c, d) = (-b, a);
    let (sx, sy) = ((sx0 + sx1) / 2., (sy0 + sy1) / 2.);
    let tx = (dx0 + dx1) / 2. - a * sx - c * sy;
    let ty = (dy0 + dy1) / 2. - b * sx - d * sy;
    let parts = [a, b, c, d, tx, ty].map(|n| {
        let n = format!("{n:.6}").parse::<f64>().unwrap();
        if n == 0. { "0".into() } else { n.to_string() }
    });
    format!("q\n{} cm\n", parts.join(" "))
}

fn numbers<'a, const N: usize>(obj: &mut Objects<'a>, value: &Value<'a>) -> Option<[f64; N]> {
    let (_, Value::Array(items)) = obj.lookup_value(value)? else {
        return None;
    };
    if items.len() != N {
        return None;
    }
    let mut result = [0.; N];
    for (n, item) in result.iter_mut().zip(items) {
        *n = obj.lookup_value(&item)?.1.number()?;
        if !n.is_finite() {
            return None;
        }
    }
    Some(result)
}

fn numeric_array(values: impl IntoIterator<Item = f64>) -> Value<'static> {
    Value::Array(
        values
            .into_iter()
            .map(|n| {
                let n = format!("{n:.6}").parse::<f64>().unwrap();
                Value::Word(
                    if n == 0. {
                        b"0".to_vec()
                    } else {
                        n.to_string().into_bytes()
                    }
                    .into(),
                )
            })
            .collect(),
    )
}

fn transformed_rect([x0, y0, x1, y1]: [f64; 4], [a, b, c, d, e, f]: Matrix) -> [f64; 4] {
    let points = [(x0, y0), (x0, y1), (x1, y0), (x1, y1)]
        .map(|(x, y)| (a * x + c * y + e, b * x + d * y + f));
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for (x, y) in points {
        bounds[0] = bounds[0].min(x);
        bounds[1] = bounds[1].min(y);
        bounds[2] = bounds[2].max(x);
        bounds[3] = bounds[3].max(y);
    }
    bounds
}

fn trim_box<'a>(obj: &mut Objects<'a>, tree: &PageTree<'a>, page: &Value<'a>) -> [f64; 4] {
    [b"TrimBox".as_slice(), b"CropBox", b"MediaBox"]
        .into_iter()
        .find_map(|key| attribute(obj, tree, page, key, |o, v| numbers(o, &v)))
        .unwrap_or([0., 0., 612., 792.])
}

// qpdf copies annotations with the form placement matrix, before the source
// form's own rotation/UserUnit matrix. Its placement rectangle is the TrimBox.
fn annotation_page<'a>(
    obj: &mut Objects<'a>,
    tree: &PageTree<'a>,
    page: &Value<'a>,
    inverse: bool,
) -> ([f64; 4], Matrix) {
    let bounds = trim_box(obj, tree, page);
    let mut scale = attribute(obj, tree, page, b"UserUnit", |_, v| v.number()).unwrap_or(1.);
    let mut rotate = attribute(obj, tree, page, b"Rotate", |_, v| v.number()).unwrap_or(0.);
    if inverse {
        if scale == 0. {
            return (bounds, ID);
        }
        scale = 1. / scale;
        rotate = 360. - rotate;
    }
    let (w, h) = (bounds[2] - bounds[0], bounds[3] - bounds[1]);
    let matrix = match rotate {
        90. => [0., -scale, scale, 0., 0., w * scale],
        180. => [-scale, 0., 0., -scale, w * scale, h * scale],
        270. => [0., scale, -scale, 0., h * scale, 0.],
        _ => [scale, 0., 0., scale, 0., 0.],
    };
    (bounds, matrix)
}

fn annotation_placement((dst, to): ([f64; 4], Matrix), (src, from): ([f64; 4], Matrix)) -> Matrix {
    let bounds = transformed_rect(src, concat(from, to));
    let (w, h) = (bounds[2] - bounds[0], bounds[3] - bounds[1]);
    if w == 0. || h == 0. {
        return ID;
    }
    let scale = 1_f64.min((dst[2] - dst[0]) / w).min((dst[3] - dst[1]) / h);
    let x = (dst[0] + dst[2] - scale * (bounds[0] + bounds[2])) / 2.;
    let y = (dst[1] + dst[3] - scale * (bounds[1] + bounds[3])) / 2.;
    concat(to, [scale, 0., 0., scale, x, y])
}

impl Stamp<'_> {
    fn appearance<'a>(
        &mut self,
        obj: &mut Objects<'a>,
        value: &Value<'a>,
        matrix: Matrix,
        depth: usize,
    ) -> Result<Value<'static>, String> {
        let Some((id, mut dict, cursor)) = obj.lookup_object(value) else {
            return self.copy(obj, value.clone(), 0);
        };
        if let (Some(id), Some(cursor)) = (id, cursor) {
            let raw = obj.raw_stream(id, &mut dict, cursor).ok_or(BAD)?;
            let data = if self.mode.is_some() {
                obj.decode(&dict, raw).ok_or(BAD)?
            } else {
                raw
            };
            let old = dict
                .get(b"Matrix")
                .and_then(|v| numbers(obj, v))
                .unwrap_or(ID);
            let Value::Dict(mut fields) = self.copy(obj, dict, 0)? else {
                return Err(BAD.into());
            };
            set(&mut fields, b"Matrix", numeric_array(concat(matrix, old)));
            let mut body = Vec::new();
            write_stream(&mut body, Value::Dict(fields), &data, self.mode, self.left, &self.memory)?;
            let id = self.allocate()?;
            self.store(id, body)?;
            return Ok(Value::Ref(id));
        }
        if depth < 2
            && let Value::Dict(fields) = dict
        {
            let mut copied = Vec::new();
            for (key, value) in fields {
                copied.push((
                    key.into_owned().into(),
                    self.appearance(obj, &value, matrix, depth + 1)?,
                ));
            }
            return Ok(Value::Dict(copied));
        }
        self.copy(obj, value.clone(), 0)
    }

    fn annotations<'a>(
        &mut self,
        obj: &mut Objects<'a>,
        items: Vec<Value<'a>>,
        source: ObjectId,
        target: ObjectId,
        matrix: Matrix,
    ) -> Result<Vec<Value<'static>>, String> {
        // A repeated source page needs fresh annotations and appearance streams.
        // Reserve annotation IDs first so popup/reply links stay within this copy.
        let resource_copies = std::mem::take(&mut self.copies);
        self.copies.insert(source.0, target);
        let mut annotations = Vec::new();
        for item in items {
            if let Some((old, Value::Dict(fields))) = obj.lookup_value(&item) {
                let id = self.allocate()?;
                if let Some(old) = old {
                    self.copies.insert(old.0, id);
                }
                annotations.push((id, fields));
            }
        }
        let mut result = Vec::new();
        for (id, fields) in annotations {
            let mut copied = Vec::new();
            for (key, value) in fields {
                let name = pdf_string::name(&key);
                let value = match name.as_str() {
                    "Rect" => numeric_array(transformed_rect(
                        numbers(obj, &value).unwrap_or([0.; 4]),
                        matrix,
                    )),
                    "AP" => self.appearance(obj, &value, matrix, 0)?,
                    _ => self.copy(obj, value, 0)?,
                };
                copied.push((encode_name(&name).into(), value));
            }
            let mut body = Vec::new();
            encode(&Value::Dict(copied), &mut body)?;
            self.store(id, body)?;
            result.push(Value::Ref(id));
        }
        self.copies = resource_copies;
        Ok(result)
    }
}

fn names(data: &[u8], rename: &BTreeMap<String, String>, limit: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        if data[i] == b'/' {
            out.push(b'/');
            i += 1;
            let start = i;
            while i < data.len() && (data[i].is_ascii_alphanumeric() || b"_.+-".contains(&data[i]))
            {
                i += 1;
            }
            let raw = &data[start..i];
            let text = std::str::from_utf8(raw)
                .ok()
                .and_then(|s| rename.get(s))
                .map_or(raw, |s| s.as_bytes());
            if text.len() > limit.saturating_sub(out.len()) {
                return Err(LARGE.into());
            }
            out.extend_from_slice(text);
        } else {
            out.push(data[i]);
            i += 1;
        }
        if out.len() > limit {
            return Err(LARGE.into());
        }
    }
    Ok(out)
}

// Preserve the original content bytes except for resource-name tokens. Strings,
// comments, compound operands and inline image payloads are not resource names.
pub(super) fn qpdf_name(
    bytes: &[u8],
    old: &str,
    new: &str,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let replacement = encode_name(new);
    let mut out = Vec::new();
    let mut cursor = super::super::Cursor(bytes);
    let mut tokens = Tokens::new(bytes.len());
    while !cursor.0.is_empty() {
        let before = cursor.0;
        cursor.skip();
        let prefix = &before[..before.len() - cursor.0.len()];
        let start = cursor.0;
        let mut renamed = false;
        if !start.is_empty() {
            let value = cursor.value(0, &mut tokens, true).ok_or(BAD)?;
            if value.word() == Some(b"BI") {
                super::pdf_content_edit::inline(&mut cursor, &mut tokens, None)?;
            } else {
                renamed = value
                    .word()
                    .and_then(|word| word.strip_prefix(b"/"))
                    .is_some_and(|name| pdf_string::name(name) == old);
            }
        }
        let raw = &start[..start.len() - cursor.0.len()];
        let size = if renamed {
            replacement.len() + 1
        } else {
            raw.len()
        };
        if prefix.len().saturating_add(size) > limit.saturating_sub(out.len()) {
            return Err(LARGE.into());
        }
        out.extend_from_slice(prefix);
        if renamed {
            out.push(b'/');
            out.extend_from_slice(&replacement);
        } else {
            out.extend_from_slice(raw);
        }
    }
    Ok(out)
}

#[derive(Default)]
pub(in super::super) struct LayerState<'d> {
    names: usize,
    pub(super) owners: BTreeMap<ObjectId, Dict<'d>>,
    pub(in super::super) counts: BTreeMap<ObjectId, i64>,
    pub(super) decoded: BTreeSet<ObjectId>,
    written: BTreeSet<ObjectId>,
    targets: BTreeSet<ObjectId>,
}

// A resource copied by an overlay may exist only in the pending output graph.
pub(super) fn edited_stream<'a>(
    o: &mut Objects<'a>,
    body: &[u8],
) -> Result<Option<(Value<'a>, std::borrow::Cow<'a, [u8]>)>, String> {
    let mut c = super::super::Cursor(body);
    let dict = c.value(0, &mut o.tokens, true).ok_or(BAD)?.into_owned();
    c.skip();
    if c.0.is_empty() {
        return Ok(None);
    }
    let raw =
        c.0.strip_prefix(b"stream\n")
            .and_then(|b| b.strip_suffix(b"\nendstream"))
            .ok_or(BAD)?;
    o.remaining_bytes = o.remaining_bytes.checked_sub(raw.len()).ok_or(LARGE)?;
    let data = o.decode(&dict, raw.to_vec().into()).ok_or(BAD)?;
    Ok(Some((dict, data)))
}

impl LayerState<'_> {
    pub(super) fn content<'d>(
        &mut self,
        dst: &mut Objects<'d>,
        content: Option<&Value<'d>>,
        bodies: &BTreeMap<ObjectId, Vec<u8>>,
        out: &mut Vec<u8>,
    ) -> Option<()> {
        if let Some(body) = content
            .and_then(Value::reference)
            .filter(|id| self.written.contains(id))
            .and_then(|id| bodies.get(&id))
        {
            let (_, data) = edited_stream(dst, body).ok()??;
            out.extend_from_slice(&data);
            Some(())
        } else {
            dst.append_page_contents(content, out, |id| {
                self.decoded.insert(id);
            })
        }
    }

    pub(super) fn replace(
        &mut self,
        dst: &mut Objects<'_>,
        fields: &mut Dict<'_>,
        bytes: &[u8],
        bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
        next: &mut usize,
        left: &mut usize,
        compress: bool,
    ) -> Result<(), String> {
        let old_id = fields
            .iter()
            .find(|(k, _)| k.as_ref() == b"Contents")
            .and_then(|(_, v)| v.reference());
        let reuse = old_id.filter(|id| self.counts.get(id) == Some(&1));
        let stream = if let Some(id) = reuse {
            if !self.written.contains(&id)
                && let Some((v, _)) = dst.object(id)
            {
                super::count(&v, &mut self.counts, -1);
            }
            id
        } else {
            let id = (*next, 0);
            *next = next.checked_add(1).ok_or(LARGE)?;
            if let Some(old) = old_id {
                *self.counts.entry(old).or_default() -= 1;
            }
            *self.counts.entry(id).or_default() += 1;
            set(fields, b"Contents", Value::Ref(id));
            id
        };
        let mut body = vec![];
        write_stream(
            &mut body,
            Value::Dict(vec![]),
            bytes,
            Some(compress),
            *left + bodies.get(&stream).map_or(0, Vec::len),
        &dst.tokens.memory,)?;
        self.written.insert(stream);
        let available = *left + bodies.get(&stream).map_or(0, Vec::len);
        *left = available.checked_sub(body.len()).ok_or(LARGE)?;
        bodies.insert(stream, body);
        Ok(())
    }
    pub(in super::super) fn coalesce_contents<'a>(
        &mut self,
        dst: &mut Objects<'a>,
        pages: &[ObjectId],
        tree: &mut PageTree<'a>,
        bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
        next: &mut usize,
        left: &mut usize,
        compress: bool,
    ) -> Result<(), String> {
        for &id in pages {
            let page = dst.page_dict(id, tree).ok_or(BAD)?;
            let Some((_, Value::Array(streams))) = page.get(b"Contents").and_then(|v| dst.lookup_value(v)) else { continue; };
            let mut bytes = Vec::new();
            for stream in streams {
                let Some((Some(stream_id), mut dict, Some(cursor))) = dst.lookup_object(&stream) else { continue; };
                let raw = dst.raw_stream(stream_id, &mut dict, cursor).ok_or(BAD)?;
                let data = dst.decode(&dict, raw).ok_or(BAD)?;
                let additional = data.len().checked_add(1).ok_or(LARGE)?;
                dst.tokens.reserve(additional).ok_or(super::super::WORKING_MEMORY_LIMIT)?;
                bytes.try_reserve_exact(additional).map_err(|_| super::super::WORKING_MEMORY_LIMIT)?;
                bytes.extend_from_slice(&data);
                bytes.push(b'\n');
                self.decoded.insert(stream_id);
            }
            let Value::Dict(mut fields) = page else { return Err(BAD.into()); };
            self.replace(dst, &mut fields, &bytes, bodies, next, left, compress)?;
            tree.insert(id, Some(Value::Dict(fields)));
        }
        Ok(())
    }

    pub(in super::super) fn normalize(
        &self,
        dst: &mut Objects<'_>,
        bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
        remaining: &mut usize,
    ) -> Result<(), String> {
        // Normalization affects streams decoded by an edit, including the
        // original stream of a shared page. Leave all other payloads encoded.
        for id in self
            .decoded
            .iter()
            .filter(|id| !self.written.contains(*id))
            .chain(self.written.iter())
        {
            let (mut dict, data) = if let Some(body) = bodies.get(id) {
                edited_stream(dst, body)?.ok_or(BAD)?
            } else {
                let (mut dict, cursor) = dst.object(*id).ok_or(BAD)?;
                let raw = dst.raw_stream(*id, &mut dict, cursor).ok_or(BAD)?;
                let data = dst.decode(&dict, raw).ok_or(BAD)?;
                (dict, data)
            };
            if let Value::Dict(d) = &mut dict {
                d.retain(|(k, _)| !matches!(k.as_ref(), b"Filter" | b"Length" | b"DecodeParms"));
            }
            let mut body = vec![];
            let available = *remaining + bodies.get(id).map_or(0, Vec::len);
            write_stream(&mut body, dict, &data, None, available, &dst.tokens.memory)?;
            *remaining = available.checked_sub(body.len()).ok_or(LARGE)?;
            bodies.insert(*id, body);
        }
        Ok(())
    }

    pub(in super::super) fn finish(
        self,
        bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
        mut remaining: usize,
    ) -> Result<(), String> {
        for (id, dict) in self.owners {
            let mut body = Vec::new();
            encode(&Value::Dict(dict), &mut body)?;
            remaining = remaining.checked_sub(body.len()).ok_or(LARGE)?;
            bodies.insert(id, body);
        }
        Ok(())
    }
}

impl PageSource<'_> {
    pub(in super::super) fn stamp<'d>(
        &mut self,
        dst: &mut Objects<'d>,
        pages: &[ObjectId],
        tree: &mut PageTree<'d>,
        pairs: impl Iterator<Item = (usize, usize)>,
        state: &mut LayerState<'d>,
        qpdf: bool,
        overlay: bool,
        next: usize,
        bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
        mode: Option<bool>,
        limit: usize,
    ) -> Result<(usize, usize), String> {
        if self.pages.is_empty() {
            return Ok((next, limit));
        }
        let mut edit = Stamp {
            memory: dst.tokens.memory.clone(),
            bodies,
            copies: BTreeMap::new(),
            next,
            left: limit,
            qpdf,
            mode,
        };
        for (i, source_index) in pairs {
            let id = pages[i];
            let sid = self.pages[source_index];
            let src = &mut self.objects;
            let other = src.page_dict(sid, &self.tree).ok_or(BAD)?;
            let mut page = dst.page_dict(id, tree).ok_or(BAD)?;
            let mut target_call = None;
            if qpdf && state.targets.insert(id) {
                let bbox = trim_box(dst, tree, &page);
                let mut dict = vec![
                    (
                        b"Type".as_slice().into(),
                        Value::Word(b"/XObject".as_slice().into()),
                    ),
                    (
                        b"Subtype".as_slice().into(),
                        Value::Word(b"/Form".as_slice().into()),
                    ),
                    (
                        b"BBox".as_slice().into(),
                        Value::Array(
                            bbox.into_iter()
                                .map(|n| Value::Word(n.to_string().into_bytes().into()))
                                .collect(),
                        ),
                    ),
                    (
                        b"Resources".as_slice().into(),
                        attribute(dst, tree, &page, b"Resources", |_, v| Some(v))
                            .unwrap_or(Value::Dict(vec![])),
                    ),
                ];
                if let Some(group) = page.get(b"Group") {
                    set(&mut dict, b"Group", group.clone());
                }
                // A Form protects the target's clip, group and resource scope,
                // including unbalanced graphics-state operators in its content.
                let mut target = Vec::new();
                state
                    .content(dst, page.get(b"Contents"), edit.bodies, &mut target)
                    .ok_or(BAD)?;
                let form = edit.allocate()?;
                let mut body = Vec::new();
                write_stream(
                    &mut body,
                    Value::Dict(dict),
                    &target,
                    Some(mode.unwrap_or(true)),
                    edit.left,
                    &edit.memory,
                )?;
                edit.store(form, body)?;
                let [mx0, my0, mx1, my1] = media_box(dst, tree, &page);
                let [x0, y0, x1, y1] = bbox;
                target_call = Some(
                    format!(
                        "1 0 0 1 {} {} cm\n/QTgt Do",
                        (mx0 + mx1 - x0 - x1) / 2.,
                        (my0 + my1 - y0 - y1) / 2.
                    )
                    .into_bytes(),
                );
                let Value::Dict(fields) = &mut page else {
                    return Err(BAD.into());
                };
                set(
                    fields,
                    b"Resources",
                    Value::Dict(vec![(
                        b"XObject".as_slice().into(),
                        Value::Dict(vec![(b"QTgt".as_slice().into(), Value::Ref(form))]),
                    )]),
                );
            }
            let (dst_size, src_size) = (
                geometry(dst, tree, &page),
                geometry(src, &self.tree, &other),
            );
            let place = if qpdf {
                let dst_box = trim_box(dst, tree, &page);
                let src_box @ [x0, y0, x1, y1] = trim_box(src, &self.tree, &other);
                let dst_unit =
                    attribute(dst, tree, &page, b"UserUnit", |_, v| v.number()).unwrap_or(1.);
                let src_unit = attribute(src, &self.tree, &other, b"UserUnit", |_, v| v.number())
                    .unwrap_or(1.);
                // Flattened page contents need the same clip as qpdf's Form BBox.
                format!(
                    "{}{x0} {y0} {} {} re W n\n",
                    qpdf_placement(
                        dst_box,
                        src_box,
                        dst_size.2 - src_size.2,
                        src_unit / dst_unit
                    ),
                    x1 - x0,
                    y1 - y0,
                )
            } else {
                let dst_media = media_box(dst, tree, &page);
                let src_media = media_box(src, &self.tree, &other);
                let dst_crop = attribute(dst, tree, &page, b"CropBox", |o, v| numbers(o, &v))
                    .unwrap_or(dst_media);
                let src_crop =
                    attribute(src, &self.tree, &other, b"CropBox", |o, v| numbers(o, &v))
                        .unwrap_or(src_media);
                // PDFtk's imported Form clips to the unrotated MediaBox;
                // CropBox determines placement, not the drawing boundary.
                let [x0, y0, x1, y1] = src_media;
                let [x, y, width, height] = [x0, y0, x1 - x0, y1 - y0]
                    .map(mcp_protocol_rust::numbers::format);
                format!(
                    "{}{x} {y} {width} {height} re W n\n",
                    pdftk_placement(dst_media, dst_crop, src_crop, dst_size.2, src_size.2),
                )
            };
            let annotations = if qpdf {
                match other.get(b"Annots").and_then(|v| src.lookup_value(v)) {
                    Some((_, Value::Array(items))) if !items.is_empty() => {
                        let matrix = annotation_placement(
                            annotation_page(dst, tree, &page, true),
                            annotation_page(src, &self.tree, &other, false),
                        );
                        edit.annotations(src, items, sid, id, matrix)?
                    }
                    _ => Vec::new(),
                }
            } else {
                Vec::new()
            };
            let existing = page.get(b"Resources").and_then(|v| dst.lookup_value(v));
            let (owner, mut res) = match existing {
                Some((owner, Value::Dict(d))) => (
                    owner,
                    owner.and_then(|id| state.owners.remove(&id)).unwrap_or(d),
                ),
                _ => {
                    let mut d = match attribute(dst, tree, &page, b"Resources", |_, v| Some(v)) {
                        Some(Value::Dict(d)) => d,
                        _ => vec![],
                    };
                    for (_, item) in &mut d {
                        if let Some((_, dict @ Value::Dict(_))) = dst.lookup_value(item) {
                            *item = dict;
                        }
                    }
                    (None, d)
                }
            };
            let mut fields = match page {
                Value::Dict(d) => d,
                _ => return Err(BAD.into()),
            };
            if !annotations.is_empty() {
                let mut items = fields
                    .iter()
                    .find(|(k, _)| k.as_ref() == b"Annots")
                    .and_then(|(_, v)| dst.lookup_value(v))
                    .and_then(|(_, v)| {
                        if let Value::Array(a) = v {
                            Some(a)
                        } else {
                            None
                        }
                    })
                    .unwrap_or_default();
                items.extend(annotations);
                set(&mut fields, b"Annots", Value::Array(items));
            }
            let mut renames = BTreeMap::new();
            let mut paint = Vec::new();
            if qpdf {
                src.append_page_contents(other.get(b"Contents"), &mut paint, |_| {})
                    .ok_or(BAD)?;
            }
            let source = attribute(src, &self.tree, &other, b"Resources", |_, v| Some(v));
            let group = if qpdf {
                other.get(b"Group").and_then(|v| src.lookup_value(v))
            } else {
                None
            };
            if let Some((_, group @ Value::Dict(_))) = group {
                // A graphics-state save cannot isolate transparency. Keep the
                // stamp group and its resource namespace on a separate Form.
                let bbox = trim_box(src, &self.tree, &other)
                    .into_iter()
                    .map(|n| Value::Word(n.to_string().into_bytes().into()))
                    .collect();
                let dict = Value::Dict(vec![
                    (
                        b"Type".as_slice().into(),
                        Value::Word(b"/XObject".as_slice().into()),
                    ),
                    (
                        b"Subtype".as_slice().into(),
                        Value::Word(b"/Form".as_slice().into()),
                    ),
                    (b"BBox".as_slice().into(), Value::Array(bbox)),
                    (b"Group".as_slice().into(), edit.copy(src, group, 0)?),
                    (
                        b"Resources".as_slice().into(),
                        edit.copy(src, source.unwrap_or(Value::Dict(vec![])), 0)?,
                    ),
                ]);
                let form = edit.allocate()?;
                let mut body = Vec::new();
                write_stream(
                    &mut body,
                    dict,
                    &paint,
                    Some(mode.unwrap_or(true)),
                    edit.left,
                    &edit.memory,
                )?;
                edit.store(form, body)?;
                let found = res
                    .iter()
                    .find(|(k, _)| k.as_ref() == b"XObject")
                    .and_then(|(_, v)| state.lookup(dst, edit.bodies, v));
                let (owner, mut forms) = match found {
                    Some((owner, Value::Dict(forms))) => (owner, forms),
                    _ => (None, vec![]),
                };
                let name = loop {
                    state.names += 1;
                    let name = format!("QStp{}", state.names);
                    if !forms.iter().any(|(key, _)| pdf_string::name(key) == name) {
                        break name;
                    }
                };
                forms.push((encode_name(&name).into(), Value::Ref(form)));
                if let Some(owner) = owner {
                    state.owners.insert(owner, forms);
                } else {
                    set(&mut res, b"XObject", Value::Dict(forms));
                }
                paint = format!("/{name} Do\n").into_bytes();
            } else if let Some(source) = source {
                for key in [
                    b"Font".as_slice(),
                    b"XObject",
                    b"ExtGState",
                    b"ColorSpace",
                    b"Pattern",
                    b"Shading",
                    b"Properties",
                ] {
                    let Some((_, Value::Dict(entries))) =
                        source.get(key).and_then(|v| src.lookup_value(v))
                    else {
                        continue;
                    };
                    let found = res
                        .iter()
                        .find(|(k, _)| k.as_ref() == key)
                        .and_then(|(_, v)| dst.lookup_value(v));
                    let (oid, mut cat) = match found {
                        Some((oid, Value::Dict(d))) => {
                            (oid, oid.and_then(|n| state.owners.remove(&n)).unwrap_or(d))
                        }
                        _ => (None, vec![]),
                    };
                    let mut used: BTreeSet<_> =
                        cat.iter().map(|(k, _)| pdf_string::name(k)).collect();
                    for (k, v) in entries {
                        let value = edit.copy(src, v, 0)?;
                        let original = pdf_string::name(&k);
                        let name = if used.contains(&original) {
                            if qpdf {
                                state.names += 1;
                                let name = format!("QStp{}_{}", state.names, original);
                                paint = qpdf_name(&paint, &original, &name, src.remaining_bytes)?;
                                name
                            } else {
                                let mut name = format!("Ov_{i}_{original}");
                                let mut suffix = 0;
                                while used.contains(&name) {
                                    suffix += 1;
                                    name = format!("Ov_{i}_{suffix}_{original}");
                                }
                                renames.insert(original, name.clone());
                                name
                            }
                        } else {
                            original
                        };
                        if used.contains(&name)
                            && let Some((_, old)) =
                                cat.iter_mut().find(|(k, _)| pdf_string::name(k) == name)
                        {
                            *old = value;
                        } else {
                            cat.push((encode_name(&name).into(), value));
                        }
                        used.insert(name);
                    }
                    if let Some(oid) = oid {
                        state.owners.insert(oid, cat);
                    } else {
                        set(&mut res, key, Value::Dict(cat));
                    }
                }
            }
            if let Some(owner) = owner {
                state.owners.insert(owner, res);
            } else {
                set(&mut fields, b"Resources", Value::Dict(res));
            }
            if qpdf {
                let content = fields
                    .iter()
                    .find(|(k, _)| k.as_ref() == b"Contents")
                    .map(|(_, v)| v);
                let target = if let Some(call) = target_call {
                    call
                } else {
                    let mut target = Vec::new();
                    state
                        .content(dst, content, edit.bodies, &mut target)
                        .ok_or(BAD)?;
                    target
                };
                let mut bytes = Vec::new();
                for draw_layer in [!overlay, overlay] {
                    bytes.extend_from_slice(if draw_layer { place.as_bytes() } else { b"q\n" });
                    bytes.extend_from_slice(if draw_layer { &paint } else { &target });
                    bytes.extend_from_slice(b"\nQ\n");
                }
                state.replace(
                    dst,
                    &mut fields,
                    &bytes,
                    edit.bodies,
                    &mut edit.next,
                    &mut edit.left,
                    mode.unwrap_or(true),
                )?;
            } else if let Some(content) = other.get(b"Contents") {
                let nodes = match src.lookup_value(content) {
                    Some((_, Value::Array(a))) => a,
                    _ => vec![content.clone()],
                };
                let mut stamped = Vec::new();
                for v in nodes {
                    stamped.push(
                        if !renames.is_empty()
                            && let Some((Some(id), mut dict, Some(c))) = src.lookup_object(&v)
                        {
                            let raw = src.raw_stream(id, &mut dict, c).ok_or(BAD)?;
                            let data = src.decode(&dict, raw).ok_or(BAD)?;
                            let data = names(&data, &renames, src.remaining_bytes)?;
                            edit.stream(&data)?
                        } else {
                            edit.copy(src, v, 0)?
                        },
                    );
                }
                if !stamped.is_empty() {
                    let mut target = match fields.iter().find(|(k, _)| k.as_ref() == b"Contents") {
                        Some((_, v)) => match dst.lookup_value(v) {
                            Some((_, Value::Array(a))) => a,
                            _ => vec![v.clone()],
                        },
                        None => vec![],
                    };
                    let open = edit.stream(b"q\n")?;
                    let place = edit.stream(place.as_bytes())?;
                    let close = edit.stream(b"\nQ\n")?;
                    let mut items = Vec::new();
                    for source_first in [!overlay, overlay] {
                        items.push(if source_first {
                            place.clone()
                        } else {
                            open.clone()
                        });
                        items.append(if source_first {
                            &mut stamped
                        } else {
                            &mut target
                        });
                        items.push(close.clone());
                    }
                    set(&mut fields, b"Contents", Value::Array(items));
                }
            }
            tree.insert(id, Some(Value::Dict(fields)));
        }
        Ok((edit.next, edit.left))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qpdf_renames_names_without_changing_strings_comments_or_image_data() {
        for (input, expected) in [
            (
                "/F1 12 Tf (Receipt INV/F1) Tj",
                "/Renamed 12 Tf (Receipt INV/F1) Tj",
            ),
            (
                r"/F1 12 Tf [(nested (/F1) and escaped \( /F1 \)) 10 <2F4631>] TJ",
                r"/Renamed 12 Tf [(nested (/F1) and escaped \( /F1 \)) 10 <2F4631>] TJ",
            ),
            (
                "% /F1\n/F1% comment /F1\r/F10 /F1",
                "% /F1\n/Renamed% comment /F1\r/F10 /Renamed",
            ),
            ("/F#31 12 Tf", "/Renamed 12 Tf"),
            (
                "/Span << /ActualText (INV/F1) >> BDC /F1 12 Tf",
                "/Span << /ActualText (INV/F1) >> BDC /Renamed 12 Tf",
            ),
            (
                "BI /W 4 /H 1 /CS /G /BPC 8 ID /F1  EI /F1 12 Tf",
                "BI /W 4 /H 1 /CS /G /BPC 8 ID /F1  EI /Renamed 12 Tf",
            ),
        ] {
            assert_eq!(
                qpdf_name(input.as_bytes(), "F1", "Renamed", 4096).unwrap(),
                expected.as_bytes(),
                "{input}"
            );
        }
    }

    #[test]
    fn qpdf_name_enforces_the_output_limit_and_escapes_resource_names() {
        assert_eq!(
            qpdf_name(b"/F#31 12 Tf", "F1", "Font A", 16).unwrap(),
            b"/Font#20A 12 Tf"
        );
        assert_eq!(qpdf_name(b"/F1", "F1", "Longer", 6).unwrap_err(), LARGE);
        assert_eq!(
            qpdf_name(b"(INV/F1)", "F1", "Longer", 7).unwrap_err(),
            LARGE
        );
        assert_eq!(qpdf_name(b"/F1", "F1", "Longer", 7).unwrap(), b"/Longer");
    }
}
