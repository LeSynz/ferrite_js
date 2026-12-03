import { describe, expectTypeOf, it } from "vitest";
import { ObjectId } from "../../src/client/values.js";
import { schema, t, type Infer } from "../../src/schema/index.js";
import type {
	ArrayFilters,
	Filter,
	Pipeline,
	Projected,
	Projection,
	Sort,
	UpdateOps,
	WritePaths,
	WriteValue,
} from "../../src/model/typed.js";

const user = schema({
	name: t.string(),
	email: t.string().unique(),
	age: t.int().optional(),
	score: t.float().default(0),
	big: t.bigint(),
	active: t.boolean(),
	tags: t.array(t.string()),
	ratings: t.array(t.float()),
	role: t.enum(["admin", "member"]),
	nickname: t.string().nullable(),
	address: t
		.object({
			city: t.string(),
			zip: t.string().optional(),
			geo: t.object({ lat: t.float(), lng: t.float() }).optional(),
		})
		.optional(),
	items: t.array(t.object({ sku: t.string(), qty: t.int(), price: t.float(), tags: t.array(t.string()) })),
	createdAt: t.date().default(() => new Date()),
	seen: t.date().optional(),
	ref: t.objectId().optional(),
	meta: t.any(),
});

type User = Infer<typeof user>;

const id = new ObjectId("0123456789abcdef01234567");
const filter = (_: Filter<User>) => {};
const update = (_: UpdateOps<User>) => {};
const sort = (_: Sort<User>) => {};
const project = (_: Projection<User>) => {};

