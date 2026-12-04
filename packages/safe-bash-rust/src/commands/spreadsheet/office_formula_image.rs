// IMAGE contract: Microsoft IMAGE documentation and Univer a7479314's
// argument broadcasting (Apache-2.0, LICENSE.Univer). Image loading is a viewer
// concern; calculation never performs network requests or decodes image bytes.
use super::{Calculation, Coord, Expr, Value};
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq)]
pub struct FormulaImage {
    pub source: String,
    pub(in crate::commands::spreadsheet) identity: Option<[u8; 32]>,
    pub(in crate::commands::spreadsheet) resolved: Option<Arc<str>>,
    pub decorative: bool,
    pub alt_text: String,
    pub sizing: u8,
    pub height: Option<f64>,
    pub width: Option<f64>,
}

impl FormulaImage {
    /// Stable exact-value identity, retained when XLSX embeds a host resource.
    pub fn record_key(&self) -> [u8; 32] {
        self.identity.unwrap_or_else(|| crate::commands::archive::sha256_bytes(self.source.as_bytes()))
    }
    pub(in crate::commands::spreadsheet) fn read_identity(value: &str) -> Result<[u8; 32], String> {
        if value.len() != 44 { return Err("Invalid image record identity".into()); }
        crate::commands::archive::base64_decode(value)
            .ok().and_then(|bytes| bytes.try_into().ok())
            .ok_or_else(|| "Invalid image record identity".into())
    }

    /// An opaque host-owned resource. The engine never fetches it or treats it
    /// as a filesystem path. JSON retains this identity after hydration.
    pub fn from_resource(id: &str, alt_text: &str) -> Result<Self, String> {
        if id.is_empty() || id.len() > 4096 || id.chars().any(char::is_control) {
            return Err("Invalid cell image resource identifier".into());
        }
        Ok(Self {
            source: format!("resource:{id}"), resolved: None, identity: None,
            alt_text: alt_text.into(), decorative: false,
            sizing: 0, height: None, width: None,
        })
    }
    pub fn resource_id(&self) -> Option<&str> {
        self.source.strip_prefix("resource:")
    }
    /// Renderable URL, absent while a host-owned resource is unavailable.
    pub fn source_url(&self) -> Option<&str> {
        if self.resource_id().is_some() { self.resolved.as_deref() }
        else { Some(&self.source) }
    }

    /// Embedded raster payload, without decoding or allocating its image bytes.
    pub fn embedded(&self) -> Option<(&str, &str)> {
        let (kind, encoded) = self.source_url()?.strip_prefix("data:")?.split_once(";base64,")?;
        matches!(
            kind,
            "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp"
        )
        .then_some((kind, encoded))
    }
}

impl Calculation<'_> {
    pub(super) fn image(&mut self, args: &[Expr], pos: Coord, depth: usize) -> Option<Value> {
        if !(1..=5).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let mut values = Vec::with_capacity(5);
        let mut shape = (1usize, 1usize);
        let mut array = false;
        for index in 0..5 {
            let value = match args.get(index) {
                Some(arg) => self.eval(arg, pos, depth + 1, true)?,
                None => Value::Omitted,
            };
            array |= matches!(value, Value::Matrix(..) | Value::Range(..));
            let rows = self.matrix(value, depth + 1)?;
            shape.0 = shape.0.max(rows.len());
            shape.1 = shape.1.max(rows.first()?.len());
            values.push(rows);
        }
        self.work = self.work.checked_sub(
            shape
                .0
                .checked_mul(shape.1)?
                .checked_mul(64)?
                .checked_add(shape.0.checked_mul(24)?)?,
        )?;
        let mut output = Vec::with_capacity(shape.0);
        for row in 0..shape.0 {
            let mut cells = Vec::with_capacity(shape.1);
            for column in 0..shape.1 {
                self.tick(depth)?;
                let item = |index: usize| {
                    values[index]
                        .get(if values[index].len() == 1 { 0 } else { row })
                        .and_then(|r| r.get(if r.len() == 1 { 0 } else { column }))
                        .unwrap_or(&Value::Error("#N/A"))
                };
                cells.push(image(
                    [item(0), item(1), item(2), item(3), item(4)],
                    &mut self.work,
                )?);
            }
            output.push(cells);
        }
        Some(if array {
            Value::Matrix(output, Default::default())
        } else {
            output.pop()?.pop()?
        })
    }
}

fn image(values: [&Value; 5], work: &mut usize) -> Option<Value> {
    for value in values {
        if let Value::Error(e) | Value::LiteralError(e) = value {
            return Some(Value::Error(e));
        }
    }
    let error = Some(Value::Error("#VALUE!"));
    let (Value::Text(source) | Value::UninternedText(source)) = values[0] else {
        return error;
    };
    // Only explicit HTTPS image sources. No relative URLs, credentials, data
    // URLs, script URLs or whitespace URL repair by the browser.
    *work = work.checked_sub(source.len())?;
    let Some(rest) = source
        .get(..8)
        .filter(|s| s.eq_ignore_ascii_case("https://"))
        .and_then(|_| source.get(8..))
    else {
        return error;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty()
        || authority.contains('@')
        || source
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\\' | '<' | '>' | '"'))
    {
        return error;
    }
    let alt = match values[1] {
        Value::Blank | Value::Empty | Value::Omitted => "",
        Value::Text(s) | Value::UninternedText(s) => s,
        _ => return error,
    };
    let Some(sizing) = values[2]
        .numeric()
        .filter(|n| n.is_finite() && (0. ..=3.).contains(n))
    else {
        return error;
    };
    let sizing = sizing.trunc() as u8;
    let mut sizes = [None, None];
    for (size, value) in sizes.iter_mut().zip(&values[3..]) {
        if matches!(value, Value::Blank | Value::Empty | Value::Omitted) {
            continue;
        }
        if sizing != 3 {
            return error;
        }
        let Some(n) = value.numeric().filter(|n| n.is_finite() && *n >= 1.) else {
            return error;
        };
        *size = Some(n.ceil());
    }
    if sizing == 3 && sizes == [None, None] {
        return error;
    }
    *work = work.checked_sub(source.len().checked_add(alt.len())?.checked_add(128)?)?;
    Some(Value::Image(Arc::new(FormulaImage {
        source: source.clone(),
        identity: None,
        resolved: None,
        decorative: false,
        alt_text: alt.to_owned(),
        sizing,
        height: sizes[0],
        width: sizes[1],
    })))
}
