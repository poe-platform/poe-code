// Type3 glyph programs share the page interpreter, resource budgets and graphics frames.
use super::{Matrix, Objects, Value};
use std::collections::BTreeMap;

pub(in super::super) struct Font {
    pub matrix: Matrix,
    pub glyphs: BTreeMap<u16, super::super::ObjectId>,
    pub resources: Option<Value<'static>>,
}

impl Font {
    pub(super) fn read<'a>(dict: &Value<'a>, objects: &mut Objects<'a>) -> Option<Self> {
        let Value::Array(values) = objects.resolve(dict.get(b"FontMatrix")?)? else {
            return None;
        };
        if values.len() != 6 {
            return None;
        }
        let mut matrix = [0.; 6];
        for (out, value) in matrix.iter_mut().zip(values) {
            *out = objects.resolve(&value)?.number()?;
            if !out.is_finite() {
                return None;
            }
        }
        let procedures = objects.resolve(dict.get(b"CharProcs")?)?;
        let encoding = objects.resolve(dict.get(b"Encoding")?)?;
        // A bounded explicit Differences encoding does not guess missing glyph names.
        let Value::Array(differences) = objects.resolve(encoding.get(b"Differences")?)? else {
            return None;
        };
        let mut glyphs = BTreeMap::new();
        let mut code = 0u16;
        for value in differences {
            if let Some(n) = value.number() {
                if !(0. ..=255.).contains(&n) || n.fract() != 0. {
                    return None;
                }
                code = n as u16;
            } else {
                if code > 255 {
                    return None;
                }
                let name = value.word()?.strip_prefix(b"/")?;
                if let Some(procedure) = procedures.get(name) {
                    objects.tokens.consume(1)?;
                    glyphs.insert(code, procedure.reference()?);
                }
                code += 1;
            }
        }
        let resources = match dict.get(b"Resources") {
            Some(value) => Some(objects.resolve(value)?.into_owned()),
            None => None,
        };
        Some(Self {
            matrix,
            glyphs,
            resources,
        })
    }
}

// Do not silently accept paint operators the native renderer cannot execute.
// Apply this to nested forms as well as the CharProc itself.
pub(super) fn operator(op: &[u8], args: &[Value<'_>], charproc: bool) -> Option<()> {
    let count = match op {
        b"d0" if charproc => 2,
        b"d1" if charproc => 6,
        b"q" | b"Q" | b"h" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"S" | b"s"
        | b"n" | b"W" | b"W*" | b"BT" | b"ET" | b"T*" => 0,
        b"w" | b"J" | b"j" | b"M" | b"g" | b"G" | b"Tr" | b"TL" | b"Ts" | b"Tz" | b"Tc" | b"Tw" => {
            1
        }
        b"m" | b"l" | b"Td" | b"TD" => 2,
        b"rg" | b"RG" => 3,
        b"re" | b"v" | b"y" | b"k" | b"K" => 4,
        b"c" | b"cm" | b"Tm" => 6,
        b"cs" | b"CS" => {
            return (args.len() == 1
                && matches!(
                    args[0].word(),
                    Some(b"/DeviceGray" | b"/DeviceRGB" | b"/DeviceCMYK")
                ))
            .then_some(());
        }
        b"sc" | b"SC" | b"scn" | b"SCN" => {
            if !matches!(args.len(), 1 | 3 | 4) {
                return None;
            }
            args.len()
        }
        b"Do" | b"gs" | b"sh" => {
            return (args.len() == 1 && args[0].word()?.starts_with(b"/")).then_some(());
        }
        b"Tf" | b"d" => return (args.len() == 2).then_some(()),
        b"Tj" | b"TJ" | b"'" => return (args.len() == 1).then_some(()),
        b"\"" => return (args.len() == 3).then_some(()),
        b"BI" => return args.is_empty().then_some(()),
        _ => return None,
    };
    (args.len() == count
        && args
            .iter()
            .all(|value| value.number().is_some_and(f64::is_finite)))
    .then_some(())
}
