import { describe, expect, it } from "vitest";
import { serialize } from "../../src/client/codec.js";
import { Float, ObjectId } from "../../src/client/values.js";
import { encodeFilter, encodeUpdate } from "../../src/model/typed.js";
import { schema, t, ValidationError } from "../../src/schema/index.js";

const id = new ObjectId("0123456789abcdef01234567");

const s = schema({
	name: t.string(),
	age: t.int().optional(),
	score: t.float().default(0),
	big: t.bigint().optional(),
	born: t.date().optional(),
	owner: t.objectId().optional(),
	tags: t.array(t.string()),
	ratings: t.array(t.float()),
	grid: t.array(t.array(t.float())).optional(),
	address: t.object({ city: t.string(), lat: t.float().optional() }).optional(),
	lines: t.array(t.object({ qty: t.int(), price: t.float(), notes: t.array(t.float()).optional() })).optional(),
	extra: t.any().optional(),
});

const f = (n: number) => new Float(n);

describe("encodeFilter", () => {
	it("makes the value of a float field a Float, whole or not", () => {
		expect(encodeFilter(s, { score: 1 })).toEqual({ score: f(1) });
		expect(encodeFilter(s, { score: 1.5 })).toEqual({ score: f(1.5) });
		expect(encodeFilter(s, { score: { $eq: 2, $ne: 3 } })).toEqual({ score: { $eq: f(2), $ne: f(3) } });
	});

	it("leaves ints, bigints, strings, dates and ids alone", () => {
		const born = new Date(5);
		const filter = { age: 3, big: 2n ** 62n, name: "a", born, owner: id, extra: 1 };
		const out = encodeFilter(s, filter);
		expect(out).toEqual(filter);
		expect(out.born).toBe(born);
		expect(out.owner).toBe(id);
	});

	it("goes through the comparison operators", () => {
		expect(encodeFilter(s, { score: { $gt: 1, $gte: 2, $lt: 3, $lte: 4 } })).toEqual({
			score: { $gt: f(1), $gte: f(2), $lt: f(3), $lte: f(4) },
		});
		expect(encodeFilter(s, { age: { $gt: 18, $lte: 30.5 } })).toEqual({ age: { $gt: 18, $lte: 30.5 } });
		const when = new Date(9);
		expect(encodeFilter(s, { born: { $gt: when } })).toEqual({ born: { $gt: when } });
	});

	it("goes into $in and $nin, and leaves a pattern in the list alone", () => {
		expect(encodeFilter(s, { score: { $in: [1, 2.5], $nin: [3] } })).toEqual({
			score: { $in: [f(1), f(2.5)], $nin: [f(3)] },
		});
		expect(encodeFilter(s, { age: { $in: [1, 2] } })).toEqual({ age: { $in: [1, 2] } });
		const list = [{ $regex: "^a", $options: "i" }, "b"];
		expect(encodeFilter(s, { name: { $in: list } })).toEqual({ name: { $in: list } });
		expect(encodeFilter(s, { score: { $in: [null, 1] } })).toEqual({ score: { $in: [null, f(1)] } });
	});

	it("goes into $not, nested", () => {
		expect(encodeFilter(s, { score: { $not: { $gt: 1, $not: { $lt: 0 } } } })).toEqual({
			score: { $not: { $gt: f(1), $not: { $lt: f(0) } } },
		});
	});

	it("leaves the operators that are not about the field's value", () => {
		const filter = {
			score: { $exists: true, $type: ["double", "int"], $mod: [2, 1] },
			name: { $regex: "^a", $options: "i" },
			tags: { $size: 2 },
		};
		expect(encodeFilter(s, filter)).toEqual(filter);
	});

	it("follows dotted paths through documents and arrays", () => {
		expect(encodeFilter(s, { "address.lat": 2, "address.city": "x" })).toEqual({
			"address.lat": f(2),
			"address.city": "x",
		});
		expect(encodeFilter(s, { "lines.price": 5, "lines.qty": 5, "lines.0.price": { $gt: 1 } })).toEqual({
			"lines.price": f(5),
			"lines.qty": 5,
			"lines.0.price": { $gt: f(1) },
		});
		expect(encodeFilter(s, { "ratings.1": 4, "grid.0.1": 2 })).toEqual({ "ratings.1": f(4), "grid.0.1": f(2) });
	});

	it("takes an element or the whole array for an array field", () => {
		expect(encodeFilter(s, { ratings: 3 })).toEqual({ ratings: f(3) });
		expect(encodeFilter(s, { ratings: [1, 2.5] })).toEqual({ ratings: [f(1), f(2.5)] });
		expect(encodeFilter(s, { ratings: { $gt: 3, $in: [1, [2]] } })).toEqual({
			ratings: { $gt: f(3), $in: [f(1), [f(2)]] },
		});
		expect(encodeFilter(s, { ratings: { $all: [1, 2], $size: 2 } })).toEqual({
			ratings: { $all: [f(1), f(2)], $size: 2 },
		});
		expect(encodeFilter(s, { tags: "a", "lines.notes": 1 })).toEqual({ tags: "a", "lines.notes": f(1) });
		expect(encodeFilter(s, { grid: [[1], [2]] })).toEqual({ grid: [[f(1)], [f(2)]] });
	});

	it("goes into $elemMatch, with operators or with a filter", () => {
		expect(encodeFilter(s, { ratings: { $elemMatch: { $gt: 1, $lt: 5 } } })).toEqual({
			ratings: { $elemMatch: { $gt: f(1), $lt: f(5) } },
		});
		expect(encodeFilter(s, { lines: { $elemMatch: { price: 5, qty: { $gt: 1 }, notes: 2 } } })).toEqual({
			lines: { $elemMatch: { price: f(5), qty: { $gt: 1 }, notes: f(2) } },
		});
		expect(
			encodeFilter(s, { lines: { $elemMatch: { $or: [{ price: 1 }, { qty: 2 }, { price: { $in: [3] } }] } } }),
		).toEqual({ lines: { $elemMatch: { $or: [{ price: f(1) }, { qty: 2 }, { price: { $in: [f(3)] } }] } } });
		expect(encodeFilter(s, { grid: { $elemMatch: { $gt: 1 } } })).toEqual({ grid: { $elemMatch: { $gt: f(1) } } });
	});

	it("goes into $and, $or and $nor", () => {
		const out = encodeFilter(s, {
			$or: [{ score: 1 }, { $and: [{ "address.lat": 2 }, { $nor: [{ ratings: 3 }] }] }],
			name: "a",
		});
		expect(out).toEqual({
			$or: [{ score: f(1) }, { $and: [{ "address.lat": f(2) }, { $nor: [{ ratings: f(3) }] }] }],
			name: "a",
		});
	});

	it("takes the value of a document whole", () => {
		expect(encodeFilter(s, { address: { city: "x", lat: 1 } })).toEqual({ address: { city: "x", lat: f(1) } });
	});

	it("leaves unknown paths and operators as they are, so untyped use works", () => {
		const filter = { nope: 1, "a.b.c": { $gt: 1.5 }, "address.nope": 2, $weird: [1], score: { $odd: 1 } };
		expect(encodeFilter(s, filter)).toEqual({ ...filter, score: { $odd: 1 } });
		expect(encodeFilter(s, {})).toEqual({});
	});

	it("doesn't change what it was given", () => {
		const filter = { score: { $in: [1] }, $or: [{ ratings: 1 }] };
		encodeFilter(s, filter);
		expect(filter).toEqual({ score: { $in: [1] }, $or: [{ ratings: 1 }] });
	});

	it("writes a whole float as a float on the wire", () => {
		expect(serialize(encodeFilter(s, { score: { $in: [1, 2] }, age: 1 }))).toBe('{"score":{"$in":[1.0,2.0]},"age":1}');
	});
});

