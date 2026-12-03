import { describe, expect, it } from "vitest";
import { Float, ObjectId } from "../../src/client/values.js";
import { schema, t } from "../../src/schema/index.js";

const id = new ObjectId("0123456789abcdef01234567");

const s = schema({
	name: t.string(),
	age: t.int().optional(),
	score: t.float().default(0),
	count: t.bigint().optional(),
	born: t.date().optional(),
	owner: t.objectId().optional(),
	tags: t.array(t.string()),
	ratings: t.array(t.float()),
	address: t.object({ city: t.string(), lat: t.float().optional() }).optional(),
	lines: t.array(t.object({ qty: t.int(), price: t.float() })).optional(),
	extra: t.any().optional(),
});

describe("encode", () => {
	it("turns float fields into Float, so a whole float stays a float", () => {
		const out = s.encode(s.parse({ name: "a", tags: [], ratings: [1, 2.5], score: 3 }));
		expect(out.score).toBeInstanceOf(Float);
		expect((out.score as Float).value).toBe(3);
		expect(out.ratings).toEqual([new Float(1), new Float(2.5)]);
	});

	it("encodes the default of a float field as a Float", () => {
		expect(s.encode(s.parse({ name: "a", tags: [], ratings: [] })).score).toEqual(new Float(0));
	});

	it("leaves ints, bigints, dates, ObjectIds and strings alone", () => {
		const born = new Date(5);
		const out = s.encode(
			s.parse({ name: "a", age: 3, count: 2n ** 62n, born, owner: id, tags: ["x"], ratings: [] }),
		);
		expect(out.age).toBe(3);
		expect(out.count).toBe(2n ** 62n);
		expect(out.born).toBe(born);
		expect(out.owner).toBe(id);
		expect(out.name).toBe("a");
		expect(out.tags).toEqual(["x"]);
	});

	it("goes into objects and arrays of objects", () => {
		const out = s.encode(
			s.parse({
				name: "a",
				tags: [],
				ratings: [],
				address: { city: "X", lat: 2 },
				lines: [{ qty: 2, price: 10 }],
			}),
		);
		expect(out.address).toEqual({ city: "X", lat: new Float(2) });
		expect(out.lines).toEqual([{ qty: 2, price: new Float(10) }]);
	});

	it("keeps null, leaves out absent keys and keeps _id", () => {
		const n = schema({ x: t.float().nullable(), y: t.float().optional() });
		expect(n.encode({ x: null })).toEqual({ x: null });
		expect("y" in n.encode({ x: 1 })).toBe(false);
		expect(n.encode({ _id: id, x: 1 })._id).toBe(id);
	});

	it("does not wrap a Float twice and passes any through", () => {
		const float = new Float(1);
		expect(s.encode({ name: "a", tags: [], ratings: [], score: float as unknown as number }).score).toBe(float);
		expect(s.encode(s.parse({ name: "a", tags: [], ratings: [], score: 0, extra: { n: 1 } })).extra).toEqual({ n: 1 });
	});

	it("picks the union member that accepts the value", () => {
		const u = schema({ v: t.union([t.object({ f: t.float() }), t.float(), t.string()]) });
		expect(u.encode({ v: { f: 1 } }).v).toEqual({ f: new Float(1) });
		expect(u.encode({ v: 1 }).v).toEqual(new Float(1));
		expect(u.encode({ v: "s" }).v).toBe("s");
		const ints = schema({ v: t.union([t.int(), t.float()]) });
		expect(ints.encode({ v: 4 }).v).toBe(4);
		expect(ints.encode({ v: 4.5 }).v).toEqual(new Float(4.5));
	});

	it("round trips the values of the example in the plan", () => {
		const user = schema({
			name: t.string(),
			score: t.float().default(0),
			createdAt: t.date().default(() => new Date(1)),
		});
		const doc = user.parse({ name: "Ada" });
		expect(user.encode(doc)).toEqual({ name: "Ada", score: new Float(0), createdAt: new Date(1) });
	});
});