describe("Filter", () => {
	it("takes equality on any path with the type of the path", () => {
		filter({ name: "a", age: 3, score: 1.5, big: 2n, active: true, role: "admin", nickname: null });
		filter({ _id: id, ref: id, createdAt: new Date(), seen: new Date() });
		filter({ "address.city": "x", "address.geo.lat": 1.5, address: { city: "x" } });
		filter({ "items.sku": "x", "items.0.sku": "x", "items.0.price": 2, "items.tags": "a" });
		filter({});
	});

	it("takes an element or the whole array on an array field", () => {
		filter({ tags: "red", ratings: 4 });
		filter({ tags: ["red", "blue"], ratings: [1, 2.5] });
		filter({ "tags.0": "red" });
	});

	it("rejects a typo path and a wrong value", () => {
		// @ts-expect-error unknown path
		filter({ agee: 1 });
		// @ts-expect-error unknown nested path
		filter({ "address.cty": "x" });
		// @ts-expect-error unknown path under a position
		filter({ "items.0.skuu": "x" });
		// @ts-expect-error a string for an int
		filter({ age: "3" });
		// @ts-expect-error a value that is not in the enum
		filter({ role: "owner" });
		// @ts-expect-error a number for a bigint
		filter({ big: 1 });
		// @ts-expect-error a number for a date
		filter({ createdAt: 5 });
		// @ts-expect-error an element of the wrong type
		filter({ tags: 5 });
		// @ts-expect-error a wrong whole array
		filter({ tags: [1] });
	});

	it("takes the comparison operators on numbers, bigints, strings and dates", () => {
		filter({ age: { $gt: 18, $lte: 30 }, score: { $gte: 0.5, $lt: 2 } });
		filter({ big: { $gt: 1n }, name: { $gte: "a", $lt: "b" } });
		filter({ createdAt: { $gt: new Date(), $lte: new Date() }, role: { $gt: "a" } });
		filter({ "address.geo.lat": { $gt: 1 }, "items.qty": { $gte: 1 } });
		filter({ ratings: { $gt: 3 }, tags: { $gt: "a" } });
	});

	it("rejects a comparison on a type that has no order, or with the wrong type", () => {
		// @ts-expect-error not on booleans
		filter({ active: { $gt: true } });
		// @ts-expect-error not on object ids
		filter({ ref: { $lt: id } });
		// @ts-expect-error not on documents
		filter({ address: { $gt: { city: "a" } } });
		// @ts-expect-error a string against a number
		filter({ age: { $gt: "18" } });
		// @ts-expect-error a number against a bigint
		filter({ big: { $gt: 1 } });
		// @ts-expect-error a number against a date
		filter({ createdAt: { $gt: 5 } });
		// @ts-expect-error a date against a number
		filter({ age: { $lt: new Date() } });
	});

	it("types $in, $nin, $eq, $ne, $exists, $not and $type", () => {
		filter({ age: { $in: [1, 2], $nin: [3] }, role: { $in: ["admin"] }, tags: { $in: ["a", "b"] } });
		filter({ age: { $eq: 1, $ne: null }, name: { $ne: "a" }, tags: { $eq: ["a"], $ne: "b" } });
		filter({ age: { $exists: false }, address: { $exists: true } });
		filter({ age: { $not: { $gt: 5, $in: [1] } }, name: { $not: { $regex: "^a" } } });
		filter({ age: { $type: "int" }, score: { $type: ["double", "int"] }, tags: { $type: "array" } });
		filter({ name: { $in: [{ $regex: "^a" }, "exact"] } });
		filter({ nickname: { $in: ["a", null] } });
		// @ts-expect-error wrong element type
		filter({ age: { $in: ["a"] } });
		// @ts-expect-error not a list
		filter({ age: { $in: 1 } });
		// @ts-expect-error a value outside the enum
		filter({ role: { $nin: ["owner"] } });
		// @ts-expect-error $exists is a boolean
		filter({ age: { $exists: 1 } });
		// @ts-expect-error $not takes operators
		filter({ age: { $not: 5 } });
		// @ts-expect-error a wrong operator inside $not
		filter({ name: { $not: { $mod: [1, 0] } } });
		// @ts-expect-error not a type name
		filter({ age: { $type: "integer" } });
		// @ts-expect-error unknown operator
		filter({ age: { $between: [1, 2] } });
		// @ts-expect-error a regex only in a list of strings
		filter({ age: { $in: [{ $regex: "1" }] } });
	});

	it("types $mod on numbers and $regex on strings", () => {
		filter({ age: { $mod: [2, 0] }, big: { $mod: [3, 1] }, score: { $mod: [2, 1] } });
		filter({ name: { $regex: "^a", $options: "i" }, tags: { $regex: "x" } });
		// @ts-expect-error not on strings
		filter({ name: { $mod: [2, 0] } });
		// @ts-expect-error not on numbers
		filter({ age: { $regex: "1" } });
		// @ts-expect-error a pair of numbers
		filter({ age: { $mod: [2] } });
		// @ts-expect-error not on dates
		filter({ createdAt: { $regex: "1" } });
	});

	it("takes $all, $size and $elemMatch on arrays only", () => {
		filter({ tags: { $all: ["a", "b"], $size: 2 }, ratings: { $all: [1, 2.5] } });
		filter({ items: { $size: 0 }, "items.tags": { $all: ["a"] } });
		filter({ ratings: { $elemMatch: { $gt: 1, $lt: 5 } }, tags: { $elemMatch: { $regex: "^a" } } });
		filter({ items: { $elemMatch: { sku: "a", qty: { $gt: 1 }, tags: "x" } } });
		filter({ items: { $elemMatch: { $or: [{ sku: "a" }, { price: { $lt: 5 } }] } } });
		// @ts-expect-error not on a number
		filter({ age: { $size: 1 } });
		// @ts-expect-error not on a string
		filter({ name: { $all: ["a"] } });
		// @ts-expect-error not on a document
		filter({ address: { $elemMatch: { city: "a" } } });
		// @ts-expect-error $size is a number
		filter({ tags: { $size: "2" } });
		// @ts-expect-error elements are strings
		filter({ tags: { $all: [1] } });
		// @ts-expect-error a typo in the element
		filter({ items: { $elemMatch: { skuu: "a" } } });
		// @ts-expect-error the wrong type in the element
		filter({ items: { $elemMatch: { qty: "a" } } });
		// @ts-expect-error operators on number elements are numbers
		filter({ ratings: { $elemMatch: { $gt: "a" } } });
	});

	it("takes $and, $or and $nor recursively", () => {
		filter({ $and: [{ name: "a" }, { age: { $gt: 1 } }] });
		filter({ $or: [{ name: "a" }, { $and: [{ age: 1 }, { $nor: [{ role: "admin" }] }] }], active: true });
		// @ts-expect-error a typo in a nested filter
		filter({ $or: [{ name: "a" }, { $and: [{ agee: 1 }] }] });
		// @ts-expect-error a wrong value in $nor
		filter({ $nor: [{ age: "x" }] });
		// @ts-expect-error a list of filters
		filter({ $and: { name: "a" } });
		// @ts-expect-error unknown logical operator
		filter({ $xor: [{ name: "a" }] });
	});

	it("lets an any field take anything", () => {
		filter({ meta: 1 });
		filter({ meta: { $gt: 1, $regex: "a", $size: 2, $in: ["a", 1] } });
	});

	it("types the conditions per path", () => {
		type Age = NonNullable<Filter<User>["age"]>;
		expectTypeOf<5>().toExtend<Age>();
		expectTypeOf<{ $gt: 5 }>().toExtend<Age>();
		expectTypeOf<{ $gt: "5" }>().not.toExtend<Age>();
		expectTypeOf<"5">().not.toExtend<Age>();
		type Tags = NonNullable<Filter<User>["tags"]>;
		expectTypeOf<"a">().toExtend<Tags>();
		expectTypeOf<string[]>().toExtend<Tags>();
		expectTypeOf<{ $size: 1 }>().toExtend<Tags>();
		expectTypeOf<number>().not.toExtend<Tags>();
	});
});

