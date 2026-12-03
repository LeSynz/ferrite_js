import { describe, expect, test } from "vitest";
import { parse, serialize } from "../src/client/codec.js";
import { Float, ObjectId } from "../src/client/values.js";

const hex = "507f1f77bcf86cd799439011";

describe("serialize", () => {
	test("whole numbers are Ints and the others Floats", () => {
		expect(serialize([1, -7, 0, 1.5, -0.25, 1e-7, 1e21])).toBe("[1,-7,0,1.5,-0.25,1e-7,1e+21]");
		expect(serialize(2 ** 62)).toBe("4611686018427387904");
		// above an i64 a whole number can only be a Float
		expect(serialize(2 ** 63)).toBe("9223372036854776000.0");
	});

	test("a Float instance is a Float even when whole", () => {
		expect(serialize([new Float(1), new Float(-3), new Float(2.5), new Float(0)])).toBe("[1.0,-3.0,2.5,0.0]");
		expect(serialize(new Float(1e21))).toBe("1e+21");
		expect(serialize(new Float(-0))).toBe("-0.0");
		expect(serialize(-0)).toBe("-0.0");
	});

	test("a bigint is an Int and must fit an i64", () => {
		expect(serialize(9223372036854775807n)).toBe("9223372036854775807");
		expect(serialize(-9223372036854775808n)).toBe("-9223372036854775808");
		expect(() => serialize(9223372036854775808n)).toThrow(RangeError);
	});

	test("dates and ids", () => {
		expect(serialize(new Date(1700000000000))).toBe('{"$date":1700000000000}');
		expect(serialize(new Date(-1))).toBe('{"$date":-1}');
		expect(serialize({ _id: new ObjectId(hex) })).toBe(`{"_id":{"$oid":"${hex}"}}`);
		expect(() => serialize(new Date(Number.NaN))).toThrow(RangeError);
	});

	test("undefined fields are dropped and the rest is plain JSON", () => {
		expect(serialize({ a: undefined, b: null, c: "x\n\"y\"", d: [true, false], e: { f: undefined } })).toBe(
			'{"b":null,"c":"x\\n\\"y\\"","d":[true,false],"e":{}}',
		);
		expect(serialize([undefined])).toBe("[null]");
	});

	test("NaN and infinity are errors", () => {
		expect(() => serialize(Number.NaN)).toThrow(RangeError);
		expect(() => serialize({ a: [Infinity] })).toThrow(RangeError);
		expect(() => serialize(new Float(-Infinity))).toThrow(RangeError);
	});

	test("things with no form are errors", () => {
		expect(() => serialize(() => 1)).toThrow(TypeError);
		expect(() => serialize(Symbol("x"))).toThrow(TypeError);
		expect(() => serialize(new Map())).toThrow(TypeError);
		expect(() => serialize(Buffer.from("x"))).toThrow(TypeError);
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		expect(() => serialize(loop)).toThrow(RangeError);
	});

	test("a key called __proto__ is kept as a key", () => {
		const doc = JSON.parse('{"__proto__":{"a":1}}');
		expect(serialize(doc)).toBe('{"__proto__":{"a":1}}');
	});
});

