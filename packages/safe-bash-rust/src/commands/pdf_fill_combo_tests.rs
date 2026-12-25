use super::*;

#[test]
fn combo_options_follow_parents_and_keep_child_overrides() {
    for location in ["child", "parent", "override"] {
        for refresh in [false, true] {
            let options = "/Opt [[(CA)(California)] [(NY)(New York)] [(TX)(Texas)]]";
            let parent_options = match location {
                "parent" => options,
                "override" => "/Opt [(Parent fallback)]",
                _ => "",
            };
            let child_options = if location == "parent" { "" } else { options };
            let parent =
                format!("<< /T (address) /FT /Ch /Ff 131072 /Kids [2 0 R] {parent_options} >>");
            let child = format!(
                "<< /T (state) /Parent 1 0 R /Subtype /Widget /Rect [10 10 240 40] /DA (/Helvetica 12 Tf) /V ({}) /I [{}] {child_options} >>",
                if refresh { "NY" } else { "CA" },
                if refresh { 1 } else { 0 }
            );
            let mut objects = Objects::new(b"", &Default::default());
            let mut bodies = BTreeMap::from([
                ((1, 0), parent.into_bytes()),
                ((2, 0), child.into_bytes()),
                ((3, 0), b"q 0.5 g 1 1 5 5 re f Q".to_vec()),
            ]);
            let mut fill = Fill {
                objects: &mut objects,
                values: BTreeMap::new(),
                bodies: &mut bodies,
                next: 4,
                remaining: 65536,
                mode: None,
                font: None,
                default_da: String::new(),
                default_dr: None,
                rich_text: false,
                defer_appearances: false,
            };
            let (_, parent_before) = fill.resolve(&Value::Ref((1, 0))).unwrap();
            let (_, child_before) = fill.resolve(&Value::Ref((2, 0))).unwrap();
            if refresh {
                fill.field(
                    &mut Value::Ref((1, 0)),
                    &Attributes::default(),
                    &mut FieldEdit::Generate { force: true },
                    &mut BTreeSet::new(),
                    0,
                )
                .unwrap();
            } else {
                let mut cat = vec![(
                    b"AcroForm".as_slice().into(),
                    Value::Dict(vec![(
                        b"Fields".as_slice().into(),
                        Value::Array(vec![Value::Ref((1, 0))]),
                    )]),
                )];
                fill.fill(
                    &mut cat,
                    vec![("address.state".into(), Input::Text("NY".into()))],
                )
                .unwrap();
            }
            let (_, field) = fill.resolve(&Value::Ref((2, 0))).unwrap();
            assert_eq!(
                text(field.get(b"V").unwrap()).as_deref(),
                Some("NY"),
                "{location}, refresh={refresh}"
            );
            let Some(Value::Array(indices)) = field.get(b"I") else {
                panic!("missing I array")
            };
            assert_eq!(
                indices
                    .iter()
                    .map(|v| v.number().unwrap() as i32)
                    .collect::<Vec<_>>(),
                [1],
                "{location}, refresh={refresh}"
            );
            let Some(Value::Ref(id)) = field.get(b"AP").unwrap().get(b"N") else {
                panic!("missing appearance reference")
            };
            let appearance = String::from_utf8_lossy(&fill.bodies[id]);
            assert!(
                appearance.contains("(New York) Tj"),
                "{location}, refresh={refresh}: {appearance}"
            );
            for key in [b"Parent".as_slice(), b"T", b"Opt"] {
                let mut before = vec![];
                let mut after = vec![];
                if let Some(value) = child_before.get(key) {
                    encode(value, &mut before).unwrap();
                }
                if let Some(value) = field.get(key) {
                    encode(value, &mut after).unwrap();
                }
                assert_eq!(after, before);
            }
            let mut before = vec![];
            let mut after = vec![];
            encode(&parent_before, &mut before).unwrap();
            encode(&fill.resolve(&Value::Ref((1, 0))).unwrap().1, &mut after).unwrap();
            assert_eq!(after, before);
            assert_eq!(fill.bodies[&(3, 0)], b"q 0.5 g 1 1 5 5 re f Q");
        }
    }
}