describe("UpdateOps", () => {
	const item = { sku: "a", qty: 1, price: 2.5, tags: ["x"] };

	it("takes $set, $setOnInsert, $min and $max by path", () => {
		update({ $set: { name: "x", age: 4, tags: ["a"], address: { city: "x" }, nickname: null } });
		update({ $set: { "address.city": "y", "address.geo.lat": 1.5, "address.geo": { lat: 1, lng: 2 } } });
		update({ $set: { "items.0.sku": "a", "tags.1": "b", items: [item] } });
		update({ $setOnInsert: { name: "x", createdAt: new Date() }, $min: { age: 1 }, $max: { seen: new Date() } });
		// @ts-expect-error unknown path
		update({ $set: { agee: 1 } });
		// @ts-expect-error wrong type
		update({ $set: { age: "x" } });
		// @ts-expect-error not a field of the address
		update({ $set: { "address.cty": "x" } });
		// @ts-expect-error _id can't be changed
		update({ $set: { _id: id } });
		// @ts-expect-error a field name doesn't go through an array
		update({ $set: { "items.sku": "a" } });
		// @ts-expect-error wrong type at the end of a position
		update({ $set: { "tags.1": 5 } });
		// @ts-expect-error wrong type at a position
		update({ $set: { "items.1": "a" } });
		// a position inside a longer path is not checked
		update({ $set: { "items.0.nope": "a" } });
		// @ts-expect-error $min compares with the type of the field
		update({ $min: { age: "a" } });
		// @ts-expect-error unknown operator
		update({ $foo: { age: 1 } });
	});

	it("takes the positional paths, typed by the element", () => {
		update({ $set: { "items.$.sku": "a", "items.$[].qty": 1, "items.$[big].price": 2.5 } });
		update({ $inc: { "items.$[].qty": 1, "items.$[cheap].price": 0.5 }, $push: { "items.$[].tags": "x" } });
		// @ts-expect-error a string for an int element field
		update({ $set: { "items.$[].qty": "a" } });
		// @ts-expect-error a typo after the operator
		update({ $set: { "items.$[].skuu": "a" } });
		// @ts-expect-error $inc on a string through $
		update({ $inc: { "items.$.sku": 1 } });
		expectTypeOf<WriteValue<User, "items.$[].price">>().toEqualTypeOf<number>();
		expectTypeOf<WriteValue<User, "items.$[x].tags">>().toEqualTypeOf<string[]>();
		expectTypeOf<WriteValue<User, "items.$">>().toEqualTypeOf<User["items"][number]>();
		expectTypeOf<WriteValue<User, "address.geo.lat">>().toEqualTypeOf<number>();
		expectTypeOf<"items.$[].qty">().toExtend<WritePaths<User>>();
		expectTypeOf<"items.$[big].qty">().toExtend<WritePaths<User, "big">>();
		expectTypeOf<"items.$[big].qty">().not.toExtend<WritePaths<User>>();
		expectTypeOf<"items.sku">().not.toExtend<WritePaths<User>>();
	});

	it("checks the paths through $[name] once the names are given", () => {
		const named = (_: UpdateOps<User, "big" | "cheap">) => {};
		named({ $set: { "items.$[big].price": 1, "items.$[cheap].tags": ["a"], "items.$[].qty": 2 } });
		named({ $inc: { "items.$[big].qty": 1 }, $push: { "items.$[cheap].tags": "a" } });
		// @ts-expect-error a name that has no array filter
		named({ $set: { "items.$[other].price": 1 } });
		// @ts-expect-error a typo after the name
		named({ $set: { "items.$[big].priice": 1 } });
		// @ts-expect-error a wrong type through a name
		named({ $set: { "items.$[big].price": "a" } });
		// @ts-expect-error $inc on a string through a name
		named({ $inc: { "items.$[big].sku": 1 } });
		// without the names nothing is checked after $[name], and the others still are
		update({ $set: { "items.$[any].price": "a" } });
		// @ts-expect-error a name is a letter first
		update({ $set: { "items.$[1].price": 1 } });
	});

	it("takes $inc and $mul on numbers and bigints only", () => {
		update({ $inc: { age: 1, score: 0.5, big: 1n, "address.geo.lat": -1, "ratings.0": 1 } });
		update({ $mul: { score: 2, age: 3, big: 2n } });
		// @ts-expect-error a string
		update({ $inc: { name: 1 } });
		// @ts-expect-error an array
		update({ $inc: { tags: 1 } });
		// @ts-expect-error a number into a bigint
		update({ $inc: { big: 1 } });
		// @ts-expect-error a bigint into a number
		update({ $inc: { age: 1n } });
		// @ts-expect-error the amount is a number
		update({ $inc: { age: "1" } });
		// @ts-expect-error a date
		update({ $mul: { createdAt: 2 } });
		// @ts-expect-error a nested string
		update({ $inc: { "address.city": 1 } });
		// @ts-expect-error a typo
		update({ $inc: { agee: 1 } });
	});

	it("takes $unset on optional paths only", () => {
		update({ $unset: { age: true, "address.zip": 1, address: "", "address.geo": true, seen: true, ref: true } });
		// @ts-expect-error required
		update({ $unset: { name: true } });
		// @ts-expect-error required inside an optional document
		update({ $unset: { "address.city": true } });
		// @ts-expect-error nullable is still there
		update({ $unset: { nickname: true } });
	});

	it("takes $rename between plain paths", () => {
		update({ $rename: { name: "email", "address.zip": "address.city" } });
		// @ts-expect-error not a path
		update({ $rename: { name: "nope" } });
		// @ts-expect-error not a path
		update({ $rename: { nope: "name" } });
		// @ts-expect-error can't go through an array
		update({ $rename: { name: "items.0.sku" } });
	});

	it("takes $currentDate on dates and $bit on whole numbers", () => {
		update({ $currentDate: { seen: true, createdAt: { $type: "date" } } });
		update({ $bit: { age: { and: 3 }, big: { or: 1n }, score: { xor: 1 } } });
		// @ts-expect-error not a date
		update({ $currentDate: { name: true } });
		// @ts-expect-error false is not a way to set it
		update({ $currentDate: { seen: false } });
		// @ts-expect-error not a number
		update({ $bit: { name: { and: 1 } } });
		// @ts-expect-error one operation only
		update({ $bit: { age: { and: 1, or: 2 } } });
		// @ts-expect-error not an operation
		update({ $bit: { age: { not: 1 } } });
	});

	it("takes $push with the modifiers, typed by the element", () => {
		update({ $push: { tags: "a", ratings: 2.5, items: item } });
		update({ $push: { tags: { $each: ["a", "b"], $position: 0, $slice: -5, $sort: 1 } } });
		update({ $push: { items: { $each: [item], $sort: { qty: -1 }, $slice: 10 } } });
		update({ $push: { "items.$[].tags": "x", "items.0.tags": { $each: ["y"] } } });
		// @ts-expect-error not an array
		update({ $push: { name: "a" } });
		// @ts-expect-error wrong element type
		update({ $push: { tags: 1 } });
		// @ts-expect-error wrong type in $each
		update({ $push: { tags: { $each: [1] } } });
		// @ts-expect-error one field to sort by
		update({ $push: { items: { $each: [item], $sort: { qty: -1, sku: 1 } } } });
		// @ts-expect-error a field the elements have
		update({ $push: { items: { $each: [item], $sort: { nope: 1 } } } });
		// @ts-expect-error not a modifier
		update({ $push: { tags: { $each: ["a"], $nope: 1 } } });
		// @ts-expect-error a missing field of the element
		update({ $push: { items: { sku: "a" } } });
	});

	it("takes $addToSet, $pull, $pullAll and $pop on arrays", () => {
		update({ $addToSet: { tags: "a", ratings: { $each: [1, 2.5] } } });
		update({ $pull: { tags: "a", ratings: { $gte: 5 }, items: { sku: "x", qty: { $lt: 2 } } } });
		update({ $pull: { tags: { $in: ["a", "b"] }, "items.$[].tags": "x" } });
		update({ $pullAll: { tags: ["a", "b"], ratings: [1] } });
		update({ $pop: { tags: 1, items: -1 } });
		// @ts-expect-error $addToSet takes $each and no more
		update({ $addToSet: { tags: { $each: ["a"], $slice: 1 } } });
		// @ts-expect-error not an array
		update({ $addToSet: { name: "a" } });
		// @ts-expect-error a typo in the condition
		update({ $pull: { items: { skuu: "x" } } });
		// @ts-expect-error a number condition on strings
		update({ $pull: { tags: { $gt: 1 } } });
		// @ts-expect-error a list of elements
		update({ $pullAll: { tags: "a" } });
		// @ts-expect-error 1 or -1
		update({ $pop: { tags: 2 } });
		// @ts-expect-error not an array
		update({ $pop: { age: 1 } });
	});

	it("types the arrayFilters option", () => {
		const filters: ArrayFilters = [
			{ "big.price": { $gte: 5 } },
			{ $and: [{ "cheap.price": { $lt: 1 } }, { "cheap.qty": 2 }] },
			{ x: { $gt: 1 } },
		];
		expectTypeOf(filters).toExtend<ArrayFilters>();
		// @ts-expect-error a list of documents
		const bad: ArrayFilters = [1];
		void bad;
	});
});

