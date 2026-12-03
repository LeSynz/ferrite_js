import { describe, expectTypeOf, it } from "vitest";
import {
	connect,
	model,
	ObjectId,
	schema,
	t,
	type Doc,
	type Client,
	type Infer,
	type Input,
	type IndexPlan,
	type ModelQuery,
	type UpdateResult,
} from "../../src/index.js";

// These are only compiled, never run: `npm run typecheck` is the test.

const User = model("users", {
	name: t.string(),
	email: t.string().unique(),
	age: t.int().optional(),
	score: t.float().default(0),
	tags: t.array(t.string()),
	address: t.object({ city: t.string() }).optional(),
	createdAt: t.date().default(() => new Date()),
});
type User = Infer<typeof User>;

const Order = model("orders", {
	status: t.enum(["open", "paid"]),
	items: t.array(t.object({ sku: t.string(), qty: t.int(), price: t.float() })),
	note: t.string().optional(),
	big: t.bigint(),
});

const id = new ObjectId("0123456789abcdef01234567");

async function readme() {
	await connect("ferrite://root:pw@localhost/shop");
	await User.create({ name: "Ada", email: "ada@x.dev", tags: ["admin"] });
	const adults = await User.find({ age: { $gt: 18 } }).sort({ name: 1 }).limit(10);
	await User.updateOne({ email: "ada@x.dev" }, { $inc: { score: 1 } });
	return adults;
}

describe("the README example", () => {
	it("compiles", () => {
		expectTypeOf(readme).returns.resolves.toEqualTypeOf<User[]>();
	});
});

describe("Infer and Input", () => {
	it("work on a model as they do on a schema", () => {
		const s = schema({ a: t.string(), b: t.int().optional(), c: t.float().default(1) });
		expectTypeOf<Infer<typeof User>>().toEqualTypeOf<Doc<(typeof User)["schema"]["shape"]>>();
		expectTypeOf<Infer<typeof User>>().toMatchTypeOf<{ _id: ObjectId; name: string; score: number; tags: string[]; createdAt: Date }>();
		expectTypeOf<User["age"]>().toEqualTypeOf<number | undefined>();
		expectTypeOf<User["address"]>().toEqualTypeOf<{ city: string } | undefined>();
		expectTypeOf<Input<typeof User>>().toMatchTypeOf<{ name: string; email: string; tags: string[]; score?: number; _id?: ObjectId }>();
		expectTypeOf<Input<typeof User>["score"]>().toEqualTypeOf<number | undefined>();
		expectTypeOf<Infer<typeof s>>().toEqualTypeOf<{ _id: ObjectId; a: string; b?: number; c: number }>();
	});
});

