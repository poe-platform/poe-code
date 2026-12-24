use lua_rust::Runtime;

#[test]
fn exact_signed_64_bit_integer_arithmetic() {
    for (expression, expected) in [
        ("math.maxinteger", "9223372036854775807"),
        ("2147483647 + 1", "2147483648"),
        ("1 << 40", "1099511627776"),
        ("math.mininteger", "-9223372036854775808"),
        ("9223372036854775807 + 1", "-9223372036854775808"),
        ("9007199254740993 + 2", "9007199254740995"),
        ("0x7fffffffffffffff * 3", "9223372036854775805"),
        ("(-1) >> 1", "9223372036854775807"),
        ("1 << 63", "-9223372036854775808"),
        ("1 << 64", "0"),
        ("1 >> -40", "1099511627776"),
        ("math.mininteger // -1", "-9223372036854775808"),
        ("math.mininteger % -1", "0"),
        ("9007199254740993 // 3", "3002399751580331"),
        ("9007199254740993 % 2", "1"),
        ("~0", "-1"),
        ("9007199254740993 > 9007199254740992", "true"),
        ("9007199254740993 == 9007199254740992.0", "false"),
    ] {
        let result = Runtime::new(100_000)
            .run(format!("return tostring({expression})"), "integer64.lua")
            .unwrap();
        assert_eq!(result[0].text(), expected, "{expression}");
    }
}

#[test]
fn integer_values_stay_exact_across_runtime_operations() {
    for (source, expected) in [
        (
            "local a,b=9223372036854775807,2; return table.concat({a+1,a*b,a//b,a%b,-a,~a},',')",
            "-9223372036854775808,-2,4611686018427387903,1,-9223372036854775807,-9223372036854775808",
        ),
        (
            "local n=9007199254740993; local t={[n]='wide',[n-1]='neighbor'}; return t[n]..':'..t[n-1]..':'..tostring(t[9007199254740992.0])",
            "wide:neighbor:neighbor",
        ),
        (
            "local r={}; for i=9007199254740992,9007199254740994 do r[#r+1]=i end; for i=math.maxinteger,math.maxinteger do r[#r+1]=i end; for i=math.mininteger,math.mininteger,-1 do r[#r+1]=i end; return table.concat(r,',')",
            "9007199254740992,9007199254740993,9007199254740994,9223372036854775807,-9223372036854775808",
        ),
        (
            "local n=9007199254740993; return table.concat({math.tointeger(n),math.floor(n),math.ceil(n),math.abs(-n),math.fmod(n,2),math.min(n,n-1),math.max(n,n-1)},',')",
            "9007199254740993,9007199254740993,9007199254740993,9007199254740993,1,9007199254740992,9007199254740993",
        ),
        (
            "local n=9007199254740993; return string.format('%d:%x:%u',n,n,-1)..':'..string.unpack('j',string.pack('j',n))",
            "9007199254740993:20000000000001:18446744073709551615:9007199254740993",
        ),
        (
            "local n='9007199254740993'; return tostring(n & 3)..':'..tostring(~tonumber(n))",
            "1:-9007199254740994",
        ),
        (
            "return tostring(1 << math.mininteger)..':'..tostring(1 >> math.mininteger)..':'..tostring(math.tointeger(9223372036854775808.0))",
            "0:0:nil",
        ),
    ] {
        let result = Runtime::new(100_000).run(source, "integer64.lua").unwrap();
        assert_eq!(result[0].text(), expected, "{source}");
    }
}

#[test]
fn wide_integer_loops_still_exhaust_the_instruction_budget() {
    assert!(
        Runtime::new(1000)
            .run(
                "local n=math.maxinteger; while true do n=n+1 end",
                "integer64.lua"
            )
            .is_err()
    );
}
