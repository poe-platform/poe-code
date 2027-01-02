use crate::value::Value;
use std::sync::OnceLock;

/// Color swatches are reference data for Vega's named schemes, not executable code.
pub fn lookup(name: &str) -> Result<(Vec<Value>, bool), String> {
    static PALETTES: OnceLock<Value> = OnceLock::new();
    let palettes = PALETTES.get_or_init(|| {
        mcp_protocol_rust::json::parse(include_bytes!("palettes.json"), Default::default())
            .expect("valid palette data")
    });
    let value = palettes
        .get(&name.to_ascii_lowercase())
        .ok_or_else(|| format!("Unknown color scheme: {name}"))?;
    let Some(Value::Array(colors)) = value.get("colors") else {
        return Err("Invalid palette data".into());
    };
    Ok((
        colors.clone(),
        value.get("continuous") == Some(&Value::Bool(true)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        scale::Scale,
        value::{object, string, text},
    };
    #[test]
    fn every_continuous_palette_matches_recorded_reference_colors() {
        let reference = mcp_protocol_rust::json::parse(
            include_bytes!("palettes.reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Object(palettes) = reference else {
            panic!()
        };
        for (name, samples) in palettes {
            let name = String::from_utf16_lossy(&name);
            let (colors, continuous) = lookup(&name).unwrap();
            assert!(continuous);
            let spec = object([
                (
                    "domain".into(),
                    Value::Array(vec![Value::Number(0.), Value::Number(1.)]),
                ),
                ("range".into(), Value::Array(colors)),
                ("scheme".into(), string(&name)),
            ]);
            let scale = Scale::new(&spec).unwrap();
            let Value::Array(samples) = samples else {
                panic!()
            };
            for (t, expected) in [0., 0.1, 0.25, 0.5, 0.75, 0.9, 1.].into_iter().zip(samples) {
                assert_eq!(
                    scale
                        .map(
                            &crate::expression::RuntimeValue::Number(t),
                            &mut crate::Budget::new(100000, 10000)
                        )
                        .unwrap()
                        .text(),
                    text(&expected),
                    "{name}({t})"
                );
            }
        }
        let (colors, continuous) = lookup("category20").unwrap();
        assert!(!continuous);
        assert_eq!(colors.len(), 20);
    }
}
