use lua_rust::{Runtime, Value};

fn text(source: &str) -> String {
    let values = Runtime::new(100_000).run(source, "numbers.lua").unwrap();
    assert_eq!(values.len(), 1);
    values[0].text()
}

#[test]
fn integer_and_float_arithmetic_keep_their_types() {
    assert_eq!(
        text(
            "local a,b=2147483647,2; return table.concat({a+1,a*b,math.type(1.0),7//2,7//2.0,'2'+1,7^2},',')"
        ),
        "2147483648,4294967294,float,3,3.0,3.0,49.0"
    );
    assert_eq!(
        text("local a=-1; return table.concat({a>>1,a<<31,a>>32,1<<-2147483648},',')"),
        "9223372036854775807,-2147483648,4294967295,0"
    );
}

#[test]
fn numeric_tokens_and_strings_share_lua_parsing() {
    assert_eq!(
        text(
            "return table.concat({0xffffffff,0x1.8p2,tonumber('2147483648'),tonumber(' -0X.8p+2 '),math.type(tonumber('1.0')),tostring(tonumber('inf'))},',')"
        ),
        "4294967295,6.0,2147483648,-2.0,float,nil"
    );
}

#[test]
fn numeric_rendering_matches_fourteen_digit_javascript_rounding() {
    assert_eq!(
        text(
            "return table.concat({1.0,1e20,1e21,1e-6,1e-7,10000000000000.5,-10000000000000.5,-0.0},',')"
        ),
        "1.0,100000000000000000000.0,1e+21,0.000001,1e-7,10000000000001.0,-10000000000001.0,0.0"
    );
}

#[test]
fn equal_integer_float_keys_update_the_same_entry() {
    assert_eq!(
        text(
            "local t={[1]='a',[1.0]='b'}; local k=next(t); return t[1]..':'..math.type(k)..':'..tostring(rawequal(1,1.0))"
        ),
        "b:integer:true"
    );
}

#[test]
fn loops_preserve_integer_and_float_control_values() {
    assert_eq!(
        text(
            "local r={} for i=1,2 do r[#r+1]=i..':'..math.type(i) end for i=1.0,2 do r[#r+1]=i..':'..math.type(i) end for i=3,1.2,-1 do r[#r+1]=i end return table.concat(r,',')"
        ),
        "1:integer,2:integer,1.0:float,2.0:float,3,2"
    );
}

#[test]
fn integer_operations_reject_fractional_and_out_of_range_operands() {
    for source in [
        "return 1&1.5",
        "return 1<<9223372036854775808.0",
        "local a=1; return a//0",
        "local a=1; return a%0",
    ] {
        assert!(
            Runtime::new(100_000).run(source, "numbers.lua").is_err(),
            "{source}"
        );
    }
    assert_eq!(
        Runtime::new(100_000)
            .run("return math.tointeger(9223372036854775808.0)", "numbers.lua")
            .unwrap(),
        vec![Value::Nil]
    );
}

#[test]
fn radix_conversion_preserves_partial_digits_and_leading_zero_behavior() {
    assert_eq!(
        text(
            "return table.concat({tostring(tonumber('12z',10)),tostring(tonumber('102',2)),tostring(tonumber('000z',10)),tostring(tonumber('0x10',16)),tostring(tonumber('-00012z',10))},',')"
        ),
        "12,2,nil,nil,-12"
    );
}

#[test]
fn radix_conversion_preserves_exact_values_before_wrapping() {
    assert_eq!(
        text(
            "return table.concat({tonumber('4294967295',10),tonumber('9007199254740993',10),tonumber('9007199254740995',10),tonumber('18446744073709551617',10),tonumber(string.rep('9',400),10)},',')"
        ),
        "4294967295,9007199254740993,9007199254740995,1,-1"
    );
}

#[test]
fn explicit_radix_requires_a_string_and_accepts_numeric_string_bases() {
    assert!(
        Runtime::new(100_000)
            .run("return tonumber(12,10)", "radix.lua")
            .is_err()
    );
    assert_eq!(
        Runtime::new(100_000)
            .run("return tonumber('11','2')", "radix.lua")
            .unwrap(),
        vec![Value::Integer(3)]
    );
}

#[test]
fn radix_conversion_keeps_exact_wide_values_in_nondecimal_bases() {
    for (digits, base) in [("20000000000001",16),("100000000000000000000000000000000000000000000000000001",2),("80000000001",32),("2gosa7pa2gx",36)] {
        assert_eq!(text(&format!("return tostring(tonumber('{digits}',{base}))")), "9007199254740993");
    }
}

#[test]
fn explicit_radix_errors_keep_reference_messages_without_source_locations() {
    for (source, expected) in [
        ("return tonumber(12,10)", "Expected Lua string"),
        ("return tonumber('1',1)", "base out of range"),
        (
            "return tonumber('1',2.5)",
            "Number has no integer representation",
        ),
        ("return tonumber('1',false)", "Expected Lua number"),
    ] {
        assert_eq!(
            Runtime::new(100_000)
                .run(source, "radix.lua")
                .unwrap_err()
                .to_string(),
            expected
        );
    }
}