describe("parse", () => {
	const ids = { $oid: hex };

	test("ints in the safe range are numbers", () => {
		expect(parse("[0,-1,9007199254740991,-9007199254740991,123456789012345]")).toEqual([
			0, -1, 9007199254740991, -9007199254740991, 123456789012345,
		]);
	});

	test("ints outside it are bigint, down to the last digit", () => {
		const text = "[9007199254740992,-9007199254740993,9223372036854775807,-9223372036854775808]";
		const want = [9007199254740992n, -9007199254740993n, 9223372036854775807n, -9223372036854775808n];
		expect(parse(text)).toEqual(want);
		expect(parse(text, true)).toEqual(want);
		expect(parse('{"ok":true,"n":9223372036854775807}')).toEqual({ ok: true, n: 9223372036854775807n });
	});

	test("an Int of 16 digits that fits stays a number", () => {
		expect(parse("[1000000000000000,9007199254740991]")).toEqual([1000000000000000, 9007199254740991]);
	});

	test("floats are numbers, with a long fraction too", () => {
		expect(parse("[1.0,2.5,-0.0,1e300,1.5e-7,0.30000000000000004,12345678901234567.5]")).toEqual([
			1, 2.5, -0, 1e300, 1.5e-7, 0.30000000000000004, 12345678901234567.5,
		]);
		expect(parse("[1234567890123456789e2]")).toEqual([1234567890123456789e2]);
	});

	test("digits inside strings are left alone", () => {
		expect(parse('{"a":"12345678901234567890","b":"x,12345678901234567890,y"}')).toEqual({
			a: "12345678901234567890",
			b: "x,12345678901234567890,y",
		});
		expect(parse('{"a":"12345678901234567890","b":12345678901234567890}', true)).toEqual({
			a: "12345678901234567890",
			b: 12345678901234567890n,
		});
	});

	test("tagFloats gives Float instances for floats only", () => {
		const out = parse('{"i":1,"f":1.0,"g":2.5,"e":1e3,"list":[3,4.0,{"x":-0.5}]}', true) as Record<string, unknown>;
		expect(out.i).toBe(1);
		expect(out.f).toBeInstanceOf(Float);
		expect((out.f as Float).value).toBe(1);
		expect((out.g as Float).value).toBe(2.5);
		expect((out.e as Float).value).toBe(1000);
		const list = out.list as unknown[];
		expect(list[0]).toBe(3);
		expect((list[1] as Float).value).toBe(4);
		expect(((list[2] as { x: Float }).x).value).toBe(-0.5);
	});

	test("ids and dates", () => {
		const out = parse(`{"ok":true,"id":${JSON.stringify(ids)},"at":{"$date":1700000000000},"list":[{"$oid":"${hex}"},{"$date":-5}]}`) as {
			id: ObjectId;
			at: Date;
			list: [ObjectId, Date];
		};
		expect(out.id).toBeInstanceOf(ObjectId);
		expect(out.id.hex).toBe(hex);
		expect(out.at).toEqual(new Date(1700000000000));
		expect(out.list[0].equals(new ObjectId(hex))).toBe(true);
		expect(out.list[1].getTime()).toBe(-5);
	});

	test("the same through the scanner", () => {
		const text = `{"id":{"$oid":"${hex}"},"at":{"$date":1700000000000},"n":9007199254740993}`;
		const out = parse(text, true) as { id: ObjectId; at: Date; n: bigint };
		expect(out.id.hex).toBe(hex);
		expect(out.at.getTime()).toBe(1700000000000);
		expect(out.n).toBe(9007199254740993n);
	});

	test("a document that only looks like an id or a date stays a document", () => {
		expect(parse(`{"a":{"$oid":"${hex}","x":1},"b":{"$date":"now"},"c":{"$oid":"nope"},"d":{"$date":1.5}}`)).toEqual({
			a: { $oid: hex, x: 1 },
			b: { $date: "now" },
			c: { $oid: "nope" },
			d: { $date: 1.5 },
		});
		expect(parse('{"$date":1.0}')).toEqual({ $date: 1 });
		expect(parse('{"$date":1.0}', true)).toEqual({ $date: new Float(1) });
	});

	test("a date beyond what Date can hold stays an Int", () => {
		expect(parse('{"$date":9007199254740993}')).toEqual({ $date: 9007199254740993n });
	});

	test("nested, with escapes and unicode", () => {
		const doc = { a: { b: [1, { c: "tab\t é 😀 \"q\" \\" }] }, "k\"ey": null };
		const text = JSON.stringify(doc);
		expect(parse(text)).toEqual(doc);
		expect(parse(text, true)).toEqual(doc);
	});

	test("a key called __proto__ stays an own key", () => {
		for (const tag of [false, true]) {
			const out = parse(`{"__proto__":{"$oid":"${hex}"},"x":1}`, tag) as Record<string, unknown>;
			expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
			expect(Object.keys(out)).toEqual(["__proto__", "x"]);
			expect(out["__proto__"]).toBeInstanceOf(ObjectId);
		}
	});

	test("garbage is a protocol error", () => {
		for (const bad of ["", "{", '{"a":}', "[1,]", '{"a":1} x', "nope", '{"a":"x']) {
			expect(() => parse(bad, true), bad).toThrow(/not JSON|bad string/);
			expect(() => parse(bad), bad).toThrow(/not JSON/);
		}
	});

	test("too deep is a protocol error, not a crash", () => {
		expect(() => parse("[".repeat(1000) + "]".repeat(1000), true)).toThrow(/nested too deep/);
	});
});

describe("round trip", () => {
	test("what is sent is what the server would send back", () => {
		const doc = {
			int: 5,
			big: 9007199254740993n,
			float: new Float(1),
			half: new Float(0.5),
			at: new Date(1700000000000),
			id: new ObjectId(hex),
			nested: { list: [1, new Float(2), "x", null, true] },
		};
		const back = parse(serialize(doc), true) as Record<string, unknown>;
		expect(back).toEqual(doc);
		expect(parse(serialize(doc))).toEqual({ ...doc, float: 1, half: 0.5, nested: { list: [1, 2, "x", null, true] } });
	});
});