describe("Sort", () => {
	it("takes paths through documents with 1 or -1", () => {
		sort({ name: 1 });
		sort({ age: -1, name: 1, "address.city": 1, "address.geo.lat": -1, _id: 1 });
		sort([
			["age", -1],
			["name", 1],
		]);
		sort({});
		// @ts-expect-error unknown path
		sort({ agee: 1 });
		// @ts-expect-error direction
		sort({ age: 2 });
		// @ts-expect-error not through an array
		sort({ "items.sku": 1 });
		// @ts-expect-error a pair with an unknown path
		sort([["agee", 1]]);
		// @ts-expect-error a pair with a bad direction
		sort([["age", 0]]);
	});
});

describe("Projection", () => {
	it("takes fields to leave in or fields to leave out, not both", () => {
		project({ name: 1, age: 1 });
		project({ name: true, "address.city": 1, "items.sku": 1, _id: 0 });
		project({ password: 0 } as never);
		project({ email: 0, address: false, "items.price": 0 });
		project({});
		project({ tags: { $slice: 3 }, ratings: { $slice: [1, 2] }, name: 1 });
		project({ tags: { $slice: -2 }, email: 0 });
		project({ items: { $slice: 1 } });
		// @ts-expect-error unknown path
		project({ agee: 1 });
		// @ts-expect-error unknown nested path
		project({ "address.cty": 1 });
		// @ts-expect-error mixing leave in and leave out
		project({ name: 1, age: 0 });
		// @ts-expect-error $slice only on arrays
		project({ name: { $slice: 1 } });
		// @ts-expect-error not a flag
		project({ name: 2 });
		// @ts-expect-error _id can be left out of an include, but not left in an exclude
		project({ name: 0, _id: 1 });
	});

	it("gives a Pick for fields left in and an Omit for fields left out", () => {
		expectTypeOf<Projected<User, { name: 1; age: 1 }>>().toEqualTypeOf<
			Pick<User, "_id" | "name" | "age">
		>();
		expectTypeOf<Projected<User, { name: true; _id: 0 }>>().toEqualTypeOf<Pick<User, "name">>();
		expectTypeOf<Projected<User, { email: 0; address: false }>>().toEqualTypeOf<
			Omit<User, "email" | "address">
		>();
		expectTypeOf<Projected<User, { _id: 0 }>>().toEqualTypeOf<Omit<User, "_id">>();
		expectTypeOf<Projected<User, {}>>().toEqualTypeOf<User>();
		expectTypeOf<Projected<User, { tags: { $slice: 2 }; name: 1 }>>().toEqualTypeOf<
			Pick<User, "_id" | "name" | "tags">
		>();
		expectTypeOf<Projected<User, { tags: { $slice: 2 } }>>().toEqualTypeOf<User>();
		expectTypeOf<Projected<User, { tags: { $slice: 2 }; email: 0 }>>().toEqualTypeOf<Omit<User, "email">>();
		expectTypeOf<Projected<User, { name: 1 }>["name"]>().toEqualTypeOf<string>();
		// @ts-expect-error left out
		type Gone = Projected<User, { name: 1 }>["age"];
		void (0 as unknown as Gone);
	});

	it("falls back to a deep partial for a nested path", () => {
		type Nested = Projected<User, { "address.city": 1 }>;
		expectTypeOf<Nested["address"]>().toEqualTypeOf<{ city?: string; zip?: string; geo?: { lat?: number; lng?: number } } | undefined>();
		expectTypeOf<Nested["name"]>().toEqualTypeOf<string | undefined>();
		type Items = Projected<User, { "items.sku": 1 }>["items"];
		expectTypeOf<Items>().toEqualTypeOf<{ sku?: string; qty?: number; price?: number; tags?: string[] }[] | undefined>();
	});
});

describe("Pipeline", () => {
	it("checks the first stage against the document and the rest loosely", () => {
		const pipeline = (_: Pipeline<User>) => {};
		pipeline([]);
		pipeline([{ $match: { role: "admin", age: { $gt: 1 } } }]);
		pipeline([
			{ $match: { active: true } },
			{ $group: { _id: "$role", n: { $sum: 1 }, avg: { $avg: "$score" } } },
			{ $sort: { n: -1 } },
			{ $limit: 5 },
		]);
		pipeline([{ $sort: { name: 1 } }, { $skip: 2 }, { $unwind: "$tags" }]);
		pipeline([{ $unwind: { path: "$items", preserveNullAndEmptyArrays: true } }, { $count: "n" }]);
		pipeline([{ $lookup: { from: "orders", localField: "_id", foreignField: "user", as: "orders" } }]);
		// @ts-expect-error a typo in the first filter
		pipeline([{ $match: { nme: "a" } }]);
		// @ts-expect-error not a stage
		pipeline([{ $out: "x" }]);
		// @ts-expect-error a number
		pipeline([{ $limit: "5" }]);
		// @ts-expect-error $lookup needs its four fields
		pipeline([{ $lookup: { from: "orders" } }]);
	});
});
