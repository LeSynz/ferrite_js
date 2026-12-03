import { describe, expect, it } from "vitest";
import { serialize } from "../../src/client/codec.js";
import { FerriteError } from "../../src/client/errors.js";
import { Float, ObjectId } from "../../src/client/values.js";
import { schema, t, ValidationError, type Issue } from "../../src/schema/index.js";

function issuesOf(run: () => unknown): Issue[] {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(ValidationError);
		return (error as ValidationError).issues;
	}
	throw new Error("did not throw");
}

const messages = (run: () => unknown) => issuesOf(run).map((issue) => issue.message);

describe("strings", () => {
	it("accepts strings and rejects the rest", () => {
		expect(t.string().parse("a")).toBe("a");
		expect(messages(() => t.string().parse(1))).toEqual(["expected string, got number"]);
		expect(messages(() => t.string().parse(null))).toEqual(["expected string, got null"]);
		expect(messages(() => t.string().parse([]))).toEqual(["expected string, got array"]);
	});

	it("checks min, max and length on the transformed value", () => {
		expect(t.string().min(2).parse("ab")).toBe("ab");
		expect(messages(() => t.string().min(2).parse("a"))).toEqual(["must be at least 2 characters"]);
		expect(messages(() => t.string().min(1).parse(""))).toEqual(["must be at least 1 character"]);
		expect(messages(() => t.string().max(2).parse("abc"))).toEqual(["must be at most 2 characters"]);
		expect(t.string().length(3).parse("abc")).toBe("abc");
		expect(messages(() => t.string().length(3).parse("ab"))).toEqual(["must be exactly 3 characters"]);
		expect(messages(() => t.string().trim().min(2).parse("  a  "))).toEqual(["must be at least 2 characters"]);
	});

	it("trims, lowercases and uppercases", () => {
		expect(t.string().trim().parse("  hi \n")).toBe("hi");
		expect(t.string().lowercase().parse("HeLLo")).toBe("hello");
		expect(t.string().uppercase().parse("HeLLo")).toBe("HELLO");
		expect(t.string().trim().lowercase().parse("  A@B.C ")).toBe("a@b.c");
	});

	it("matches a regex, also when it has the g flag, with a custom message", () => {
		const slug = t.string().regex(/^[a-z-]+$/g, "must be a slug");
		expect(slug.parse("a-b")).toBe("a-b");
		expect(slug.parse("a-b")).toBe("a-b");
		expect(messages(() => slug.parse("A"))).toEqual(["must be a slug"]);
		expect(messages(() => t.string().regex(/^a/).parse("b"))).toEqual(["must match /^a/"]);
	});

	it("reports every failed rule", () => {
		const s = t.string().min(5).regex(/^\d+$/);
		expect(messages(() => s.parse("ab"))).toEqual(["must be at least 5 characters", "must match /^\\d+$/"]);
	});
});