describe("decode", () => {
	it("unwraps Float and keeps plain numbers for float fields", () => {
		expect(s.decode({ _id: id, score: new Float(2), ratings: [new Float(1), 2.5] })).toEqual({
			_id: id,
			score: 2,
			ratings: [1, 2.5],
		});
	});

	it("gives a bigint for bigint fields even when the value fit in a number", () => {
		expect(s.decode({ count: 5 }).count).toBe(5n);
		expect(s.decode({ count: 2n ** 62n }).count).toBe(2n ** 62n);
		expect(s.decode({ count: Number.MAX_SAFE_INTEGER }).count).toBe(BigInt(Number.MAX_SAFE_INTEGER));
	});

	it("keeps numbers for int fields, and turns a small bigint into one", () => {
		expect(s.decode({ age: 7 }).age).toBe(7);
		expect(s.decode({ age: 7n }).age).toBe(7);
		expect(s.decode({ age: 2n ** 60n }).age).toBe(2n ** 60n);
	});

	it("keeps dates and ObjectIds", () => {
		const born = new Date(9);
		const out = s.decode({ _id: id, born, owner: id });
		expect(out._id).toBe(id);
		expect(out.born).toBe(born);
		expect(out.owner).toBe(id);
	});

	it("goes into objects and arrays, and keeps fields it doesn't know", () => {
		const out = s.decode({
			address: { city: "X", lat: new Float(1), more: 1 },
			lines: [{ qty: 1, price: new Float(2), n: 3 }],
			unknown: 5,
		});
		expect(out).toEqual({
			address: { city: "X", lat: 1, more: 1 },
			lines: [{ qty: 1, price: 2, n: 3 }],
			unknown: 5,
		});
	});

	it("keeps null and missing fields, and doesn't invent defaults", () => {
		const out = s.decode({ _id: id, name: "a", age: null });
		expect(out).toEqual({ _id: id, name: "a", age: null });
		expect("score" in out).toBe(false);
	});

	it("does not throw on data that has the wrong shape", () => {
		expect(s.decode({ tags: "x", address: 5, count: 1.5, score: "s" })).toEqual({
			tags: "x",
			address: 5,
			count: 1.5,
			score: "s",
		});
	});

	it("does not change the input", () => {
		const wire = { score: new Float(1), address: { city: "X", lat: new Float(2) } };
		s.decode(wire);
		expect(wire.score).toBeInstanceOf(Float);
		expect(wire.address.lat).toBeInstanceOf(Float);
	});

	it("picks the union member that takes the value", () => {
		const u = schema({ v: t.union([t.bigint(), t.string()]), w: t.union([t.float(), t.string()]) });
		expect(u.decode({ v: 5, w: new Float(1) })).toEqual({ v: 5n, w: 1 });
		expect(u.decode({ v: "s", w: "t" })).toEqual({ v: "s", w: "t" });
		expect(u.decode({ v: true }).v).toBe(true);
	});
});

describe("bigint edge cases", () => {
	const b = schema({ n: t.bigint() });
	const cases = [0n, 2n ** 53n - 1n, 2n ** 53n, 2n ** 53n + 1n, -(2n ** 53n) - 1n, 2n ** 63n - 1n, -(2n ** 63n)];

	it.each(cases)("round trips %s", (n) => {
		const encoded = b.encode(b.parse({ n }));
		expect(encoded.n).toBe(n);
		expect(b.decode(encoded).n).toBe(n);
	});

	it("turns the number the client gives for a safe value back into a bigint", () => {
		expect(b.decode({ n: 2 ** 53 }).n).toBe(2n ** 53n);
		expect(b.decode({ n: -(2 ** 53) }).n).toBe(-(2n ** 53n));
	});

	it("does not accept a value past i64", () => {
		expect(() => b.parse({ n: 2n ** 63n })).toThrow();
		expect(() => b.parse({ n: -(2n ** 63n) - 1n })).toThrow();
	});
});

describe("Float of whole numbers", () => {
	it("stays a Float through encode, whatever the value", () => {
		const f = schema({ a: t.float(), b: t.float(), c: t.float() });
		const out = f.encode(f.parse({ a: 1, b: 0, c: -0 }));
		for (const key of ["a", "b", "c"]) expect(out[key]).toBeInstanceOf(Float);
		expect(Object.is((out.c as Float).value, -0)).toBe(true);
	});

	it("is a plain number again after decode", () => {
		const f = schema({ a: t.float() });
		expect(f.decode({ a: new Float(1) }).a).toBe(1);
	});
});

describe("encodePartial", () => {
	it("encodes each value by the field at its path", () => {
		expect(
			s.encodePartial({ score: 1, "address.lat": 2, "ratings.0": 3, "lines.0.price": 4, "lines.$[].price": 5, age: 6, "lines.0.qty": 1 }),
		).toEqual({
			score: new Float(1),
			"address.lat": new Float(2),
			"ratings.0": new Float(3),
			"lines.0.price": new Float(4),
			"lines.$[].price": new Float(5),
			age: 6,
			"lines.0.qty": 1,
		});
	});

	it("passes a value for an unknown path through", () => {
		expect(s.encodePartial({ nope: 1, age: null })).toEqual({ nope: 1, age: null });
	});

	it("encodes a whole object or array set at a path", () => {
		expect(s.encodePartial({ address: { city: "X", lat: 1 }, ratings: [1] })).toEqual({
			address: { city: "X", lat: new Float(1) },
			ratings: [new Float(1)],
		});
	});

	it("encodes a single field's value too", () => {
		expect(s.field("score")?.encode(2)).toEqual(new Float(2));
		expect(t.float().encode(2)).toEqual(new Float(2));
		expect(t.bigint().decode(3)).toBe(3n);
	});
});