describe("encodeFilter on a sub-document", () => {
	it("keeps the keys the schema does not know, so the filter is not broader than it was written", () => {
		const filter = { address: { city: "Leeds", zip: "LS1", lat: 1 } };
		expect(encodeFilter(s, filter)).toEqual({ address: { city: "Leeds", zip: "LS1", lat: f(1) } });
		expect(encodeFilter(s, { lines: { $elemMatch: { qty: 1, colour: "red" } } })).toEqual({ lines: { $elemMatch: { qty: 1, colour: "red" } } });
		expect(encodeFilter(s, { $or: [{ address: { zip: "LS1" } }] })).toEqual({ $or: [{ address: { zip: "LS1" } }] });
		const odd = JSON.parse('{"city":"Leeds","__proto__":1}');
		expect(Object.keys(encodeFilter(s, { address: odd }).address as object)).toEqual(["city", "__proto__"]);
	});

	it("still encodes the keys it knows, inside an array too", () => {
		expect(encodeFilter(s, { lines: [{ qty: 1, price: 2, extra: "k" }] })).toEqual({ lines: [{ qty: 1, price: f(2), extra: "k" }] });
	});

	it("leaves writes as they were: parse rejects or strips the unknown keys before the encoder", () => {
		expect(() => s.parse({ name: "a", tags: [], ratings: [], address: { city: "x", zip: "y" } })).toThrow(ValidationError);
		const stripped = s.parse({ name: "a", tags: [], ratings: [], address: { city: "x", zip: "y" } }, { strict: false });
		expect(s.encode(stripped).address).toEqual({ city: "x" });
	});
});