describe("numbers", () => {
	it("accepts safe integers for int", () => {
		expect(t.int().parse(5)).toBe(5);
		expect(Object.is(t.int().parse(-0), 0)).toBe(true);
		expect(t.int().parse(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
		expect(t.int().parse(Number.MIN_SAFE_INTEGER)).toBe(Number.MIN_SAFE_INTEGER);
	});

	it("turns -0 into 0 for int, so it is not written as a float, and keeps it for float", () => {
		const s = schema({ n: t.int(), f: t.float(), list: t.array(t.int()) });
		const parsed = s.parse({ n: -0, f: -0, list: [-0] });
		expect(Object.is(parsed.n, 0)).toBe(true);
		expect(Object.is(parsed.list[0], 0)).toBe(true);
		expect(Object.is(parsed.f, -0)).toBe(true);
		expect(serialize(s.encode(parsed))).toBe('{"n":0,"f":-0.0,"list":[0]}');
		expect(Object.is(schema({ n: t.int() }).parsePartial({ n: -0 }).n, 0)).toBe(true);
	});

	it("rejects fractions, NaN, infinity, unsafe integers and other types for int", () => {
		expect(messages(() => t.int().parse(1.5))).toEqual(["expected an integer, got number"]);
		expect(messages(() => t.int().parse(Number.NaN))).toEqual(["expected an integer, got number"]);
		expect(messages(() => t.int().parse(Infinity))).toEqual(["expected an integer, got number"]);
		expect(messages(() => t.int().parse(2 ** 53))).toEqual(["must be a safe integer, use t.bigint() beyond 2^53"]);
		expect(messages(() => t.int().parse(10n))).toEqual(["expected an integer, got bigint"]);
		expect(messages(() => t.int().parse("1"))).toEqual(["expected an integer, got string"]);
	});

	it("checks int min and max", () => {
		const age = t.int().min(0).max(150);
		expect(age.parse(0)).toBe(0);
		expect(age.parse(150)).toBe(150);
		expect(messages(() => age.parse(-1))).toEqual(["must be at least 0"]);
		expect(messages(() => age.parse(151))).toEqual(["must be at most 150"]);
	});

	it("accepts finite numbers for float", () => {
		expect(t.float().parse(1.5)).toBe(1.5);
		expect(t.float().parse(2)).toBe(2);
		expect(messages(() => t.float().parse(Number.NaN))).toEqual(["must be a finite number"]);
		expect(messages(() => t.float().parse(-Infinity))).toEqual(["must be a finite number"]);
		expect(messages(() => t.float().parse("1"))).toEqual(["expected a number, got string"]);
		expect(messages(() => t.float().min(1).parse(0.5))).toEqual(["must be at least 1"]);
		expect(messages(() => t.float().max(1).parse(1.5))).toEqual(["must be at most 1"]);
	});

	it("accepts bigint within i64 only", () => {
		const big = t.bigint();
		expect(big.parse(2n ** 53n)).toBe(2n ** 53n);
		expect(big.parse(-(2n ** 63n))).toBe(-(2n ** 63n));
		expect(big.parse(2n ** 63n - 1n)).toBe(2n ** 63n - 1n);
		expect(messages(() => big.parse(2n ** 63n))).toEqual(["must fit in a 64-bit integer"]);
		expect(messages(() => big.parse(-(2n ** 63n) - 1n))).toEqual(["must fit in a 64-bit integer"]);
		expect(messages(() => big.parse(5))).toEqual(["expected a bigint, got number"]);
		expect(big.min(0n).max(10n).parse(10n)).toBe(10n);
		expect(messages(() => big.min(0n).parse(-1n))).toEqual(["must be at least 0"]);
		expect(messages(() => big.max(0n).parse(1n))).toEqual(["must be at most 0"]);
	});
});

describe("other scalars", () => {
	it("checks booleans", () => {
		expect(t.boolean().parse(false)).toBe(false);
		expect(messages(() => t.boolean().parse(0))).toEqual(["expected a boolean, got number"]);
	});

	it("checks dates, valid ones only, with min and max", () => {
		const day = new Date("2024-01-02T00:00:00.000Z");
		expect(t.date().parse(day)).toBe(day);
		expect(messages(() => t.date().parse("2024-01-02"))).toEqual(["expected a date, got string"]);
		expect(messages(() => t.date().parse(0))).toEqual(["expected a date, got number"]);
		expect(messages(() => t.date().parse(new Date("nope")))).toEqual(["must be a valid date"]);
		const range = t.date().min(new Date("2024-01-01T00:00:00.000Z")).max(new Date("2024-12-31T00:00:00.000Z"));
		expect(range.parse(day)).toBe(day);
		expect(messages(() => range.parse(new Date("2023-01-01")))).toEqual(["must be on or after 2024-01-01T00:00:00.000Z"]);
		expect(messages(() => range.parse(new Date("2025-01-01")))).toEqual(["must be on or before 2024-12-31T00:00:00.000Z"]);
	});

	it("checks ObjectIds", () => {
		const id = new ObjectId("0123456789abcdef01234567");
		expect(t.objectId().parse(id)).toBe(id);
		expect(messages(() => t.objectId().parse("0123456789abcdef01234567"))).toEqual(["expected an ObjectId, got string"]);
	});

	it("checks enums and literals", () => {
		const role = t.enum(["admin", "member"]);
		expect(role.parse("admin")).toBe("admin");
		expect(messages(() => role.parse("root"))).toEqual(['expected "admin" | "member", got string']);
		expect(t.enum([1, 2]).parse(2)).toBe(2);
		expect(() => t.enum([])).toThrow(TypeError);
		expect(t.literal("on").parse("on")).toBe("on");
		expect(messages(() => t.literal("on").parse("off"))).toEqual(['expected "on", got string']);
		expect(t.literal(5n).parse(5n)).toBe(5n);
		expect(messages(() => t.literal(5n).parse(5))).toEqual(["expected 5n, got number"]);
		expect(t.literal(true).parse(true)).toBe(true);
	});

	it("accepts anything defined for any, but not functions", () => {
		const x = t.any();
		expect(x.parse(null)).toBe(null);
		expect(x.parse({ a: [1] })).toEqual({ a: [1] });
		expect(messages(() => x.parse(undefined))).toEqual(["required"]);
		expect(messages(() => x.parse(() => 1))).toEqual(["expected a plain value, got function"]);
	});
});

describe("optional, nullable and default", () => {
	it("requires a value unless optional", () => {
		expect(messages(() => t.string().parse(undefined))).toEqual(["required"]);
		expect(t.string().optional().parse(undefined)).toBeUndefined();
	});

	it("keeps optional and nullable apart", () => {
		expect(messages(() => t.string().optional().parse(null))).toEqual(["expected string, got null"]);
		expect(messages(() => t.string().nullable().parse(undefined))).toEqual(["required"]);
		expect(t.string().nullable().parse(null)).toBeNull();
		expect(t.string().nullable().optional().parse(null)).toBeNull();
		expect(t.string().nullable().optional().parse(undefined)).toBeUndefined();
	});

	it("does not run rules on null", () => {
		expect(t.string().min(5).nullable().parse(null)).toBeNull();
	});

	it("uses the default for undefined only", () => {
		const s = schema({ n: t.int().default(7), s: t.string().default("x").nullable() });
		expect(s.parse({})).toEqual({ n: 7, s: "x" });
		expect(s.parse({ n: 0, s: null })).toEqual({ n: 0, s: null });
	});

	it("calls a default function again for each parse", () => {
		let calls = 0;
		const s = schema({ n: t.int().default(() => ++calls) });
		expect(s.parse({}).n).toBe(1);
		expect(s.parse({}).n).toBe(2);
		expect(s.parse({ n: 9 }).n).toBe(9);
		expect(calls).toBe(2);
	});

	it("does not share an array, object or date default between documents", () => {
		const s = schema({
			list: t.array(t.string()).default([]),
			nested: t.object({ a: t.int().default(1) }).default({}),
			when: t.date().default(new Date(0)),
		});
		const a = s.parse({});
		const b = s.parse({});
		expect(a).toEqual({ list: [], nested: { a: 1 }, when: new Date(0) });
		expect(a.list).not.toBe(b.list);
		expect(a.nested).not.toBe(b.nested);
		expect(a.when).not.toBe(b.when);
	});

	it("hands out a copy of an object, array or date default on each parse, at any depth", () => {
		const s = schema({
			cfg: t.any().default({ list: [1], inner: { n: 1 } }),
			rows: t.array(t.any()).default([{ tags: [] }]),
			when: t.date().default(new Date(0)),
			id: t.objectId().default(new ObjectId("0123456789abcdef01234567")),
			ids: t.array(t.objectId()).default([new ObjectId("0123456789abcdef01234567")]),
			f: t.any().default(new Float(1)),
		});
		const a = s.parse({});
		(a.cfg as { list: number[]; inner: { n: number } }).list.push(2);
		(a.cfg as { inner: { n: number } }).inner.n = 9;
		(a.rows[0] as { tags: string[] }).tags.push("x");
		a.when.setTime(5);
		const b = s.parse({});
		expect(b.cfg).toEqual({ list: [1], inner: { n: 1 } });
		expect(b.rows).toEqual([{ tags: [] }]);
		expect(b.when).toEqual(new Date(0));
		// an ObjectId or Float is immutable and stays what it is
		expect(b.id).toBeInstanceOf(ObjectId);
		expect(b.id.hex).toBe("0123456789abcdef01234567");
		expect(b.ids[0]).toBeInstanceOf(ObjectId);
		expect(b.f).toBeInstanceOf(Float);
	});

	it("checks the default like any value", () => {
		const s = schema({ name: t.string().uppercase().default("ada") });
		expect(s.parse({}).name).toBe("ADA");
		const bad = schema({ n: t.int().min(5).default(1) });
		expect(issuesOf(() => bad.parse({}))).toEqual([{ path: "n", message: "must be at least 5" }]);
	});

	it("applies a default on an optional field", () => {
		expect(schema({ n: t.int().optional().default(3) }).parse({})).toEqual({ n: 3 });
		expect(schema({ n: t.int().default(3).optional() }).parse({})).toEqual({ n: 3 });
	});

	it("treats an explicit undefined as absent and leaves the key out", () => {
		const s = schema({ a: t.int().optional(), b: t.int().default(1) });
		const out = s.parse({ a: undefined, b: undefined });
		expect(out).toEqual({ b: 1 });
		expect("a" in out).toBe(false);
	});
});

describe("validate and builders being immutable", () => {
	it("runs custom validators with their message", () => {
		const even = t.int().validate((n) => n % 2 === 0, "must be even");
		expect(even.parse(2)).toBe(2);
		expect(messages(() => even.parse(3))).toEqual(["must be even"]);
	});

	it("runs all validators and sees the transformed value", () => {
		const s = t
			.string()
			.trim()
			.validate((v) => v.length > 1, "too short")
			.validate((v) => v === "ab", "not ab");
		expect(s.parse(" ab ")).toBe("ab");
		expect(messages(() => s.parse(" a "))).toEqual(["too short", "not ab"]);
	});

	it("skips validators when the type is already wrong", () => {
		let ran = false;
		const s = t.int().validate(() => ((ran = true), false), "nope");
		expect(messages(() => s.parse("x"))).toEqual(["expected an integer, got string"]);
		expect(ran).toBe(false);
	});

	it("does not change a builder when chaining", () => {
		const base = t.string();
		const long = base.min(10);
		const shouting = base.uppercase();
		expect(base.parse("a")).toBe("a");
		expect(shouting.parse("a")).toBe("A");
		expect(messages(() => long.parse("a"))).toEqual(["must be at least 10 characters"]);
		const optional = base.optional();
		expect(optional.parse(undefined)).toBeUndefined();
		expect(messages(() => base.parse(undefined))).toEqual(["required"]);
	});
});

describe("arrays", () => {
	it("checks each element and reports its position", () => {
		const a = t.array(t.int());
		expect(a.parse([1, 2])).toEqual([1, 2]);
		expect(a.parse([])).toEqual([]);
		expect(issuesOf(() => a.parse([1, "x", 2.5]))).toEqual([
			{ path: "1", message: "expected an integer, got string" },
			{ path: "2", message: "expected an integer, got number" },
		]);
		expect(messages(() => a.parse("x"))).toEqual(["expected an array, got string"]);
	});

	it("checks min and max length", () => {
		const a = t.array(t.string()).min(1).max(2);
		expect(messages(() => a.parse([]))).toEqual(["must have at least 1 item"]);
		expect(messages(() => a.parse(["a", "b", "c"]))).toEqual(["must have at most 2 items"]);
	});

	it("applies element transforms and defaults, and builds a new array", () => {
		const input = ["  A ", "B"];
		const out = t.array(t.string().trim().lowercase()).parse(input);
		expect(out).toEqual(["a", "b"]);
		expect(out).not.toBe(input);
	});

	it("rejects a missing element of a sparse array", () => {
		// eslint-disable-next-line no-sparse-arrays
		expect(messages(() => t.array(t.int()).parse([1, , 3]))).toEqual(["required"]);
	});

	it("allows nullable elements", () => {
		expect(t.array(t.int().nullable()).parse([1, null])).toEqual([1, null]);
	});
});

describe("objects and error paths", () => {
	const user = schema({
		name: t.string().min(2),
		address: t.object({ city: t.string(), zip: t.string().optional() }),
		items: t.array(t.object({ sku: t.string(), qty: t.int().min(1) })),
	});

	it("parses nested values", () => {
		const input = { name: "Ada", address: { city: "X" }, items: [{ sku: "a", qty: 1 }] };
		expect(user.parse(input)).toEqual(input);
	});

	it("collects every issue with its path", () => {
		const issues = issuesOf(() =>
			user.parse({ name: "A", address: { zip: 5 }, items: [{ sku: 1, qty: 0 }, { qty: 2 }] }),
		);
		expect(issues).toEqual([
			{ path: "name", message: "must be at least 2 characters" },
			{ path: "address.city", message: "required" },
			{ path: "address.zip", message: "expected string, got number" },
			{ path: "items.0.sku", message: "expected string, got number" },
			{ path: "items.0.qty", message: "must be at least 1" },
			{ path: "items.1.sku", message: "required" },
		]);
	});

	it("puts a wrong root on the empty path", () => {
		expect(issuesOf(() => user.parse(null))).toEqual([{ path: "", message: "expected an object, got null" }]);
		expect(issuesOf(() => user.parse([]))).toEqual([{ path: "", message: "expected an object, got array" }]);
		expect(issuesOf(() => user.parse(new Date()))).toEqual([{ path: "", message: "expected an object, got Date" }]);
	});

	it("throws a ValidationError that is a FerriteError with code validation", () => {
		try {
			user.parse({});
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect(error).toBeInstanceOf(FerriteError);
			expect((error as ValidationError).code).toBe("validation");
			expect((error as ValidationError).name).toBe("ValidationError");
			expect((error as ValidationError).message).toBe(
				"validation failed: name: required; address: required; items: required",
			);
		}
	});

	it("shortens the message after three issues but keeps all of them", () => {
		try {
			t.array(t.int()).parse(["a", "b", "c", "d", "e"]);
			expect.unreachable();
		} catch (error) {
			const e = error as ValidationError;
			expect(e.issues).toHaveLength(5);
			expect(e.message).toMatch(/\(and 2 more\)$/);
		}
	});

	it("validates a nested object as a field with t.object", () => {
		const o = t.object({ a: t.int() });
		expect(o.parse({ a: 1 })).toEqual({ a: 1 });
		expect(issuesOf(() => o.parse({ a: "x" }))).toEqual([{ path: "a", message: "expected an integer, got string" }]);
	});

	it("refuses field names the server would refuse", () => {
		expect(() => t.object({ "a.b": t.int() })).toThrow(TypeError);
		expect(() => t.object({ $a: t.int() })).toThrow(TypeError);
		expect(() => t.object({ "": t.int() })).toThrow(TypeError);
		expect(() => t.object({ ["__proto__"]: t.int() })).toThrow(TypeError);
	});

	it("only reads own properties of the input", () => {
		const s = schema({ toString: t.string().optional() });
		expect(s.parse({})).toEqual({});
	});
});

describe("unknown fields", () => {
	const s = schema({ a: t.int(), inner: t.object({ b: t.int() }) });

	it("are an error by default, at any depth, one issue each", () => {
		expect(issuesOf(() => s.parse({ a: 1, x: 1, inner: { b: 1, y: 2 } }))).toEqual([
			{ path: "inner.y", message: "unknown field" },
			{ path: "x", message: "unknown field" },
		]);
	});

	it("are stripped with strict: false", () => {
		expect(s.parse({ a: 1, x: 1, inner: { b: 1, y: 2 } }, { strict: false })).toEqual({ a: 1, inner: { b: 1 } });
	});

	it("are stripped with strict: false inside arrays and unions too", () => {
		const u = schema({ list: t.array(t.object({ a: t.int() })), v: t.union([t.object({ a: t.int() }), t.string()]) });
		expect(u.parse({ list: [{ a: 1, z: 1 }], v: { a: 1, z: 1 } }, { strict: false })).toEqual({
			list: [{ a: 1 }],
			v: { a: 1 },
		});
	});

	it("still collects the other issues with strict: false", () => {
		expect(issuesOf(() => s.parse({ x: 1 }, { strict: false }))).toEqual([
			{ path: "a", message: "required" },
			{ path: "inner", message: "required" },
		]);
	});

	it("accepts _id as an ObjectId and checks it", () => {
		const id = new ObjectId("0123456789abcdef01234567");
		expect(s.parse({ _id: id, a: 1, inner: { b: 1 } })._id).toBe(id);
		expect(issuesOf(() => s.parse({ _id: "x", a: 1, inner: { b: 1 } }))).toEqual([
			{ path: "_id", message: "expected an ObjectId, got string" },
		]);
		expect("_id" in s.parse({ a: 1, inner: { b: 1 } })).toBe(false);
	});

	it("refuses an _id in the shape", () => {
		// @ts-expect-error the schema adds _id
		expect(() => schema({ _id: t.string() })).toThrow(TypeError);
	});
});

describe("unions", () => {
	it("takes the first member that accepts the value", () => {
		const u = t.union([t.int(), t.string().trim()]);
		expect(u.parse(1)).toBe(1);
		expect(u.parse(" a ")).toBe("a");
		expect(messages(() => u.parse(true))).toEqual(["expected int or string, got boolean"]);
	});

	it("tells objects apart by a literal", () => {
		const shape = t.union([
			t.object({ kind: t.literal("circle"), r: t.float() }),
			t.object({ kind: t.literal("square"), side: t.float() }),
		]);
		expect(shape.parse({ kind: "square", side: 2 })).toEqual({ kind: "square", side: 2 });
		expect(messages(() => shape.parse({ kind: "square", r: 2 }))).toHaveLength(1);
	});

	it("lets a member be nullable", () => {
		const u = t.union([t.string().nullable(), t.int()]);
		expect(u.parse(null)).toBeNull();
		expect(messages(() => t.union([t.string(), t.int()]).parse(null))).toEqual(["expected string or int, got null"]);
	});

	it("uses the default and optional of the union itself", () => {
		const s = schema({ v: t.union([t.int(), t.string()]).default(0), w: t.union([t.int(), t.string()]).optional() });
		expect(s.parse({})).toEqual({ v: 0 });
	});
});

describe("parsePartial", () => {
	const s = schema({
		name: t.string().trim(),
		score: t.float().default(0),
		age: t.int().optional(),
		tags: t.array(t.string().lowercase()),
		address: t.object({ city: t.string().min(2), zip: t.string().optional() }),
		items: t.array(t.object({ sku: t.string(), qty: t.int() })),
	});

	it("checks each path against the field at that path and transforms", () => {
		expect(
			s.parsePartial({
				name: "  Ada ",
				"address.city": "Paris",
				"tags.1": "RED",
				"items.0.qty": 3,
				"items.$[].sku": "x",
				"items.$[big].qty": 1,
				"items.$.qty": 2,
			}),
		).toEqual({
			name: "Ada",
			"address.city": "Paris",
			"tags.1": "red",
			"items.0.qty": 3,
			"items.$[].sku": "x",
			"items.$[big].qty": 1,
			"items.$.qty": 2,
		});
	});

	it("requires nothing and applies no defaults", () => {
		expect(s.parsePartial({})).toEqual({});
		expect(s.parsePartial({ age: 3 })).toEqual({ age: 3 });
	});

	it("skips undefined values", () => {
		expect(s.parsePartial({ name: undefined, age: 3 })).toEqual({ age: 3 });
	});

	it("validates a whole value set at a path, with defaults and requiredness inside it", () => {
		expect(s.parsePartial({ items: [{ sku: "a", qty: 1 }] })).toEqual({ items: [{ sku: "a", qty: 1 }] });
		expect(issuesOf(() => s.parsePartial({ address: { zip: "1" } }))).toEqual([
			{ path: "address.city", message: "required" },
		]);
	});

	it("reports all issues with the update path", () => {
		expect(
			issuesOf(() => s.parsePartial({ name: 1, "address.city": "x", "tags.0": 2, nope: 1, "address.nope": 1, "name.x": 1 })),
		).toEqual([
			{ path: "name", message: "expected string, got number" },
			{ path: "address.city", message: "must be at least 2 characters" },
			{ path: "tags.0", message: "expected string, got number" },
			{ path: "nope", message: "unknown field" },
			{ path: "address.nope", message: "unknown field" },
			{ path: "name.x", message: "unknown field" },
		]);
	});

	it("does not accept null for a field that isn't nullable, but does for one that is", () => {
		expect(issuesOf(() => s.parsePartial({ age: null }))).toEqual([{ path: "age", message: "expected an integer, got null" }]);
		const n = schema({ nick: t.string().nullable() });
		expect(n.parsePartial({ nick: null })).toEqual({ nick: null });
	});

	it("drops unknown paths with strict: false", () => {
		expect(s.parsePartial({ nope: 1, age: 2 }, { strict: false })).toEqual({ age: 2 });
	});

	it("knows _id", () => {
		const id = new ObjectId("0123456789abcdef01234567");
		expect(s.parsePartial({ _id: id })).toEqual({ _id: id });
	});

	it("finds the field at a path", () => {
		expect(s.field("name")?.kind).toBe("string");
		expect(s.field("address.city")?.kind).toBe("string");
		expect(s.field("items")?.kind).toBe("array");
		expect(s.field("items.0")?.kind).toBe("object");
		expect(s.field("items.qty")?.kind).toBe("int");
		expect(s.field("items.7.qty")?.kind).toBe("int");
		expect(s.field("tags.0")?.kind).toBe("string");
		expect(s.field("_id")?.kind).toBe("objectId");
		expect(s.field("nope")).toBeUndefined();
		expect(s.field("")).toBeUndefined();
		expect(s.field("name.x")).toBeUndefined();
		expect(s.field("toString")).toBeUndefined();
		expect(s.field("__proto__")).toBeUndefined();
	});
});
