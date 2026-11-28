use document_ast_rust::cooperate::block_on;

#[test]
fn writes_structured_scripts_fractions_and_radicals_with_xml_escaping() {
    let xml = block_on(docx_ast_rust::math::write(
        r"\frac{x_i^2}{\sqrt{α}} < 2 \& 3",
        false,
    ))
    .unwrap();
    for marker in ["<m:f>", "<m:sSubSup>", "<m:rad>", "α", "&lt;", "&amp;"] {
        assert!(xml.contains(marker), "missing {marker}: {xml}");
    }
    assert!(!xml.contains("<m:oMathPara>"));
}

#[test]
fn rejects_incomplete_unsupported_and_excessively_nested_tex() {
    for source in [
        "{x",
        "x}",
        "x_",
        "x__1",
        r"\unknown",
        r"\frac{x}",
        &format!("{}x{}", "{".repeat(70), "}".repeat(70)),
    ] {
        assert!(
            block_on(docx_ast_rust::math::write(source, false)).is_err(),
            "{source}"
        );
    }
}

#[test]
fn sum_scripts_preserve_limits_and_operand() {
    let xml = block_on(docx_ast_rust::math::write(r"\sum_{i=1}^n i", true)).unwrap();
    assert!(xml.starts_with("<m:oMathPara><m:oMath><m:nary>"));
    assert!(xml.contains(
        "<m:sub><m:r><m:t>i</m:t></m:r><m:r><m:t>=</m:t></m:r><m:r><m:t>1</m:t></m:r></m:sub>"
    ));
    assert!(xml.contains("<m:sup><m:r><m:t>n</m:t></m:r></m:sup>"));
    assert!(xml.contains("<m:e><m:r><m:t>i</m:t></m:r></m:e>"));
}
