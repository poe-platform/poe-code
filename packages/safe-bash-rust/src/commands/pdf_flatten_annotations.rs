// qpdf paints appearance streams into page content. Their resource names live
// in the page namespace once painted, unlike a separately invoked Form XObject.
use super::super::{
    Cursor, Dict, pdf_rewrite::set, pdf_string, pdf_update::encode_name,
};
use super::{
    ObjectId, Objects, PageTree, Value, attribute,
    pdf_stamp::{LayerState, qpdf_name},
};
use std::{collections::BTreeMap, io::Write};

const BAD: &str = "invalid PDF annotation";
const LARGE: &str = "PDF output byte limit exceeded";
type Bodies = BTreeMap<ObjectId, Vec<u8>>;
fn get<'b, 'a>(dict: &'b Dict<'a>, k: &[u8]) -> Option<&'b Value<'a>> {
    dict.iter()
        .rev()
        .find(|(key, _)| key.as_ref() == k)
        .map(|(_, v)| v)
}
fn number(n: f64) -> String {
    if n == 0. {
        "0".into()
    } else if n.abs() >= 1e21 {
        format!("{n:e}").replace('e', "e+")
    } else if n.abs() < 1e-6 {
        format!("{n:e}")
    } else {
        n.to_string()
    }
}
fn array<'a>(o: &mut Objects<'a>, v: Option<&Value<'a>>) -> Vec<Option<f64>> {
    let Some((_, Value::Array(a))) = v.and_then(|v| o.lookup_value(v)) else {
        return vec![];
    };
    a.iter()
        .take(6)
        .map(|v| o.lookup_value(v).and_then(|(_, v)| v.number()))
        .collect()
}
impl<'a> LayerState<'a> {
    pub(super) fn lookup(
        &self,
        o: &mut Objects<'a>,
        bodies: &Bodies,
        v: &Value<'a>,
    ) -> Option<(Option<ObjectId>, Value<'a>)> {
        if let Some(id) = v.reference() {
            if let Some(d) = self.owners.get(&id) {
                return Some((Some(id), Value::Dict(d.clone())));
            }
            if let Some(body) = bodies.get(&id) {
                let mut c = Cursor(body);
                let v = c.value(0, &mut o.tokens, true)?.into_owned();
                c.skip();
                return c.0.is_empty().then_some((Some(id), v));
            }
        }
        o.lookup_value(v)
    }
    pub(super) fn resources(
        &self,
        o: &mut Objects<'a>,
        tree: &PageTree<'a>,
        page: &Dict<'a>,
        bodies: &Bodies,
    ) -> (Option<ObjectId>, Dict<'a>) {
        if let Some((r, Value::Dict(d))) =
            get(page, b"Resources").and_then(|v| self.lookup(o, bodies, v))
        {
            return (r, d);
        }
        let mut d = match attribute(o, tree, &Value::Dict(page.clone()), b"Resources", |_, v| {
            Some(v)
        }) {
            Some(Value::Dict(d)) => d,
            _ => vec![],
        };
        for (_, item) in &mut d {
            if let Some((_, v @ Value::Dict(_))) = self.lookup(o, bodies, item) {
                *item = v
            }
        }
        (None, d)
    }
    pub(super) fn save_dict(
        &mut self,
        owner: Option<ObjectId>,
        d: Dict<'a>,
        parent: &mut Dict<'a>,
        key: &'static [u8],
    ) {
        if let Some(id) = owner {
            self.owners.insert(id, d);
        } else {
            set(parent, key, Value::Dict(d))
        }
    }
    pub(in super::super) fn flatten_annotations(
        &mut self,
        o: &mut Objects<'a>,
        pages: &[ObjectId],
        tree: &mut PageTree<'a>,
        bodies: &mut Bodies,
        next: &mut usize,
        left: &mut usize,
        mode: &str,
    ) -> Result<(), String> {
        for &id in pages {
            let Some(Value::Dict(mut page)) = o.page_dict(id, tree) else {
                return Err(BAD.into());
            };
            let Some((_, Value::Array(items))) =
                get(&page, b"Annots").and_then(|v| self.lookup(o, bodies, v))
            else {
                continue;
            };
            let mut keep = vec![];
            let mut appearances_isolated = false;
            for item in items {
                let Some((_, Value::Dict(d))) = self.lookup(o, bodies, &item) else {
                    continue;
                };
                let appearance = get(&d, b"AP").and_then(|v| self.lookup(o, bodies, v));
                if appearance.as_ref().is_none_or(|(_, value)| matches!(value, Value::Word(word) if word.as_ref() == b"null")) {
                    keep.push(item);
                    continue;
                }
                let r = array(o, get(&d, b"Rect"));
                let coord = |i: usize, n: f64| r.get(i).copied().flatten().unwrap_or(n);
                let (x, y) = (coord(0, 72.), coord(1, 72.));
                let (w, h) = (coord(2, x + 50.) - x, coord(3, y + 20.) - y);
                let state = get(&d, b"AS")
                    .and_then(|v| o.lookup_value(v))
                    .map(|(_, v)| v);
                let f = get(&d, b"F")
                    .and_then(|v| o.lookup_value(v))
                    .and_then(|(_, v)| v.number())
                    .unwrap_or(0.);
                let f = f.trunc().rem_euclid(4294967296.) as u32;
                if f & 3 != 0
                    || (mode == "print" && f & 4 == 0)
                    || (mode == "screen" && f & 32 != 0)
                {
                    continue;
                }
                let mut normal = appearance.and_then(|(_, v)| v.get(b"N").cloned());
                let mut appearance_stream = None;
                // /N is either an appearance stream or a dictionary of states.
                for _ in 0..2 {
                    let Some(value) = normal.take() else { break };
                    if let Some(id) = value.reference()
                        && let Some(body) = bodies.get(&id)
                        && let Some((dict, data)) = super::pdf_stamp::edited_stream(o, body)?
                    {
                        appearance_stream = Some((id, dict, data.into_owned()));
                        break;
                    }
                    if let Some((Some(id), mut dict, Some(cursor))) = o.lookup_object(&value) {
                        let raw = o.raw_stream(id, &mut dict, cursor).ok_or(BAD)?;
                        let data = o.decode(&dict, raw).ok_or(BAD)?.into_owned();
                        appearance_stream = Some((id, dict, data));
                        break;
                    }
                    normal = self.lookup(o, bodies, &value).and_then(|(_, states)| {
                        state.as_ref().and_then(Value::word)
                            .and_then(|w| w.strip_prefix(b"/"))
                            .and_then(|key| states.get(key).cloned())
                    });
                }
                if let Some((n, dict, mut paint)) = appearance_stream {
                    self.decoded.insert(n);
                    if !paint.is_empty() {
                        let bbox = array(o, dict.get(b"BBox"));
                        let b = |i: usize, n: f64| bbox.get(i).copied().flatten().unwrap_or(n);
                        let m = array(o, dict.get(b"Matrix"));
                        let [a, bm, c, d, e, f] = if m.len() == 6 {
                            std::array::from_fn(|i| m[i].unwrap_or(0.))
                        } else {
                            [1., 0., 0., 1., 0., 0.]
                        };
                        let corners = [
                            (b(0, 0.), b(1, 0.)),
                            (b(2, w.max(1.)), b(1, 0.)),
                            (b(0, 0.), b(3, h.max(1.))),
                            (b(2, w.max(1.)), b(3, h.max(1.))),
                        ]
                        .map(|(x, y)| (x * a + y * c + e, x * bm + y * d + f));
                        let bounds = |p: fn((f64, f64)) -> f64| {
                            let min = corners.map(p).into_iter().fold(f64::INFINITY, f64::min);
                            (
                                min,
                                (corners.map(p).into_iter().fold(f64::NEG_INFINITY, f64::max)
                                    - min)
                                    .max(1e-6),
                            )
                        };
                        let (xmin, bw) = bounds(|p| p.0);
                        let (ymin, bh) = bounds(|p| p.1);
                        let (sx, sy) = (w / bw, h / bh);
                        if let Some((_, Value::Dict(src))) = dict
                            .get(b"Resources")
                            .and_then(|v| self.lookup(o, bodies, v))
                        {
                            let (owner, mut root) = self.resources(o, tree, &page, bodies);
                            let mut renames: Vec<(String, String)> = vec![];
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
                                    get(&src, key).and_then(|v| self.lookup(o, bodies, v))
                                else {
                                    continue;
                                };
                                let (cat, mut dst) =
                                    match get(&root, key).and_then(|v| self.lookup(o, bodies, v)) {
                                        Some((r, Value::Dict(d))) => (r, d),
                                        _ => (None, vec![]),
                                    };
                                for (k, v) in entries {
                                    let original = pdf_string::name(&k);
                                    let existing =
                                        dst.iter().find(|(k, _)| pdf_string::name(k) == original);
                                    if let Some((_, old)) = existing {
                                        if matches!((old.reference(),v.reference()),(Some(a),Some(b)) if a.0==b.0)
                                        {
                                            continue;
                                        }
                                        let mut i = 1;
                                        let alias = loop {
                                            let s = format!("{original}_qap{i}");
                                            o.tokens.consume(dst.len()).ok_or(LARGE)?;
                                            if !dst.iter().any(|(k, _)| pdf_string::name(k) == s) {
                                                break s;
                                            }
                                            i += 1
                                        };
                                        dst.push((encode_name(&alias).into(), v));
                                        if let Some((_, a)) =
                                            renames.iter_mut().find(|(k, _)| *k == original)
                                        {
                                            *a = alias
                                        } else {
                                            renames.push((original, alias))
                                        }
                                    } else {
                                        dst.push((k, v))
                                    }
                                }
                                self.save_dict(cat, dst, &mut root, key);
                            }
                            self.save_dict(owner, root, &mut page, b"Resources");
                            for (old, new) in renames {
                                paint = qpdf_name(&paint, &old, &new, *left)?;
                            }
                        }
                        let mut bytes = vec![];
                        if !appearances_isolated {
                            bytes.extend_from_slice(b"q\n");
                        }
                        self.content(o, get(&page, b"Contents"), bodies, &mut bytes)
                            .ok_or(BAD)?;
                        if !appearances_isolated {
                            // Like TS flattening, restore the complete initial page
                            // state (including CTM and clip) before appearances.
                            bytes.extend_from_slice(b"\nQ\n");
                            appearances_isolated = true;
                        }
                        write!(
                            bytes,
                            "\nq {} 0 0 {} {} {} cm",
                            number(sx),
                            number(sy),
                            number(x - xmin * sx),
                            number(y - ymin * sy)
                        )
                        .unwrap();
                        if m.len() == 6 {
                            write!(bytes, " {} cm", [a, bm, c, d, e, f].map(number).join(" "))
                                .unwrap()
                        }
                        // Inlining a Form must retain its implicit BBox clip in
                        // form coordinates, after applying the appearance matrix.
                        write!(
                            bytes,
                            " {} {} {} {} re W n",
                            number(b(0, 0.)),
                            number(b(1, 0.)),
                            number(b(2, w.max(1.)) - b(0, 0.)),
                            number(b(3, h.max(1.)) - b(1, 0.))
                        )
                        .unwrap();
                        if bytes.len().saturating_add(paint.len()) > *left {
                            return Err(LARGE.into());
                        }
                        bytes.push(b'\n');
                        bytes.extend(paint);
                        bytes.extend_from_slice(b"\nQ\n");
                        self.replace(o, &mut page, &bytes, bodies, next, left, true)?;
                        continue;
                    }
                }
            }
            if keep.is_empty() {
                page.retain(|(k, _)| k.as_ref() != b"Annots")
            } else {
                set(&mut page, b"Annots", Value::Array(keep))
            }
            tree.insert(id, Some(Value::Dict(page)));
        }
        Ok(())
    }
}
