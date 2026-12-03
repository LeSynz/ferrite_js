import { describe, expect, it } from "vitest";
import { schema, t } from "../../src/schema/index.js";

describe("indexes", () => {
	it("is empty when nothing asks for an index", () => {
		expect(schema({ a: t.string(), b: t.int() }).indexes()).toEqual([]);
	});

	it("gives a unique and a plain index for a top-level field", () => {
		const s = schema({ email: t.string().unique(), age: t.int().index(), name: t.string() });
		expect(s.indexes()).toEqual([
			{ fields: { email: 1 }, unique: true },
			{ fields: { age: 1 }, unique: false },
		]);
	});

	it("uses dotted paths for nested fields at any depth", () => {
		const s = schema({
			address: t.object({ zip: t.string().index(), geo: t.object({ code: t.string().unique() }) }),
			meta: t.object({ a: t.object({ b: t.object({ c: t.int().index() }) }) }).optional(),
		});
		expect(s.indexes()).toEqual([
			{ fields: { "address.zip": 1 }, unique: false },
			{ fields: { "address.geo.code": 1 }, unique: true },
			{ fields: { "meta.a.b.c": 1 }, unique: false },
		]);
	});

	it("goes through arrays of objects and indexes the elements of an array", () => {
		const s = schema({
			items: t.array(t.object({ price: t.float().index(), sku: t.string().unique() })),
			tags: t.array(t.string().index()),
			labels: t.array(t.string()).index(),
		});
		expect(s.indexes()).toEqual([
			{ fields: { "items.price": 1 }, unique: false },
			{ fields: { "items.sku": 1 }, unique: true },
			{ fields: { tags: 1 }, unique: false },
			{ fields: { labels: 1 }, unique: false },
		]);
	});

	it("lists a field once, unique when either says so, whatever the order of the calls", () => {
		const s = schema({
			a: t.string().index().unique(),
			b: t.string().unique().index(),
			c: t.array(t.string().unique()).index(),
			d: t.string().unique().optional().index(),
		});
		expect(s.indexes()).toEqual([
			{ fields: { a: 1 }, unique: true },
			{ fields: { b: 1 }, unique: true },
			{ fields: { c: 1 }, unique: true },
			{ fields: { d: 1 }, unique: true },
		]);
	});

	it("sees through optional, nullable and default", () => {
		const s = schema({
			a: t.string().unique().optional(),
			b: t.string().nullable().index(),
			c: t.int().default(1).unique(),
		});
		expect(s.indexes().map((i) => Object.keys(i.fields)[0])).toEqual(["a", "b", "c"]);
	});

	it("looks into the members of a union", () => {
		const s = schema({ v: t.union([t.object({ k: t.string().index() }), t.string()]) });
		expect(s.indexes()).toEqual([{ fields: { "v.k": 1 }, unique: false }]);
	});

	it("gives fresh entries each time and does not leave state in the builders", () => {
		const base = t.string();
		const s = schema({ a: base.unique(), b: base });
		expect(s.indexes()).toEqual([{ fields: { a: 1 }, unique: true }]);
		s.indexes().pop();
		expect(s.indexes()).toHaveLength(1);
	});

	it("ignores the top-level object's own flags and doesn't index _id", () => {
		const o = t.object({ a: t.int() }).unique();
		expect(schema(o).indexes()).toEqual([]);
	});
});

describe("compound indexes", () => {
	const base = schema({
		kind: t.string(),
		at: t.date(),
		place: t.object({ city: t.string(), zip: t.string().index() }),
		email: t.string().unique(),
	});

	it("are listed after the field-level ones, in the order of the keys", () => {
		const s = base.index({ kind: 1, at: 1 }).index({ "place.city": 1, kind: 1 }, { unique: true });
		expect(s.indexes()).toEqual([
			{ fields: { "place.zip": 1 }, unique: false },
			{ fields: { email: 1 }, unique: true },
			{ fields: { kind: 1, at: 1 }, unique: false },
			{ fields: { "place.city": 1, kind: 1 }, unique: true },
		]);
	});

	it("leave the schema they were declared on as it was", () => {
		base.index({ kind: 1, at: 1 });
		expect(base.indexes()).toHaveLength(2);
	});

	it("are listed once when the same paths are declared again, and unique wins", () => {
		const s = base.index({ kind: 1, at: 1 }).index({ kind: 1, at: 1 }, { unique: true }).index({ "place.zip": 1 }, { unique: true });
		expect(s.indexes()).toEqual([
			{ fields: { "place.zip": 1 }, unique: true },
			{ fields: { email: 1 }, unique: true },
			{ fields: { kind: 1, at: 1 }, unique: true },
		]);
	});

	it("have no direction, since the server has none: 1 is the only value", () => {
		expect(() => base.index({ kind: -1 } as never)).toThrow(/no index directions/);
		expect(() => base.index({ kind: 1, at: -1 } as never)).toThrow(/no index directions/);
		expect(() => base.index({ kind: 0 } as never)).toThrow(/no index directions/);
		expect(() => base.index({ kind: "asc" } as never)).toThrow(/no index directions/);
		expect(() => base.index({ kind: true } as never)).toThrow(/no index directions/);
		// @ts-expect-error -1 is not an index direction
		expect(() => base.index({ kind: -1 })).toThrow(TypeError);
		// @ts-expect-error neither is 2
		expect(() => base.index({ kind: 2 })).toThrow(TypeError);
		expect(base.index({ kind: 1 }).indexes().at(-1)).toEqual({ fields: { kind: 1 }, unique: false });
	});

	it("refuse a path the schema doesn't have, and an empty list", () => {
		expect(() => base.index({ nope: 1 } as never)).toThrow(/no field at nope/);
		expect(() => base.index({})).toThrow(/at least one path/);
	});
});
