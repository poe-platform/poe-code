#[cfg(test)]
use crate::commands::archive::pdf_reader::Tokens;
#[path = "pdf_flatten_forms.rs"]
mod pdf_flatten_forms;
#[path = "pdf_form_decoration.rs"]
mod pdf_form_decoration;
use super::{
    Dict, ObjectId, Objects, Value,
    pdf_fields::text,
    pdf_form_appearance::{appearance, font_widths},
    pdf_form_data::{self, Input},
    pdf_form_font::FormFont,
    pdf_rewrite::{PageEdits, encode, set, write_stream},
    pdf_string,
    pdf_update::encode_name,
};
use std::collections::{BTreeMap, BTreeSet};
const LIMIT: &str = "PDF output byte limit exceeded";
const BAD: &str = "invalid PDF form";
fn name(s: &str) -> Value<'static> {
    let mut w = vec![b'/'];
    w.extend(encode_name(s));
    Value::Word(w.into())
}
fn word(s: &'static [u8]) -> Value<'static> {
    Value::Word(s.into())
}
fn get<'a, 'b>(d: &'b Dict<'a>, k: &[u8]) -> Option<&'b Value<'a>> {
    d.iter()
        .rev()
        .find(|(key, _)| key.as_ref() == k)
        .map(|(_, v)| v)
}
#[derive(Clone, Default)]
struct Attributes {
    path: String,
    kind: String,
    align: f64,
    flags: i32,
    max_len: Option<f64>,
}
enum FieldEdit<'a> {
    Index(&'a mut BTreeMap<String, Vec<(ObjectId, Attributes)>>),
    Update(&'a str, &'a Input),
    Generate { force: bool },
}
struct Fill<'r, 'a> {
    objects: &'r mut Objects<'a>,
    values: BTreeMap<ObjectId, Value<'a>>,
    bodies: &'r mut BTreeMap<ObjectId, Vec<u8>>,
    next: usize,
    remaining: usize,
    mode: Option<bool>,
    font: Option<&'r str>,
    default_da: String,
    default_dr: Option<Value<'a>>,
    rich_text: bool,
    defer_appearances: bool,
}
impl<'a> Fill<'_, 'a> {
    fn resolve(&mut self, v: &Value<'a>) -> Option<(Option<ObjectId>, Value<'a>)> {
        let mut node = v.clone();
        let mut seen = BTreeSet::new();
        let mut owner = None;
        while let Value::Ref(r) = node {
            if !seen.insert(r) {
                return None;
            }
            node = if let Some(x) = self.values.get(&r) {
                x.clone()
            } else if let Some(body) = self.bodies.get(&r) {
                let mut c = super::Cursor(body);
                let value = c.value(0, &mut self.objects.tokens, true)?;
                c.skip();
                if c.0.starts_with(b"stream") {
                    return None;
                }
                value.into_owned()
            } else {
                let (v, mut c) = self.objects.object(r)?;
                c.skip();
                if c.0.starts_with(b"stream") {
                    return None;
                }
                v
            };
            owner = Some(r);
        }
        Some((owner, node))
    }
    fn attr(&mut self, d: &Dict<'a>, key: &[u8]) -> Option<Value<'a>> {
        self.resolve(get(d, key)?).map(|x| x.1)
    }
    fn inherited_attr(&mut self, d: &Dict<'a>, key: &[u8]) -> Result<Option<Value<'a>>, String> {
        let mut parent = None;
        for _ in 0..=64 {
            self.objects.tokens.consume(1).ok_or(LIMIT)?;
            let node = parent.as_ref().unwrap_or(d);
            if let Some(value) = self.attr(node, key) {
                return Ok(Some(value));
            }
            let Some(Value::Dict(next)) = self.attr(node, b"Parent") else {
                return Ok(None);
            };
            parent = Some(next);
        }
        Err("PDF form field depth limit exceeded".into())
    }
    fn put(&mut self, id: Option<ObjectId>, v: Value<'a>, slot: &mut Value<'a>) {
        if let Some(r) = id {
            self.values.insert(r, v);
        } else {
            *slot = v;
        }
    }
    fn allocate(&mut self) -> Result<ObjectId, String> {
        let id = (self.next, 0);
        self.next = self.next.checked_add(1).ok_or(LIMIT)?;
        Ok(id)
    }
    fn stream(
        &mut self,
        dict: Value<'a>,
        data: &[u8],
        mode: Option<bool>,
    ) -> Result<Value<'a>, String> {
        let r = self.allocate()?;
        let mut body = vec![];
        write_stream(
            &mut body,
            dict,
            data,
            mode,
            self.remaining,
            &self.objects.tokens.memory,
        )?;
        self.remaining = self.remaining.checked_sub(body.len()).ok_or(LIMIT)?;
        self.bodies.insert(r, body);
        Ok(Value::Ref(r))
    }
    fn normal_states(&mut self, d: &Dict<'a>) -> Option<Dict<'a>> {
        let ap = self.attr(d, b"AP")?;
        let (_, normal) = self.resolve(ap.get(b"N")?)?;
        match normal {
            Value::Dict(n) => Some(n),
            _ => None,
        }
    }
    fn frame_numbers<const N: usize>(&mut self, d: &Dict<'a>, key: &[u8]) -> Option<[f64; N]> {
        let Value::Array(items) = self.attr(d, key)? else {
            return None;
        };
        if items.len() != N {
            return None;
        }
        let mut numbers = [0.; N];
        for (number, item) in numbers.iter_mut().zip(&items) {
            *number = self.resolve(item)?.1.number().filter(|n| n.is_finite())?;
        }
        Some(numbers)
    }
    fn existing_frame(&mut self, widget: &Dict<'a>) -> Option<([f64; 4], [f64; 6])> {
        let ap = self.attr(widget, b"AP")?;
        let normal = ap.get(b"N")?;
        // Read only the stream dictionary, including appearances created by an
        // earlier edit in this rewrite. The old paint need not be decoded.
        let dict = if let Some(body) = normal.reference().and_then(|id| self.bodies.get(&id)) {
            let mut cursor = super::Cursor(body);
            let dict = cursor
                .value(0, &mut self.objects.tokens, true)?
                .into_owned();
            cursor.skip();
            if !cursor.0.starts_with(b"stream") {
                return None;
            }
            dict
        } else {
            let (_, dict, Some(_)) = self.objects.lookup_object(normal)? else {
                return None;
            };
            dict
        };
        let Value::Dict(dict) = dict else {
            return None;
        };
        let bbox = self.frame_numbers::<4>(&dict, b"BBox")?;
        let matrix = if get(&dict, b"Matrix").is_none() {
            [1., 0., 0., 1., 0., 0.]
        } else {
            self.frame_numbers::<6>(&dict, b"Matrix")?
        };
        let width = bbox[2] - bbox[0];
        let height = bbox[3] - bbox[1];
        let determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
        (width.is_finite()
            && height.is_finite()
            && width > 0.
            && height > 0.
            && determinant.is_finite()
            && determinant != 0.)
            .then_some((bbox, matrix))
    }
    fn draw(
        &mut self,
        d: &mut Dict<'a>,
        value: &str,
        a: &Attributes,
        choices: Option<(&[(String, bool)], Option<usize>)>,
    ) -> Result<(), String> {
        if self.defer_appearances {
            // Detach stale paint from this owner, without modifying appearance
            // dictionaries or streams that other widgets may still share.
            d.retain(|(key, _)| !matches!(key.as_ref(), b"AP" | b"AS"));
            return Ok(());
        }
        let rect = self.attr(d, b"Rect").and_then(|v| {
            let Value::Array(items) = v else { return None };
            let mut r = [0.; 4];
            for (i, v) in r.iter_mut().enumerate() {
                *v = self.resolve(items.get(i)?)?.1.number()?;
            }
            Some(r)
        });
        let (w, h) = rect.map_or((120., 20.), |[x, y, r, t]| {
            ((r - x).abs().max(10.), (t - y).abs().max(10.))
        });
        let mk = self.attr(d, b"MK");
        let rotation = mk.as_ref().and_then(|mk| mk.get(b"R"));
        let (bbox, matrix) = if let Some(rotation) = rotation {
            match self
                .resolve(rotation)
                .and_then(|(_, v)| v.number())
                .unwrap_or(0.)
                .rem_euclid(360.)
            {
                90. => ([0., 0., h, w], [0., 1., -1., 0., w, 0.]),
                180. => ([0., 0., w, h], [-1., 0., 0., -1., w, h]),
                270. => ([0., 0., h, w], [0., -1., 1., 0., 0., h]),
                _ => ([0., 0., w, h], [1., 0., 0., 1., 0., 0.]),
            }
        } else {
            self.existing_frame(d)
                .unwrap_or(([0., 0., w, h], [1., 0., 0., 1., 0., 0.]))
        };
        let (w, h) = (bbox[2] - bbox[0], bbox[3] - bbox[1]);
        let bs = self.attr(d, b"BS");
        let border = if let Some(bs) = &bs {
            bs.get(b"W").and_then(|v| self.resolve(v)).map(|(_, v)| v)
        } else {
            self.attr(d, b"Border").and_then(|v| {
                let Value::Array(items) = v else { return None };
                self.resolve(items.get(2)?).map(|(_, v)| v)
            })
        };
        let border = match border {
            Some(v) => v
                .number()
                .filter(|n| n.is_finite())
                .ok_or("Invalid form border width")?,
            None if a.flags & (1 << 12) != 0 => 0.,
            None => 1.,
        }
        .max(0.);
        let style = bs
            .as_ref()
            .and_then(|bs| bs.get(b"S"))
            .and_then(|v| self.resolve(v));
        let border_inset = border
            * if matches!(
                style.as_ref().and_then(|(_, v)| v.word()),
                Some(b"/B" | b"/I")
            ) {
                2.
            } else {
                1.
            };
        let da = self.inherited_attr(d, b"DA")?.and_then(|v| text(&v));
        let mut selected_font = None;
        let default_da = self.default_da.clone();
        let choice_bytes = choices.map_or(0, |(items, _)| {
            items.iter().fold(0usize, |n, (text, _)| {
                n.saturating_add(text.len().saturating_add(128))
            })
        });
        self.objects
            .tokens
            .reserve(
                value
                    .len()
                    .saturating_add(da.as_ref().map_or(default_da.len(), String::len))
                    .saturating_add(choice_bytes)
                    .saturating_mul(256)
                    .saturating_add(4096),
            )
            .ok_or(super::WORKING_MEMORY_LIMIT)?;
        let decoration = if a.kind == "Tx" {
            self.decoration(mk.as_ref(), bs.as_ref(), w, h, border)?
        } else {
            String::new()
        };
        let (mut font, mut paint) = appearance(
            value,
            w,
            h,
            border_inset,
            da.as_deref().unwrap_or(&default_da),
            a.align,
            a.flags,
            a.max_len,
            choices,
            self.remaining.checked_sub(decoration.len()).ok_or(LIMIT)?,
            |resource, fallback| {
                let dr = self
                    .inherited_attr(d, b"DR")?
                    .or_else(|| self.default_dr.clone());
                let candidate = dr
                    .and_then(|dr| self.resolve(dr.get(b"Font")?))
                    .and_then(|(_, fonts)| fonts.get(resource.as_bytes()).cloned());
                if let Some(candidate) = candidate {
                    let (_, Value::Dict(dict)) = self.resolve(&candidate).ok_or(BAD)? else {
                        return Err("Invalid form font resource".into());
                    };
                    let encoding = FormFont::read(self.objects, &Value::Dict(dict.clone()))?;
                    let base = self.attr(&dict, b"BaseFont");
                    let base = base
                        .as_ref()
                        .and_then(Value::word)
                        .and_then(|v| v.strip_prefix(b"/"))
                        .map(pdf_string::name)
                        .unwrap_or_default();
                    let mut widths = encoding.widths(&base, font_widths(&base));
                    if let Some(Value::Array(values)) = self.attr(&dict, b"Widths") {
                        let first = self
                            .attr(&dict, b"FirstChar")
                            .and_then(|v| v.number())
                            .unwrap_or(0.);
                        let missing = self
                            .attr(&dict, b"FontDescriptor")
                            .and_then(|descriptor| self.resolve(descriptor.get(b"MissingWidth")?))
                            .and_then(|(_, v)| v.number())
                            .unwrap_or(0.);
                        if !first.is_finite()
                            || first.fract() != 0.
                            || !(0. ..=255.).contains(&first)
                            || !missing.is_finite()
                        {
                            return Err("Invalid form glyph width".into());
                        }
                        for (code, width) in widths.iter_mut().enumerate() {
                            *width = if let Some(v) =
                                code.checked_sub(first as usize).and_then(|i| values.get(i))
                            {
                                self.resolve(v)
                                    .and_then(|(_, v)| v.number())
                                    .ok_or("Invalid form glyph width")?
                            } else {
                                missing
                            };
                            if !width.is_finite() {
                                return Err("Invalid form glyph width".into());
                            }
                        }
                    }
                    selected_font = Some(candidate);
                    return Ok((encoding, widths));
                }
                let fallback = if fallback == "Helvetica" {
                    self.font.unwrap_or(fallback).trim_start_matches('/')
                } else {
                    fallback
                };
                Ok((FormFont::standard(fallback), font_widths(fallback)))
            },
        )?;
        paint.insert_str(0, &decoration);
        if bbox[0] != 0. || bbox[1] != 0. {
            let origin = format!("1 0 0 1 {} {} cm\n", bbox[0], bbox[1]);
            if origin.len() > self.remaining.saturating_sub(paint.len()) {
                return Err(LIMIT.into());
            }
            paint.insert_str(0, &origin);
        }
        if font == "Helvetica"
            && let Some(f) = self.font
        {
            font = f.trim_start_matches('/').into();
        }
        let mut font_dict = vec![
            (b"Type".into(), word(b"/Font")),
            (b"Subtype".into(), word(b"/Type1")),
            (b"BaseFont".into(), name(&font)),
        ];
        if !matches!(font.as_str(), "Symbol" | "ZapfDingbats") {
            font_dict.push((b"Encoding".into(), word(b"/WinAnsiEncoding")));
        }
        let font = selected_font.unwrap_or(Value::Dict(font_dict));
        let font = if choices.is_some() || font.reference().is_some() {
            font
        } else {
            let f = self.allocate()?;
            self.values.insert(f, font);
            Value::Ref(f)
        };
        let number = |n: f64| Value::Word(n.to_string().into_bytes().into());
        let mut dict = Value::Dict(vec![
            (b"Type".into(), word(b"/XObject")),
            (b"Subtype".into(), word(b"/Form")),
            (b"FormType".into(), word(b"1")),
            (b"BBox".into(), Value::Array(bbox.map(number).into())),
            (b"Matrix".into(), Value::Array(matrix.map(number).into())),
            (
                b"Resources".into(),
                Value::Dict(vec![(
                    b"Font".into(),
                    Value::Dict(vec![(b"F1".into(), font)]),
                )]),
            ),
        ]);
        dict.set_stream_length(paint.len()).ok_or(BAD)?;
        let stream = self.stream(dict, paint.as_bytes(), self.mode)?;
        set(d, b"AP", Value::Dict(vec![(b"N".into(), stream)]));
        Ok(())
    }
    fn on_value(
        &mut self,
        d: &Dict<'a>,
        kids: &Option<(Option<ObjectId>, Vec<Value<'a>>)>,
    ) -> String {
        let on = |normal: Option<Dict>| {
            normal?
                .into_iter()
                .map(|(k, _)| pdf_string::name(&k))
                .find(|s| s != "Off")
        };
        on(self.normal_states(d))
            .or_else(|| {
                kids.as_ref()?.1.iter().find_map(|v| {
                    let (_, Value::Dict(k)) = self.resolve(v)? else {
                        return None;
                    };
                    on(self.normal_states(&k))
                })
            })
            .unwrap_or_else(|| "Yes".into())
    }
    fn radio_selection(
        &mut self,
        d: &Dict<'a>,
        kids: &[Value<'a>],
        value: &str,
    ) -> Result<Option<(usize, Value<'a>)>, String> {
        if value == "Off" {
            return Ok(None);
        }
        if let Some(Value::Array(options)) = self.attr(d, b"Opt") {
            for (index, (option, kid)) in options.iter().zip(kids).enumerate() {
                self.objects.tokens.consume(1).ok_or(LIMIT)?;
                let Some((_, option @ Value::String { .. })) = self.resolve(option) else {
                    continue;
                };
                if text(&option).as_deref() != Some(value) {
                    continue;
                }
                let Some((_, Value::Dict(widget))) = self.resolve(kid) else {
                    continue;
                };
                if let Some(normal) = self.normal_states(&widget)
                    && let Some((key, _)) = normal
                        .iter()
                        .find(|(key, _)| pdf_string::name(key) != "Off")
                {
                    let mut state = vec![b'/'];
                    state.extend_from_slice(key);
                    return Ok(Some((index, Value::Word(state.into()))));
                }
            }
        }
        for (index, kid) in kids.iter().enumerate() {
            self.objects.tokens.consume(1).ok_or(LIMIT)?;
            if let Some((_, Value::Dict(widget))) = self.resolve(kid)
                && let Some(normal) = self.normal_states(&widget)
                && let Some((key, _)) = normal
                    .iter()
                    .find(|(key, _)| pdf_string::name(key) == value)
            {
                let mut state = vec![b'/'];
                state.extend_from_slice(key);
                return Ok(Some((index, Value::Word(state.into()))));
            }
        }
        Ok(None)
    }
    fn draw_widgets(
        &mut self,
        d: &mut Dict<'a>,
        kids: &mut Option<(Option<ObjectId>, Vec<Value<'a>>)>,
        display: &str,
        a: &Attributes,
    ) -> Result<(), String> {
        let mut choices = None;
        let mut top = None;
        if !self.defer_appearances && a.kind == "Ch" && a.flags & (1 << 17) == 0 {
            let mut temporary = self.remaining;
            let indices = self.attr(d, b"I");
            let indices = if let Some(Value::Array(indices)) = indices {
                temporary = temporary
                    .checked_sub(
                        indices
                            .len()
                            .checked_mul(std::mem::size_of::<f64>())
                            .ok_or(LIMIT)?,
                    )
                    .ok_or(LIMIT)?;
                Some(
                    indices
                        .iter()
                        .filter_map(|v| self.resolve(v)?.1.number())
                        .filter(|n| n.is_finite() && *n >= 0. && n.fract() == 0.)
                        .map(|n| n as usize)
                        .collect::<BTreeSet<_>>(),
                )
            } else {
                None
            };
            let values = match self.attr(d, b"V") {
                Some(Value::Array(values)) => values,
                Some(value) => vec![value],
                None => vec![],
            };
            let mut selected_values = BTreeSet::new();
            for value in &values {
                if let Some(value) = self.resolve(value).and_then(|(_, v)| text(&v)) {
                    temporary = temporary
                        .checked_sub(value.len() + std::mem::size_of::<String>())
                        .ok_or(LIMIT)?;
                    selected_values.insert(value);
                }
            }
            let options = match self.attr(d, b"Opt") {
                Some(Value::Array(options)) => options,
                _ => vec![],
            };
            choices = Some(
                options
                    .iter()
                    .enumerate()
                    .map(|(index, option)| {
                        let option = self.resolve(option).map(|(_, v)| v);
                        let (value, label) = match option {
                            Some(Value::Array(pair)) => {
                                let mut item = |i| {
                                    pair.get(i)
                                        .and_then(|v| self.resolve(v))
                                        .and_then(|(_, v)| text(&v))
                                        .unwrap_or_default()
                                };
                                (item(0), item(1))
                            }
                            Some(value) => {
                                let value = text(&value).unwrap_or_default();
                                (value.clone(), value)
                            }
                            None => (String::new(), String::new()),
                        };
                        let selected = indices.as_ref().map_or_else(
                            || selected_values.contains(&value),
                            |indices| indices.contains(&index),
                        );
                        temporary = temporary
                            .checked_sub(
                                value.len() + label.len() + std::mem::size_of::<(String, bool)>(),
                            )
                            .ok_or(LIMIT)?;
                        Ok((label, selected))
                    })
                    .collect::<Result<Vec<_>, String>>()?,
            );
            top = self
                .attr(d, b"TI")
                .and_then(|v| v.number())
                .filter(|v| v.is_finite())
                .map(|v| v.floor().max(0.) as usize);
        }
        let choices = choices.as_deref().map(|choices| (choices, top));
        self.draw(d, display, a, choices)?;
        if let Some((_, ks)) = kids {
            for k in ks {
                if let Some((r, Value::Dict(mut child))) = self.resolve(k)
                    && get(&child, b"T").is_none()
                {
                    self.draw(&mut child, display, a, choices)?;
                    self.put(r, Value::Dict(child), k);
                }
            }
        }
        Ok(())
    }
    fn field(
        &mut self,
        node: &mut Value<'a>,
        inherited: &Attributes,
        edit: &mut FieldEdit,
        active: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Result<bool, String> {
        if depth > 64 {
            return Err("PDF form field depth limit exceeded".into());
        }
        self.objects.tokens.consume(1).ok_or(LIMIT)?;
        let Some((mut id, Value::Dict(mut d))) = self.resolve(node) else {
            if matches!(edit, FieldEdit::Index(_)) {
                return Err(BAD.into());
            }
            return Ok(false);
        };
        if let Some(r) = id
            && !active.insert(r)
        {
            return Ok(false);
        }
        let mut a = inherited.clone();
        if let Some(t) = self
            .attr(&d, b"T")
            .as_ref()
            .and_then(text)
            .filter(|v| !v.is_empty())
        {
            if !a.path.is_empty() {
                a.path.push('.');
            }
            a.path.push_str(&t);
        }
        if let Some(k) = self.attr(&d, b"FT").as_ref().and_then(text) {
            a.kind = k;
        }
        if let Some(n) = self.attr(&d, b"Q").and_then(|v| v.number()) {
            a.align = n;
        }
        if let Some(n) = self.attr(&d, b"Ff").and_then(|v| v.number()) {
            a.flags = n as i32;
        }
        if let Some(n) = self.attr(&d, b"MaxLen").and_then(|v| v.number()) {
            a.max_len = Some(n);
        }
        let mut kids = get(&d, b"Kids")
            .and_then(|v| self.resolve(v))
            .and_then(|(r, v)| {
                if let Value::Array(a) = v {
                    Some((r, a))
                } else {
                    None
                }
            });
        if matches!(edit, FieldEdit::Index(_)) && get(&d, b"Kids").is_some() && kids.is_none() {
            return Err(BAD.into());
        }
        let mut named_children = false;
        if let Some((_, ks)) = &kids {
            for kid in ks {
                self.objects.tokens.consume(1).ok_or(LIMIT)?;
                match self.resolve(kid) {
                    Some((_, Value::Dict(child))) => {
                        if get(&child, b"T").is_some() {
                            named_children = true;
                            break;
                        }
                    }
                    _ if matches!(edit, FieldEdit::Index(_)) => return Err(BAD.into()),
                    _ => {}
                }
            }
        }
        let children = kids.as_ref().is_some_and(|(_, ks)| {
            !ks.is_empty() && (a.path.is_empty() || a.kind.is_empty() || named_children)
        });
        let mut matched = false;
        if children {
            if let Some((_, ks)) = &mut kids {
                for k in ks {
                    matched |= self.field(k, &a, edit, active, depth + 1)?;
                }
            }
        } else if let FieldEdit::Index(index) = edit {
            if !a.path.is_empty() {
                self.objects
                    .tokens
                    .reserve(
                        a.path
                            .len()
                            .saturating_add(inherited.path.len())
                            .saturating_add(inherited.kind.len())
                            .saturating_add(std::mem::size_of::<Attributes>() + 256),
                    )
                    .ok_or(super::WORKING_MEMORY_LIMIT)?;
                let owner = if let Some(id) = id {
                    id
                } else {
                    // Give inline fields a stable address without retaining the
                    // whole tree or replaying its ancestors for every update.
                    self.objects
                        .tokens
                        .reserve(node.allocation_bytes())
                        .ok_or(super::WORKING_MEMORY_LIMIT)?;
                    let allocated = self.allocate()?;
                    id = Some(allocated);
                    *node = Value::Ref(allocated);
                    matched = true;
                    allocated
                };
                index
                    .entry(a.path)
                    .or_default()
                    .push((owner, inherited.clone()));
            }
        } else if let FieldEdit::Update(key, input) = edit
            && !a.path.is_empty()
            && a.path == *key
        {
            let input = *input;
            matched = true;
            if matches!(input, Input::Check(_)) || a.kind == "Btn" {
                let default;
                let state = match input {
                    Input::Check(true) => {
                        default = self.on_value(&d, &kids);
                        &default
                    }
                    Input::Check(false) => "Off",
                    Input::Values(values) => values.first().map(String::as_str).unwrap_or(""),
                    Input::Text(s) | Input::RichText { value: s, .. } => s,
                };
                if a.kind == "Btn" && a.flags & 65536 != 0 && state.is_empty() {
                    if let Some(r) = id {
                        active.remove(&r);
                    }
                    return Ok(true);
                }
                let selection = if a.flags & (1 << 15) != 0 {
                    self.radio_selection(
                        &d,
                        kids.as_ref().map_or(&[], |(_, ks)| ks.as_slice()),
                        state,
                    )?
                } else {
                    None
                };
                // Keep the appearance key's spelling, including PDF name escapes.
                let appearance = selection
                    .as_ref()
                    .map_or_else(|| name(state), |(_, state)| state.clone());
                let state = text(&appearance).ok_or(BAD)?;
                set(&mut d, b"FT", word(b"/Btn"));
                set(&mut d, b"V", appearance.clone());
                set(&mut d, b"AS", appearance.clone());
                if let Some((_, ks)) = &mut kids {
                    for (index, k) in ks.iter_mut().enumerate() {
                        if let Some((r, Value::Dict(mut child))) = self.resolve(k) {
                            let off = selection.as_ref().is_some_and(|(selected, _)| {
                                a.flags & (1 << 25) == 0 && index != *selected
                            }) || self.normal_states(&child).is_some_and(|n| {
                                !n.is_empty()
                                    && !n.iter().any(|(k, _)| pdf_string::name(k) == state)
                            });
                            set(
                                &mut child,
                                b"AS",
                                if off { name("Off") } else { appearance.clone() },
                            );
                            self.put(r, Value::Dict(child), k);
                        }
                    }
                }
            } else {
                let mut s = match input {
                    Input::Text(s) | Input::RichText { value: s, .. } => s.as_str(),
                    Input::Values(values) => values.first().map(String::as_str).unwrap_or(""),
                    Input::Check(_) => unreachable!(),
                };
                if a.kind.is_empty() {
                    set(&mut d, b"FT", word(b"/Tx"));
                }
                if a.kind.is_empty() || a.kind == "Tx" {
                    if let Input::RichText { rich, .. } = input {
                        set(&mut d, b"RV", pdf_string::encode(rich));
                        self.rich_text = true;
                    } else {
                        // A plain update invalidates any previous rich value.
                        d.retain(|(key, _)| key.as_ref() != b"RV");
                    }
                    if let Some(max_len) = a.max_len.filter(|n| *n > 0.)
                        && let Some((end, _)) = s.char_indices().nth(max_len as usize)
                    {
                        s = &s[..end];
                    }
                }
                let multi = a.kind == "Ch" && a.flags & (1 << 21) != 0;
                let vals: Vec<_> = if multi {
                    match input {
                        Input::Values(values) => values.iter().map(String::as_str).collect(),
                        Input::RichText { value, .. } => vec![value.as_str()],
                        _ => s
                            .split(',')
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .collect(),
                    }
                } else {
                    vec![s]
                };
                let mut exports: Vec<_> = vals.iter().map(|s| (*s).to_owned()).collect();
                let mut display = s.to_owned();
                if a.kind == "Ch" {
                    set(&mut d, b"I", Value::Array(vec![]));
                }
                if a.kind == "Ch"
                    && let Some(Value::Array(opts)) = self.inherited_attr(&d, b"Opt")?
                {
                    // Display labels are fallbacks only for values without an exact export.
                    let mut exact = BTreeSet::new();
                    for option in &opts {
                        self.objects.tokens.consume(1).ok_or(LIMIT)?;
                        let exported = match self.resolve(option).map(|x| x.1) {
                            Some(Value::Array(pair)) if pair.len() >= 2 => {
                                self.resolve(&pair[0]).and_then(|(_, v)| text(&v))
                            }
                            Some(v @ Value::String { .. }) => text(&v),
                            _ => None,
                        };
                        if let Some(exported) = exported
                            && vals.contains(&exported.as_str())
                        {
                            exact.insert(exported);
                        }
                    }
                    let mut inds = vec![];
                    for (i, v) in opts.iter().enumerate() {
                        self.objects.tokens.consume(1).ok_or(LIMIT)?;
                        let pair = match self.resolve(v).map(|x| x.1) {
                            Some(Value::Array(p)) if p.len() >= 2 => {
                                let mut label = |i: usize| {
                                    self.resolve(&p[i])
                                        .and_then(|(_, v)| text(&v))
                                        .unwrap_or_default()
                                };
                                (label(0), label(1))
                            }
                            Some(v @ Value::String { .. }) => {
                                let t = text(&v).unwrap();
                                (t.clone(), t)
                            }
                            _ => continue,
                        };
                        if vals.contains(&pair.0.as_str())
                            || (!exact.contains(&pair.1) && vals.contains(&pair.1.as_str()))
                        {
                            inds.push(Value::Word(i.to_string().into_bytes().into()));
                            if multi {
                                for (selected, export) in vals.iter().zip(&mut exports) {
                                    if *selected == pair.1 && !exact.contains(&pair.1) {
                                        *export = pair.0.clone();
                                    }
                                }
                            }
                            if !multi {
                                if !pair.1.is_empty() {
                                    display = pair.1;
                                }
                                break;
                            }
                        }
                    }
                    if !inds.is_empty() {
                        set(&mut d, b"I", Value::Array(inds));
                    }
                }
                set(
                    &mut d,
                    b"V",
                    if multi {
                        Value::Array(exports.iter().map(|s| pdf_string::encode(s)).collect())
                    } else {
                        pdf_string::encode(s)
                    },
                );
                self.draw_widgets(&mut d, &mut kids, &display, &a)?;
            }
        } else if let FieldEdit::Generate { force } = edit
            && !a.path.is_empty()
            && let Some(v) = self.attr(&d, b"V")
        {
            let has_normal = self
                .attr(&d, b"AP")
                .is_some_and(|ap| ap.get(b"N").is_some());
            if *force || !has_normal {
                matched = true;
                if a.kind == "Btn" {
                    set(&mut d, b"AS", name(text(&v).as_deref().unwrap_or("Off")));
                    if !has_normal {
                        let on = self.on_value(&d, &kids);
                        let dict = Value::Dict(vec![
                            (b"Type".into(), word(b"/XObject")),
                            (b"Subtype".into(), word(b"/Form")),
                            (
                                b"BBox".into(),
                                Value::Array(vec![
                                    word(b"0"),
                                    word(b"0"),
                                    word(b"12"),
                                    word(b"12"),
                                ]),
                            ),
                        ]);
                        let yes =
                            self.stream(dict.clone(), b"q 0 0 0 rg 2 2 8 8 re f Q\n", None)?;
                        let no = self.stream(dict, b"q Q\n", None)?;
                        set(
                            &mut d,
                            b"AP",
                            Value::Dict(vec![(
                                b"N".into(),
                                Value::Dict(vec![
                                    (encode_name(&on).into(), yes),
                                    (b"Off".into(), no),
                                ]),
                            )]),
                        );
                    }
                } else {
                    let mut display = text(&v).unwrap_or_default();
                    if a.kind == "Ch"
                        && let Some(Value::Array(choices)) = self.inherited_attr(&d, b"Opt")?
                    {
                        for choice in choices {
                            if let Some((_, Value::Array(pair))) = self.resolve(&choice)
                                && pair.len() >= 2
                            {
                                let label = |v: Option<(Option<ObjectId>, Value)>| match v {
                                    Some((_, Value::String { bytes, .. })) => {
                                        pdf_string::decode(&bytes)
                                    }
                                    _ => String::new(),
                                };
                                if label(self.resolve(&pair[0])) == display {
                                    let s = label(self.resolve(&pair[1]));
                                    if !s.is_empty() {
                                        display = s;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    self.draw_widgets(&mut d, &mut kids, &display, &a)?;
                }
            }
        }
        if matched {
            if let Some((r, ks)) = kids {
                let slot = d.iter_mut().find(|(k, _)| k.as_ref() == b"Kids").unwrap();
                self.put(r, Value::Array(ks), &mut slot.1);
            }
            self.put(id, Value::Dict(d), node);
        }
        if let Some(r) = id {
            active.remove(&r);
        }
        Ok(matched)
    }
}
pub(super) fn apply<'a>(
    objects: &mut Objects<'a>,
    catalog: &mut Value<'a>,
    pages: &[ObjectId],
    tree: &mut super::pdf_copy::PageTree<'a>,
    edits: &PageEdits,
    next: usize,
    bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
    limit: usize,
) -> Result<usize, String> {
    let Value::Dict(cat) = catalog else {
        return Err(BAD.into());
    };
    let mut fill = Fill {
        objects,
        values: BTreeMap::new(),
        next,
        remaining: bodies
            .values()
            .try_fold(limit, |n, b| n.checked_sub(b.len()))
            .ok_or(LIMIT)?,
        bodies,
        mode: edits.compress_streams,
        font: edits.replacement_font,
        default_da: String::new(),
        default_dr: None,
        rich_text: false,
        defer_appearances: edits.need_appearances
            && !edits.flatten_forms
            && !edits.generate_appearances,
    };
    if let Some(bytes) = edits.form_data {
        fill.objects
            .tokens
            .reserve(bytes.len().saturating_mul(256))
            .ok_or(super::WORKING_MEMORY_LIMIT)?;
        let updates = pdf_form_data::parse(bytes, limit)?;
        if !updates.is_empty() {
            for page in pages {
                fill.objects.tokens.consume(1).ok_or(LIMIT)?;
                let Some((_, Value::Dict(page))) = fill.resolve(&Value::Ref(*page)) else {
                    continue;
                };
                let Some(Value::Array(annots)) = fill.attr(&page, b"Annots") else {
                    continue;
                };
                for annot in annots {
                    fill.objects.tokens.consume(1).ok_or(LIMIT)?;
                    let Some((_, Value::Dict(widget))) = fill.resolve(&annot) else {
                        continue;
                    };
                    if !fill
                        .attr(&widget, b"Subtype")
                        .is_some_and(|v| v.word() == Some(b"/Widget".as_slice()))
                    {
                        continue;
                    }
                    let Some(Value::Dict(parent)) = fill.attr(&widget, b"Parent") else {
                        continue;
                    };
                    // A page-owned widget cannot be refreshed through a parent
                    // with no Kids. Refuse before publishing a stale appearance.
                    let kids = fill.attr(&parent, b"Kids");
                    if kids.is_none()
                        || matches!(kids, Some(Value::Array(ref items)) if items.is_empty())
                    {
                        return Err(format!("{BAD}: widget parent has no child widgets"));
                    }
                }
            }
        }
        fill.fill(cat, updates)?;
    }
    // Flattening cannot delegate paint to a viewer. Refresh deferred values
    // after applying updates, so callers can replace an unencodable old value.
    if (edits.generate_appearances || edits.flatten_forms)
        && let Some(slot) = cat.iter_mut().find(|(k, _)| k.as_ref() == b"AcroForm")
        && let Some((r, Value::Dict(mut form))) = fill.resolve(&slot.1)
        && (edits.generate_appearances
            || fill
                .attr(&form, b"NeedAppearances")
                .is_some_and(|v| v.word() == Some(b"true")))
    {
        fill.default_da = fill
            .attr(&form, b"DA")
            .as_ref()
            .and_then(text)
            .unwrap_or_default();
        fill.default_dr = fill.attr(&form, b"DR");
        let defaults = Attributes {
            align: fill
                .attr(&form, b"Q")
                .and_then(|v| v.number())
                .unwrap_or(0.),
            ..Attributes::default()
        };
        let force = fill
            .attr(&form, b"NeedAppearances")
            .is_some_and(|v| v.word() == Some(b"true"));
        if let Some((_, fields)) = form.iter_mut().find(|(k, _)| k.as_ref() == b"Fields")
            && let Some((owner, Value::Array(mut items))) = fill.resolve(fields)
        {
            for item in &mut items {
                fill.field(
                    item,
                    &defaults,
                    &mut FieldEdit::Generate { force },
                    &mut BTreeSet::new(),
                    0,
                )?;
            }
            fill.put(owner, Value::Array(items), fields);
        }
        set(&mut form, b"NeedAppearances", word(b"false"));
        fill.put(r, Value::Dict(form), &mut slot.1);
    }
    if edits.flatten_forms {
        fill.flatten(cat, pages, tree)?;
    }
    if (edits.drop_xfa
        || edits.need_appearances
        || edits.form_data.is_some() && !edits.flatten_forms)
        && let Some(slot) = cat.iter_mut().find(|(k, _)| k.as_ref() == b"AcroForm")
        && let Some((r, Value::Dict(mut form))) = fill.resolve(&slot.1)
    {
        if edits.drop_xfa {
            form.retain(|(k, _)| k.as_ref() != b"XFA");
        }
        if edits.need_appearances || !edits.flatten_forms {
            set(
                &mut form,
                b"NeedAppearances",
                word(if edits.need_appearances || fill.rich_text {
                    b"true"
                } else {
                    b"false"
                }),
            );
        }
        fill.put(r, Value::Dict(form), &mut slot.1);
    }
    for (id, v) in fill.values {
        fill.objects
            .tokens
            .reserve(v.allocation_bytes())
            .ok_or(super::WORKING_MEMORY_LIMIT)?;
        let mut body = vec![];
        encode(&v, &mut body)?;
        fill.remaining = fill.remaining.checked_sub(body.len()).ok_or(LIMIT)?;
        fill.bodies.insert(id, body);
    }
    Ok(fill.next)
}

impl<'a> Fill<'_, 'a> {
    fn fill(&mut self, cat: &mut Dict<'a>, updates: Vec<(String, Input)>) -> Result<(), String> {
        let existing = get(cat, b"AcroForm").and_then(|v| self.resolve(v));
        let (id, mut form) = match existing {
            Some((id, Value::Dict(d))) => (id, d),
            _ if updates.is_empty() => return Ok(()),
            _ if get(cat, b"AcroForm").is_some() => return Err(BAD.into()),
            _ => {
                let id = self.allocate()?;
                set(cat, b"AcroForm", Value::Ref(id));
                (
                    Some(id),
                    vec![
                        (b"Fields".into(), Value::Array(vec![])),
                        (b"NeedAppearances".into(), word(b"true")),
                    ],
                )
            }
        };
        self.default_da = self
            .attr(&form, b"DA")
            .as_ref()
            .and_then(text)
            .unwrap_or_default();
        self.default_dr = self.attr(&form, b"DR");
        let defaults = Attributes {
            align: self
                .attr(&form, b"Q")
                .and_then(|v| v.number())
                .unwrap_or(0.),
            ..Attributes::default()
        };
        if !updates.is_empty() {
            let (fid, mut fields) = match get(&form, b"Fields").and_then(|v| self.resolve(v)) {
                Some((r, Value::Array(a))) => (r, a),
                _ if get(&form, b"Fields").is_some() => return Err(BAD.into()),
                _ => (None, vec![]),
            };
            let mut index = BTreeMap::new();
            for field in &mut fields {
                self.field(
                    field,
                    &defaults,
                    &mut FieldEdit::Index(&mut index),
                    &mut BTreeSet::new(),
                    0,
                )?;
            }
            for (key, input) in updates {
                if let Some(targets) = index.get(&key) {
                    for (id, inherited) in targets {
                        self.field(
                            &mut Value::Ref(*id),
                            inherited,
                            &mut FieldEdit::Update(&key, &input),
                            &mut BTreeSet::new(),
                            0,
                        )?;
                    }
                } else {
                    let mut d = vec![];
                    set(
                        &mut d,
                        b"FT",
                        word(if matches!(input, Input::Check(_)) {
                            b"/Btn"
                        } else {
                            b"/Tx"
                        }),
                    );
                    set(&mut d, b"T", pdf_string::encode(&key));
                    match input {
                        Input::Text(s) => set(&mut d, b"V", pdf_string::encode(&s)),
                        Input::RichText { value, rich } => {
                            set(&mut d, b"V", pdf_string::encode(&value));
                            set(&mut d, b"RV", pdf_string::encode(&rich));
                            self.rich_text = true;
                        }
                        Input::Values(values) => set(
                            &mut d,
                            b"V",
                            pdf_string::encode(values.first().map(String::as_str).unwrap_or("")),
                        ),
                        Input::Check(c) => {
                            let v = word(if c { b"/Yes" } else { b"/Off" });
                            set(&mut d, b"V", v.clone());
                            set(&mut d, b"AS", v);
                        }
                    }
                    let id = self.allocate()?;
                    self.values.insert(id, Value::Dict(d));
                    fields.push(Value::Ref(id));
                    if !key.is_empty() {
                        self.objects
                            .tokens
                            .reserve(
                                key.len()
                                    .saturating_add(std::mem::size_of::<Attributes>() + 256),
                            )
                            .ok_or(super::WORKING_MEMORY_LIMIT)?;
                        index.insert(key, vec![(id, Attributes::default())]);
                    }
                }
            }
            if let Some(r) = fid {
                self.values.insert(r, Value::Array(fields));
            } else {
                set(&mut form, b"Fields", Value::Array(fields));
            }
        }
        if let Some(id) = id {
            self.values.insert(id, Value::Dict(form));
        } else {
            set(cat, b"AcroForm", Value::Dict(form));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inherited_appearance_attributes_bound_parent_cycles_and_work() {
        let field = vec![(b"Parent".as_slice().into(), Value::Ref((1, 0)))];
        let mut objects = Objects::new(b"", &Default::default());
        let mut bodies = BTreeMap::new();
        let mut fill = Fill {
            objects: &mut objects,
            values: BTreeMap::from([((1, 0), Value::Dict(field.clone()))]),
            bodies: &mut bodies,
            next: 2,
            remaining: 65536,
            mode: None,
            font: None,
            default_da: String::new(),
            default_dr: None,
            rich_text: false,
            defer_appearances: false,
        };
        assert_eq!(
            fill.inherited_attr(&field, b"DA").err().as_deref(),
            Some("PDF form field depth limit exceeded")
        );
        fill.objects.tokens = Tokens::new(1);
        assert_eq!(
            fill.inherited_attr(&field, b"DR").err().as_deref(),
            Some(LIMIT)
        );
    }

    #[test]
    fn structured_choice_values_keep_commas_spaces_and_exports() {
        for (values, exports, indices) in [
            (vec!["A,B"], vec!["A,B"], vec![3]),
            (vec!["A,B", "CA"], vec!["A,B", "CA"], vec![0, 3]),
            (vec!["CA", "TX"], vec!["CA", "TX"], vec![0, 2]),
            (
                vec!["Comma value", "California"],
                vec!["A,B", "CA"],
                vec![0, 3],
            ),
            (vec![" space ", "On"], vec![" space ", "On"], vec![4, 5]),
            (vec![], vec![], vec![]),
        ] {
            for format in [
                "xfdf",
                "xfdf-empty",
                "fdf",
                "fdf-scalar",
                "fdf-rich",
                "shorthand",
            ] {
                let data = match format {
                    "fdf" => format!("%FDF-1.2\n<< /Fields [<< /T (field) /V [{}] >>] >>", values.iter().map(|v| format!("({v})")).collect::<String>()),
                    "fdf-rich" if values.len() == 1 => format!("%FDF-1.2\n<< /Fields [<< /T (field) /V ({}) /RV (<body>{}</body>) >>] >>", values[0], values[0]),
                    "fdf-scalar" if values.len() == 1 => format!("%FDF-1.2\n<< /Fields [<< /T (field) /V ({}) >>] >>", values[0]),
                    "shorthand" if values.iter().all(|v| !v.contains(',') && v.trim() == *v && *v != "On") => format!("field={}", values.join(",")),
                    "xfdf-empty" if values.is_empty() => "<xfdf><fields><field name=\"field\"><value></value></field></fields></xfdf>".into(),
                    "xfdf" => format!("<xfdf><fields><field name=\"field\">{}</field></fields></xfdf>", if values.is_empty() { "<value/>".into() } else { values.iter().map(|v| format!("<value>{v}</value>")).collect::<String>() }),
                    _ => continue,
                };
                let updates = pdf_form_data::parse(data.as_bytes(), 4096).unwrap();
                assert_eq!(updates.len(), 1);
                let mut objects = Objects::new(b"", &Default::default());
                let mut bodies = BTreeMap::new();
                let mut fill = Fill {
                    objects: &mut objects,
                    values: BTreeMap::new(),
                    bodies: &mut bodies,
                    next: 1,
                    remaining: 65536,
                    mode: None,
                    font: None,
                    default_da: String::new(),
                    default_dr: None,
                    rich_text: false,
                    defer_appearances: false,
                };
                let mut field = Value::Dict(vec![
                    (b"FT".as_slice().into(), name("Ch")),
                    (b"T".as_slice().into(), pdf_string::encode("field")),
                    (b"Ff".as_slice().into(), word(b"2097152")),
                    (
                        b"Rect".as_slice().into(),
                        Value::Array(
                            [0, 0, 200, 120]
                                .iter()
                                .map(|n| Value::Word(n.to_string().into_bytes().into()))
                                .collect(),
                        ),
                    ),
                    (
                        b"Opt".as_slice().into(),
                        Value::Array(
                            [
                                ["CA", "California"],
                                ["NY", "New York"],
                                ["TX", "Texas"],
                                ["A,B", "Comma value"],
                                [" space ", "Spaced"],
                                ["On", "On label"],
                            ]
                            .iter()
                            .map(|pair| {
                                Value::Array(pair.iter().map(|s| pdf_string::encode(s)).collect())
                            })
                            .collect(),
                        ),
                    ),
                ]);
                assert!(
                    fill.field(
                        &mut field,
                        &Attributes::default(),
                        &mut FieldEdit::Update(&updates[0].0, &updates[0].1),
                        &mut BTreeSet::new(),
                        0
                    )
                    .unwrap()
                );
                let Some(Value::Array(actual)) = field.get(b"V") else {
                    panic!("missing V array")
                };
                assert_eq!(
                    actual.iter().filter_map(text).collect::<Vec<_>>(),
                    exports,
                    "{data}"
                );
                assert!(!fill.rich_text);
                assert!(field.get(b"RV").is_none());
                let Some(Value::Array(actual)) = field.get(b"I") else {
                    panic!("missing I array")
                };
                assert_eq!(
                    actual
                        .iter()
                        .map(|v| v.number().unwrap() as i32)
                        .collect::<Vec<_>>(),
                    indices
                );
                let appearance = fill
                    .bodies
                    .values()
                    .map(|body| String::from_utf8_lossy(body))
                    .collect::<String>();
                assert_eq!(
                    appearance.matches("q 0.75 g").count(),
                    indices.len(),
                    "{appearance}"
                );
            }
        }
    }

    #[test]
    fn xfdf_literal_states_preserve_field_types() {
        for kind in ["Tx", "Ch", "Btn"] {
            for value in ["Yes", "On", "Off"] {
                let data = format!(
                    "<xfdf><fields><field name=\"field\"><value>{value}</value></field></fields></xfdf>"
                );
                let updates = pdf_form_data::parse(data.as_bytes(), 4096).unwrap();
                let mut objects = Objects::new(b"", &Default::default());
                let mut bodies = BTreeMap::new();
                let mut fill = Fill {
                    objects: &mut objects,
                    values: BTreeMap::new(),
                    bodies: &mut bodies,
                    next: 1,
                    remaining: 65536,
                    mode: None,
                    font: None,
                    default_da: String::new(),
                    default_dr: None,
                    rich_text: false,
                    defer_appearances: false,
                };
                let mut field = Value::Dict(vec![
                    (b"FT".as_slice().into(), name(kind)),
                    (b"T".as_slice().into(), pdf_string::encode("field")),
                ]);
                assert!(
                    fill.field(
                        &mut field,
                        &Attributes::default(),
                        &mut FieldEdit::Update(&updates[0].0, &updates[0].1),
                        &mut BTreeSet::new(),
                        0
                    )
                    .unwrap()
                );
                assert_eq!(text(field.get(b"FT").unwrap()).as_deref(), Some(kind));
                assert_eq!(text(field.get(b"V").unwrap()).as_deref(), Some(value));
                if kind == "Btn" {
                    assert_eq!(text(field.get(b"AS").unwrap()).as_deref(), Some(value));
                }
                assert_eq!(
                    matches!(field.get(b"V"), Some(Value::String { .. })),
                    kind != "Btn"
                );
            }
        }
    }

    #[test]
    fn list_choices_charge_repeated_indirect_labels_before_drawing() {
        let mut objects = Objects::new(b"", &Default::default());
        let mut bodies = BTreeMap::new();
        let mut fill = Fill {
            objects: &mut objects,
            values: BTreeMap::from([((1, 0), pdf_string::encode(&"x".repeat(128)))]),
            bodies: &mut bodies,
            next: 2,
            remaining: 2048,
            mode: None,
            font: None,
            default_da: String::new(),
            default_dr: None,
            rich_text: false,
            defer_appearances: false,
        };
        let mut field = vec![(
            b"Opt".as_slice().into(),
            Value::Array(vec![Value::Ref((1, 0)); 32]),
        )];
        let attrs = Attributes {
            kind: "Ch".into(),
            ..Attributes::default()
        };
        assert_eq!(
            fill.draw_widgets(&mut field, &mut None, "", &attrs),
            Err(LIMIT.into())
        );
        assert!(fill.bodies.is_empty());
    }
}

#[cfg(test)]
#[path = "pdf_fill_index_tests.rs"]
mod index_tests;

#[cfg(test)]
#[path = "pdf_fill_combo_tests.rs"]
mod combo_tests;
