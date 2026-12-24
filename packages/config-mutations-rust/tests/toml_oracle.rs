//! Recorded smol-toml 1.7.1 conformance: no reference SDK executes during tests.
use config_mutations_rust::{toml, value::Value};
use mcp_protocol_rust::{
    json::{self, Limits, Value as Json},
    numbers,
};
fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
fn s(s: &str) -> Json {
    Json::String(u(s))
}
fn wire(value: &Value) -> Json {
    let parts = match value {
        Value::String(v) => vec![s("string"), Json::String(v.clone())],
        Value::Bool(v) => vec![s("boolean"), Json::Bool(*v)],
        Value::Number(v) => vec![
            s("number"),
            s(&if *v == 0.0 && v.is_sign_negative() {
                "-0".into()
            } else {
                numbers::format(*v)
            }),
        ],
        Value::Date(v) => vec![
            s("date"),
            Json::Number(v.epoch_millis as f64),
            Json::String(v.to_iso_string()),
            Json::Bool(v.is_local()),
            Json::Bool(v.is_date()),
            Json::Bool(v.is_time()),
            Json::Bool(v.has_date && v.has_time),
        ],
        Value::Array(items) => vec![s("array"), Json::Array(items.iter().map(wire).collect())],
        Value::Object(items) => vec![
            s("object"),
            Json::Array(
                items
                    .iter()
                    .map(|(key, v)| Json::Array(vec![Json::String(key.clone()), wire(v)]))
                    .collect(),
            ),
        ],
        _ => panic!("Unexpected parsed value"),
    };
    Json::Array(parts)
}
#[test]
fn own_parser_and_serializer_match_recorded_values_temporals_and_diagnostics() {
    let Json::Array(cases) = json::parse(
        include_bytes!("fixtures/toml-oracle.json"),
        Limits::default(),
    )
    .unwrap() else {
        panic!()
    };
    let mut failures = vec![];
    for case in cases {
        let Json::Array(pair) = case else { panic!() };
        let [Json::String(source), expected] = pair.as_slice() else {
            panic!()
        };
        let actual = match toml::parse(source) {
            Ok(value) => Json::Object(vec![
                (u("value"), wire(&value)),
                (
                    u("serialized"),
                    Json::String(toml::stringify(&value).unwrap()),
                ),
            ]),
            Err(error) => Json::Object(vec![
                (u("error"), Json::String(error.message_utf16())),
                (u("line"), Json::Number(error.line as f64)),
                (u("column"), Json::Number(error.column as f64)),
                (u("codeblock"), Json::String(error.codeblock)),
            ]),
        };
        if &actual != expected {
            failures.push(format!(
                "{source:?}: {} != {}",
                json::stringify(&actual),
                json::stringify(expected)
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