describe("create", () => {
	it("takes the input and gives the document, for one or many", () => {
		const check = async () => {
			expectTypeOf(await User.create({ name: "a", email: "b", tags: [] })).toEqualTypeOf<User>();
			expectTypeOf(await User.create([{ name: "a", email: "b", tags: [] }])).toEqualTypeOf<User[]>();
			expectTypeOf(await User.insertMany([])).toEqualTypeOf<{ insertedIds: ObjectId[] }>();
			// @ts-expect-error email is required
			await User.create({ name: "a", tags: [] });
			// @ts-expect-error a typo in a field
			await User.create({ name: "a", email: "b", tags: [], agee: 3 });
			// @ts-expect-error a wrong value type
			await User.create({ name: "a", email: "b", tags: [], age: "3" });
			// @ts-expect-error one of many is wrong
			await User.create([{ name: "a", email: "b", tags: [] }, { name: 1, email: "b", tags: [] }]);
			// @ts-expect-error a default can't be of another type
			await User.create({ name: "a", email: "b", tags: [], score: "x" });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("find", () => {
	it("is a query that can be awaited and refined", () => {
		const check = async () => {
			const query = User.find({ age: { $gte: 18 }, "address.city": "X", tags: "admin" });
			expectTypeOf(query).toEqualTypeOf<ModelQuery<User>>();
			expectTypeOf(await query).toEqualTypeOf<User[]>();
			expectTypeOf(await query.sort({ name: 1, "address.city": -1 }).skip(1).limit(2)).toEqualTypeOf<User[]>();
			expectTypeOf(await query.toArray()).toEqualTypeOf<User[]>();
			expectTypeOf(await query.first()).toEqualTypeOf<User | null>();
			expectTypeOf(await query.count()).toEqualTypeOf<number>();
			expectTypeOf(await User.findOne({ email: "x" })).toEqualTypeOf<User | null>();
			expectTypeOf(await User.findById("0123456789abcdef01234567")).toEqualTypeOf<User | null>();
			expectTypeOf(await User.findById(id)).toEqualTypeOf<User | null>();
			expectTypeOf(await User.count()).toEqualTypeOf<number>();
			expectTypeOf(await User.exists({ name: "a" })).toEqualTypeOf<boolean>();
			await User.find();
			await User.find({ _id: id });
			await User.find({ _id: "0123456789abcdef01234567" });
			await User.find({ _id: { $in: ["0123456789abcdef01234567", id] }, $or: [{ _id: { $ne: id } }] });

			// @ts-expect-error a typo in a field
			User.find({ agee: 1 });
			// @ts-expect-error a wrong value type
			User.find({ age: "18" });
			// @ts-expect-error an operator that doesn't fit the field
			User.find({ name: { $gt: 3 } });
			// @ts-expect-error a number is not an _id
			User.find({ _id: 5 });
			// @ts-expect-error a path that doesn't exist
			User.find({ "address.town": "X" });
			// @ts-expect-error sort by a field that doesn't exist
			query.sort({ nope: 1 });
			// @ts-expect-error a direction is 1 or -1
			query.sort({ name: 2 });
			// @ts-expect-error findById takes an id
			await User.findById(5);
			// @ts-expect-error no regex operator on a number
			User.find({ age: { $regex: "x" } });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("changes its result type with select()", () => {
		const check = async () => {
			const picked = await User.find().select({ name: 1, age: 1 });
			expectTypeOf(picked).toEqualTypeOf<Pick<User, "_id" | "name" | "age">[]>();
			expectTypeOf(picked[0]!.name).toEqualTypeOf<string>();
			const noId = await User.find().select({ name: 1, _id: 0 }).first();
			expectTypeOf(noId).toEqualTypeOf<Pick<User, "name"> | null>();
			const omitted = await User.find().select({ tags: 0, address: 0 });
			expectTypeOf(omitted).toEqualTypeOf<Omit<User, "tags" | "address">[]>();
			expectTypeOf(omitted[0]!).not.toHaveProperty("tags");
			expectTypeOf(await User.find().sort({ name: 1 }).select({ email: 1 }).limit(1)).toEqualTypeOf<Pick<User, "_id" | "email">[]>();

			// @ts-expect-error the field was not selected
			void picked[0]!.email;
			// @ts-expect-error a typo in the projection
			User.find().select({ nmae: 1 });
			// @ts-expect-error leaving fields in and out at once
			User.find().select({ name: 1, age: 0 });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("updates", () => {
	it("check the operators against the types of the fields", () => {
		const check = async () => {
			expectTypeOf(await User.updateOne({ email: "a" }, { $inc: { score: 1, age: 1 }, $set: { name: "b", "address.city": "c" } })).toEqualTypeOf<UpdateResult>();
			expectTypeOf(await User.updateMany({}, { $push: { tags: "x" }, $unset: { age: true } }, { upsert: true })).toEqualTypeOf<UpdateResult>();
			await User.updateOne({}, { $push: { tags: { $each: ["a", "b"], $slice: 5 } }, $currentDate: { createdAt: true } });
			await User.updateOne({ _id: "0123456789abcdef01234567" }, { $min: { age: 1 }, $max: { score: 2 } });
			expectTypeOf(await User.findOneAndUpdate({ email: "a" }, { $inc: { score: 1 } }, { returnDocument: "after", sort: { name: 1 } })).toEqualTypeOf<User | null>();
			expectTypeOf(await User.findOneAndDelete({ email: "a" })).toEqualTypeOf<User | null>();
			expectTypeOf(await User.deleteOne({ email: "a" })).toEqualTypeOf<{ deleted: number }>();
			expectTypeOf(await User.deleteMany({ age: { $lt: 3 } })).toEqualTypeOf<{ deleted: number }>();
			expectTypeOf(await User.replaceOne({ email: "a" }, { name: "a", email: "b", tags: [] }, { upsert: true })).toEqualTypeOf<UpdateResult>();
			expectTypeOf(await User.drop()).toEqualTypeOf<boolean>();

			// @ts-expect-error $inc on a string
			await User.updateOne({}, { $inc: { name: 1 } });
			// @ts-expect-error a typo in a field
			await User.updateOne({}, { $set: { agee: 1 } });
			// @ts-expect-error a wrong value type
			await User.updateOne({}, { $set: { age: "old" } });
			// @ts-expect-error pushing the wrong type of element
			await User.updateOne({}, { $push: { tags: 4 } });
			// @ts-expect-error a field that is required can't be unset
			await User.updateOne({}, { $unset: { name: true } });
			// @ts-expect-error _id can't be changed
			await User.updateOne({}, { $set: { _id: id } });
			// @ts-expect-error an unknown operator
			await User.updateOne({}, { $incr: { age: 1 } });
			// @ts-expect-error a replacement is a whole document
			await User.replaceOne({}, { name: "a" });
			// @ts-expect-error the filter is required, since {} deletes everything
			await User.deleteMany();
			// @ts-expect-error the filter is checked
			await User.deleteMany({ agee: 1 });
			// @ts-expect-error $[name] has no array filter to name it
			await User.updateOne({}, { $set: { "tags.$[t]": "x" } });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("take the names of $[name] from arrayFilters", () => {
		const check = async () => {
			await Order.updateOne(
				{ status: "open" },
				{ $set: { "items.$[big].qty": 0, "items.$[cheap].sku": "x" } },
				{ arrayFilters: [{ "big.qty": { $gt: 5 } }, { "cheap.price": { $lt: 1 } }] },
			);
			await Order.updateMany({}, { $set: { "items.$[big].qty": 0 }, $inc: { "items.$[big].price": 1.5 } }, { arrayFilters: [{ "big.qty": { $gt: 5 } }] });
			await Order.updateMany({}, { $set: { "items.$[a].qty": 1 } }, { arrayFilters: [{ $or: [{ "a.qty": 1 }, { "a.price": 2 }] }] });
			await Order.updateMany({}, { $set: { "items.$[].qty": 1, "items.$.qty": 2 } });
			await Order.updateMany({}, { $set: { "items.$[big].qty": 0 } }, { upsert: false, arrayFilters: [{ "big.qty": { $gt: 5 } }] });

			// @ts-expect-error `bigg` is not one of the names of the array filters
			await Order.updateOne({}, { $set: { "items.$[bigg].qty": 0 } }, { arrayFilters: [{ "big.qty": { $gt: 5 } }] });
			// @ts-expect-error the type of the value is checked through the name
			await Order.updateOne({}, { $set: { "items.$[big].qty": "x" } }, { arrayFilters: [{ "big.qty": 1 }] });
			// @ts-expect-error a typo in the field under the name
			await Order.updateOne({}, { $set: { "items.$[big].qtyy": 1 } }, { arrayFilters: [{ "big.qty": 1 }] });
			// @ts-expect-error `x` is not named by the filters
			await Order.updateOne({}, { $inc: { "items.$[x].qty": 1 } }, { arrayFilters: [{ "y.qty": 1 }] });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("are loose when the array filters are not literal", () => {
		const check = async (filters: Record<string, unknown>[]) => {
			await Order.updateOne({}, { $set: { "items.$[any].qty": 1 } }, { arrayFilters: filters });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("distinct and aggregate", () => {
	it("are typed from the path, and from the caller", () => {
		const check = async () => {
			expectTypeOf(await User.distinct("name")).toEqualTypeOf<string[]>();
			expectTypeOf(await User.distinct("tags")).toEqualTypeOf<string[]>();
			expectTypeOf(await User.distinct("createdAt", { age: { $gt: 1 } })).toEqualTypeOf<Date[]>();
			expectTypeOf(await Order.distinct("items.sku")).toEqualTypeOf<string[]>();
			expectTypeOf(await Order.distinct("big")).toEqualTypeOf<bigint[]>();
			// @ts-expect-error a path that doesn't exist
			await User.distinct("nope");

			const rows = await Order.aggregate([{ $match: { status: "open" } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
			expectTypeOf(rows).toEqualTypeOf<Record<string, unknown>[]>();
			expectTypeOf(await Order.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }])).toEqualTypeOf<{ _id: string; n: number }[]>();
			// @ts-expect-error the first $match is checked against the documents
			await Order.aggregate([{ $match: { statu: "open" } }]);
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("indexes", () => {
	it("are declared on paths of the schema", () => {
		const check = async () => {
			const s = schema({ kind: t.string(), at: t.date(), place: t.object({ city: t.string() }), tags: t.array(t.string()) });
			const indexed = s.index({ kind: 1, at: 1 }).index({ "place.city": 1, kind: 1 }, { unique: true });
			expectTypeOf(indexed).toEqualTypeOf<typeof s>();
			// @ts-expect-error a path the schema doesn't have
			s.index({ kind: 1, nope: 1 });
			// @ts-expect-error the server has no directions, 1 is the only value
			s.index({ kind: -1 });
			// @ts-expect-error nor any other
			s.index({ kind: 3 });
			// @ts-expect-error unique is a boolean
			s.index({ kind: 1 }, { unique: "yes" });
			const Event = model("events", indexed);
			expectTypeOf(Event.indexes()).toEqualTypeOf<{ fields: string[]; unique: boolean }[]>();
			expectTypeOf(await Event.syncIndexes({ dryRun: true })).toEqualTypeOf<IndexPlan>();
			await Event.syncIndexes({ drop: true });
			// @ts-expect-error an option that doesn't exist
			await Event.syncIndexes({ dry: true });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("model", () => {
	it("takes a shape or a schema, and exposes its parts", () => {
		const check = (client: Client) => {
			const fromSchema = model("a", schema({ n: t.int() }));
			expectTypeOf<Infer<typeof fromSchema>>().toEqualTypeOf<{ _id: ObjectId; n: number }>();
			expectTypeOf(User.name).toEqualTypeOf<string>();
			expectTypeOf(User.bind(client)).toEqualTypeOf<typeof User>();
			expectTypeOf(User.bind(client.db("other"))).toEqualTypeOf<typeof User>();
			expectTypeOf(User.collection.name).toEqualTypeOf<string>();
			// @ts-expect-error _id is added by the schema
			model("b", { _id: t.string() });
		};
		expectTypeOf(check).toBeFunction();
	});
});