describe("encodeUpdate", () => {
	it("makes $inc and $mul on a float field a Float", () => {
		expect(encodeUpdate(s, { $inc: { score: 1 } })).toEqual({ $inc: { score: f(1) } });
		expect(encodeUpdate(s, { $mul: { score: 2 }, $inc: { "address.lat": 0.5 } })).toEqual({
			$mul: { score: f(2) },
			$inc: { "address.lat": f(0.5) },
		});
		expect(serialize(encodeUpdate(s, { $inc: { score: 1, age: 1 } }))).toBe('{"$inc":{"score":1.0,"age":1}}');
	});

	it("leaves $inc on ints and bigints as whole numbers", () => {
		expect(encodeUpdate(s, { $inc: { age: 1, big: 2n }, $mul: { age: -1 } })).toEqual({
			$inc: { age: 1, big: 2n },
			$mul: { age: -1 },
		});
	});

	it("refuses a fraction for $inc or $mul on an int field", () => {
		expect(() => encodeUpdate(s, { $inc: { age: 0.5 } })).toThrow(ValidationError);
		expect(() => encodeUpdate(s, { $mul: { age: 1.5, score: 2 } })).toThrow(/whole number/);
		expect(() => encodeUpdate(s, { $inc: { "lines.$[].qty": 0.5 } })).toThrow(ValidationError);
	});

	it("encodes $set, $setOnInsert, $min and $max by path", () => {
		const born = new Date(5);
		expect(
			encodeUpdate(s, {
				$set: { score: 3, name: "a", age: 4, born, owner: id, big: 5n, ratings: [1, 2.5], address: { city: "x", lat: 2 } },
				$setOnInsert: { score: 0 },
				$min: { score: 1 },
				$max: { score: 9, born },
			}),
		).toEqual({
			$set: { score: f(3), name: "a", age: 4, born, owner: id, big: 5n, ratings: [f(1), f(2.5)], address: { city: "x", lat: f(2) } },
			$setOnInsert: { score: f(0) },
			$min: { score: f(1) },
			$max: { score: f(9), born },
		});
	});

	it("goes through nested paths and positions", () => {
		expect(encodeUpdate(s, { $set: { "address.lat": 1, "ratings.2": 4, "lines.0.price": 7, "grid.0.1": 1 } })).toEqual({
			$set: { "address.lat": f(1), "ratings.2": f(4), "lines.0.price": f(7), "grid.0.1": f(1) },
		});
	});

	it("goes through the positional operators", () => {
		expect(
			encodeUpdate(s, {
				$set: { "lines.$[].price": 1, "lines.$[big].price": 2, "lines.$.price": 3, "ratings.$[]": 4, "lines.$[x].qty": 5 },
				$inc: { "lines.$[big].price": 1, "grid.$[].$[]": 1 },
			}),
		).toEqual({
			$set: { "lines.$[].price": f(1), "lines.$[big].price": f(2), "lines.$.price": f(3), "ratings.$[]": f(4), "lines.$[x].qty": 5 },
			$inc: { "lines.$[big].price": f(1), "grid.$[].$[]": f(1) },
		});
	});

	it("encodes $push and $addToSet, with and without $each", () => {
		expect(encodeUpdate(s, { $push: { ratings: 3, tags: "a" }, $addToSet: { ratings: 1 } })).toEqual({
			$push: { ratings: f(3), tags: "a" },
			$addToSet: { ratings: f(1) },
		});
		expect(
			encodeUpdate(s, { $push: { ratings: { $each: [1, 2.5], $position: 0, $slice: -3, $sort: -1 } } }),
		).toEqual({ $push: { ratings: { $each: [f(1), f(2.5)], $position: 0, $slice: -3, $sort: -1 } } });
		expect(encodeUpdate(s, { $addToSet: { ratings: { $each: [1, 2] } } })).toEqual({
			$addToSet: { ratings: { $each: [f(1), f(2)] } },
		});
	});

	it("encodes pushed documents and their float fields", () => {
		const line = { qty: 1, price: 2, notes: [1] };
		expect(encodeUpdate(s, { $push: { lines: line } })).toEqual({
			$push: { lines: { qty: 1, price: f(2), notes: [f(1)] } },
		});
		expect(encodeUpdate(s, { $push: { lines: { $each: [line], $sort: { price: 1 }, $slice: 5 } } })).toEqual({
			$push: { lines: { $each: [{ qty: 1, price: f(2), notes: [f(1)] }], $sort: { price: 1 }, $slice: 5 } },
		});
		expect(encodeUpdate(s, { $push: { "lines.$[].notes": 2, "lines.0.notes": { $each: [3] } } })).toEqual({
			$push: { "lines.$[].notes": f(2), "lines.0.notes": { $each: [f(3)] } },
		});
		expect(encodeUpdate(s, { $push: { grid: [1, 2] } })).toEqual({ $push: { grid: [f(1), f(2)] } });
	});

	it("encodes $pull as a value, as operators or as a filter, and $pullAll", () => {
		expect(encodeUpdate(s, { $pull: { ratings: 2, tags: "a" } })).toEqual({ $pull: { ratings: f(2), tags: "a" } });
		expect(encodeUpdate(s, { $pull: { ratings: { $gte: 5, $in: [1] } } })).toEqual({
			$pull: { ratings: { $gte: f(5), $in: [f(1)] } },
		});
		expect(encodeUpdate(s, { $pull: { lines: { price: 3, qty: { $lt: 2 }, "notes": 1 } } })).toEqual({
			$pull: { lines: { price: f(3), qty: { $lt: 2 }, notes: f(1) } },
		});
		expect(encodeUpdate(s, { $pullAll: { ratings: [1, 2], tags: ["a"] } })).toEqual({
			$pullAll: { ratings: [f(1), f(2)], tags: ["a"] },
		});
	});

	it("leaves the operators that take no field values", () => {
		const update = {
			$unset: { age: true, "address.lat": "" },
			$rename: { name: "address.city" },
			$currentDate: { born: true, "address.lat": { $type: "date" } },
			$bit: { age: { and: 3 } },
			$pop: { ratings: 1 },
		};
		expect(encodeUpdate(s, update)).toEqual(update);
	});

	it("leaves unknown paths, Dates, ObjectIds and unknown operators as they are", () => {
		const born = new Date(1);
		const update = { $set: { "nope.x": 1.5, extra: { a: 1.5 }, born, owner: id }, $weird: { score: 1 }, $push: { nope: 1 } };
		const out = encodeUpdate(s, update);
		expect(out).toEqual(update);
		expect((out.$set as Record<string, unknown>).born).toBe(born);
		expect((out.$set as Record<string, unknown>).owner).toBe(id);
		expect(encodeUpdate(s, {})).toEqual({});
	});

	it("doesn't change what it was given", () => {
		const update = { $inc: { score: 1 }, $push: { ratings: { $each: [1] } } };
		encodeUpdate(s, update);
		expect(update).toEqual({ $inc: { score: 1 }, $push: { ratings: { $each: [1] } } });
	});
});
