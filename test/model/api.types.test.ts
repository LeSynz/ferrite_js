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
	type Field,
	type Hooks,
	type Model,
	type ModelQuery,
	type Populated,
	type Refs,
	type Schema,
	type Shape,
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
			// @ts-expect-error
			await User.create({ name: "a", tags: [] });
			// @ts-expect-error
			await User.create({ name: "a", email: "b", tags: [], agee: 3 });
			// @ts-expect-error
			await User.create({ name: "a", email: "b", tags: [], age: "3" });
			// @ts-expect-error
			await User.create([{ name: "a", email: "b", tags: [] }, { name: 1, email: "b", tags: [] }]);
			// @ts-expect-error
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

			// @ts-expect-error
			User.find({ agee: 1 });
			// @ts-expect-error
			User.find({ age: "18" });
			// @ts-expect-error
			User.find({ name: { $gt: 3 } });
			// @ts-expect-error
			User.find({ _id: 5 });
			// @ts-expect-error
			User.find({ "address.town": "X" });
			// @ts-expect-error
			query.sort({ nope: 1 });
			// @ts-expect-error
			query.sort({ name: 2 });
			// @ts-expect-error
			await User.findById(5);
			// @ts-expect-error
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

			// @ts-expect-error
			void picked[0]!.email;
			// @ts-expect-error
			User.find().select({ nmae: 1 });
			// @ts-expect-error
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
			expectTypeOf(await User.findOneAndUpdate({ email: "a" }, { $set: { name: "b" } }, { projection: { name: 1, age: 1 } })).toEqualTypeOf<Pick<User, "_id" | "name" | "age"> | null>();
			expectTypeOf(await User.findOneAndUpdate({}, { $set: { name: "b" } }, { projection: { tags: 0 }, returnDocument: "after" })).toEqualTypeOf<Omit<User, "tags"> | null>();
			await Order.findOneAndUpdate({}, { $set: { "items.$[x].qty": 1 } }, { arrayFilters: [{ "x.sku": "a" }], projection: { status: 1 } });
			// @ts-expect-error
			await Order.findOneAndUpdate({}, { $set: { "items.$[x].qty": "a" } }, { arrayFilters: [{ "x.sku": "a" }] });
			// @ts-expect-error
			await User.findOneAndUpdate({}, { $set: { name: "b" } }, { projection: { nmae: 1 } });
			// @ts-expect-error
			await User.findOneAndUpdate({}, { $set: { name: "b" } }, { projection: { name: 1, age: 0 } });
			expectTypeOf(await User.findOneAndDelete({ email: "a" })).toEqualTypeOf<User | null>();
			expectTypeOf(await User.deleteOne({ email: "a" })).toEqualTypeOf<{ deleted: number }>();
			expectTypeOf(await User.deleteMany({ age: { $lt: 3 } })).toEqualTypeOf<{ deleted: number }>();
			expectTypeOf(await User.replaceOne({ email: "a" }, { name: "a", email: "b", tags: [] }, { upsert: true })).toEqualTypeOf<UpdateResult>();
			expectTypeOf(await User.drop()).toEqualTypeOf<boolean>();

			// @ts-expect-error
			await User.updateOne({}, { $inc: { name: 1 } });
			// @ts-expect-error
			await User.updateOne({}, { $set: { agee: 1 } });
			// @ts-expect-error
			await User.updateOne({}, { $set: { age: "old" } });
			// @ts-expect-error
			await User.updateOne({}, { $push: { tags: 4 } });
			// @ts-expect-error
			await User.updateOne({}, { $unset: { name: true } });
			// @ts-expect-error
			await User.updateOne({}, { $set: { _id: id } });
			// @ts-expect-error
			await User.updateOne({}, { $incr: { age: 1 } });
			// @ts-expect-error
			await User.replaceOne({}, { name: "a" });
			// @ts-expect-error
			await User.deleteMany();
			// @ts-expect-error
			await User.deleteMany({ agee: 1 });
			// @ts-expect-error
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

			// @ts-expect-error
			await Order.updateOne({}, { $set: { "items.$[bigg].qty": 0 } }, { arrayFilters: [{ "big.qty": { $gt: 5 } }] });
			// @ts-expect-error
			await Order.updateOne({}, { $set: { "items.$[big].qty": "x" } }, { arrayFilters: [{ "big.qty": 1 }] });
			// @ts-expect-error
			await Order.updateOne({}, { $set: { "items.$[big].qtyy": 1 } }, { arrayFilters: [{ "big.qty": 1 }] });
			// @ts-expect-error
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
			// @ts-expect-error
			await User.distinct("nope");

			const rows = await Order.aggregate([{ $match: { status: "open" } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
			expectTypeOf(rows).toEqualTypeOf<Record<string, unknown>[]>();
			expectTypeOf(await Order.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }])).toEqualTypeOf<{ _id: string; n: number }[]>();
			// @ts-expect-error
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
			// @ts-expect-error
			s.index({ kind: 1, nope: 1 });
			// @ts-expect-error
			s.index({ kind: -1 });
			// @ts-expect-error
			s.index({ kind: 3 });
			// @ts-expect-error
			s.index({ kind: 1 }, { unique: "yes" });
			const Event = model("events", indexed);
			expectTypeOf(Event.indexes()).toEqualTypeOf<{ fields: string[]; unique: boolean }[]>();
			expectTypeOf(await Event.syncIndexes({ dryRun: true })).toEqualTypeOf<IndexPlan>();
			await Event.syncIndexes({ drop: true });
			// @ts-expect-error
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
			// @ts-expect-error
			model("b", { _id: t.string() });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("timestamps", () => {
	it("add createdAt and updatedAt to the document, optional on create", () => {
		const check = async (client: Client) => {
			const Stamped = model("stamped", { name: t.string() }, { timestamps: true });
			expectTypeOf<Infer<typeof Stamped>>().toEqualTypeOf<{ _id: ObjectId; name: string; createdAt: Date; updatedAt: Date }>();
			expectTypeOf<Input<typeof Stamped>>().toEqualTypeOf<{ _id?: ObjectId; name: string; createdAt?: Date; updatedAt?: Date }>();
			expectTypeOf(await Stamped.create({ name: "a" })).toEqualTypeOf<Infer<typeof Stamped>>();
			await Stamped.create({ name: "a", createdAt: new Date() });
			await Stamped.find({ createdAt: { $gt: new Date() } }).sort({ updatedAt: -1 });
			await Stamped.updateOne({ name: "a" }, { $set: { updatedAt: new Date() }, $currentDate: { updatedAt: true } });
			// @ts-expect-error
			await Stamped.create({ name: "a", createdAt: "now" });
			// @ts-expect-error
			await Stamped.find({ created: 1 });

			const fromSchema = model("stamped_schema", schema({ n: t.int() }), { timestamps: true });
			expectTypeOf<Infer<typeof fromSchema>>().toEqualTypeOf<{ _id: ObjectId; n: number; createdAt: Date; updatedAt: Date }>();
			expectTypeOf(Stamped.bind(client.db("x"))).toEqualTypeOf<typeof Stamped>();
		};
		expectTypeOf(check).toBeFunction();
	});

	it("follow the names, and a field turned off is gone", () => {
		const check = async () => {
			const Named = model("named", { name: t.string() }, { timestamps: { createdAt: "created", updatedAt: false } });
			expectTypeOf<Infer<typeof Named>>().toEqualTypeOf<{ _id: ObjectId; name: string; created: Date }>();
			await Named.updateOne({}, { $set: { created: new Date() } });
			// @ts-expect-error
			await Named.find({ updatedAt: { $gt: new Date() } });
			// @ts-expect-error
			await Named.find({ createdAt: { $gt: new Date() } });

			const Half = model("half", { name: t.string() }, { timestamps: { updatedAt: "modified" } });
			expectTypeOf<Infer<typeof Half>>().toEqualTypeOf<{ _id: ObjectId; name: string; createdAt: Date; modified: Date }>();

			const Off = model("off", { name: t.string() }, { timestamps: false });
			expectTypeOf<Infer<typeof Off>>().toEqualTypeOf<{ _id: ObjectId; name: string }>();
			const Db = model("db", { name: t.string() }, { collection: "other" });
			expectTypeOf<Infer<typeof Db>>().toEqualTypeOf<{ _id: ObjectId; name: string }>();
			// @ts-expect-error
			model("bad", { name: t.string() }, { timestamps: { createdAt: 3 } });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("hooks", () => {
	it("are typed from the schema, and from the timestamps for what is read", () => {
		const check = async () => {
			const Hooked = model(
				"hooked",
				{ name: t.string(), n: t.int().default(0) },
				{
					timestamps: true,
					hooks: {
						beforeCreate: async (doc) => {
							expectTypeOf(doc).toEqualTypeOf<Input<typeof Hooked>>();
							return { ...doc, name: doc.name.trim() };
						},
						afterCreate: (doc) => {
							expectTypeOf(doc).toEqualTypeOf<Infer<typeof Hooked>>();
						},
						beforeUpdate: (filter, update) => {
							expectTypeOf(filter.createdAt).not.toBeAny();
							return { ...update, $inc: { n: 1 } };
						},
						afterUpdate: (result, filter, update) => {
							expectTypeOf(result).toEqualTypeOf<UpdateResult>();
							expectTypeOf(update.$set).not.toBeAny();
						},
						beforeReplace: (filter, doc) => doc,
						afterReplace: async (result) => {
							expectTypeOf(result).toEqualTypeOf<UpdateResult>();
						},
						beforeDelete: (filter) => {},
						afterDelete: (result) => {
							expectTypeOf(result).toEqualTypeOf<{ deleted: number }>();
						},
					},
				},
			);
			expectTypeOf<Infer<typeof Hooked>>().toEqualTypeOf<{ _id: ObjectId; name: string; n: number; createdAt: Date; updatedAt: Date }>();
			// @ts-expect-error
			model("bad_hooks", { name: t.string() }, { hooks: { beforeCreate: (doc) => ({ ...doc, name: 1 }) } });
			// @ts-expect-error
			model("bad_hook_name", { name: t.string() }, { hooks: { beforeSave: (doc: unknown) => doc } });
			// @ts-expect-error
			model("bad_hook_filter", { name: t.string() }, { hooks: { beforeDelete: (filter) => void filter.nope } });
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("computed", () => {
	it("are in what is read, and nowhere else", () => {
		const check = async (client: Client) => {
			const Person = model(
				"people",
				{ first: t.string(), last: t.string() },
				{
					timestamps: true,
					computed: {
						fullName: (u) => {
							expectTypeOf(u).toEqualTypeOf<{ _id: ObjectId; first: string; last: string; createdAt: Date; updatedAt: Date }>();
							return `${u.first} ${u.last}`;
						},
						initials: (u) => [u.first[0], u.last[0]],
					},
				},
			);
			type Read = {
				_id: ObjectId;
				first: string;
				last: string;
				createdAt: Date;
				updatedAt: Date;
				fullName: string;
				initials: (string | undefined)[];
			};
			expectTypeOf<Infer<typeof Person>>().toEqualTypeOf<Read>();
			expectTypeOf<Input<typeof Person>>().toEqualTypeOf<{ _id?: ObjectId; first: string; last: string; createdAt?: Date; updatedAt?: Date }>();
			expectTypeOf(await Person.create({ first: "a", last: "b" })).toEqualTypeOf<Read>();
			expectTypeOf(await Person.create([{ first: "a", last: "b" }])).toEqualTypeOf<Read[]>();
			expectTypeOf(await Person.find()).toEqualTypeOf<Read[]>();
			expectTypeOf(await Person.find().first()).toEqualTypeOf<Read | null>();
			expectTypeOf(await Person.findOne()).toEqualTypeOf<Read | null>();
			expectTypeOf(await Person.findById("x")).toEqualTypeOf<Read | null>();
			expectTypeOf(await Person.findOneAndUpdate({}, { $set: { first: "a" } })).toEqualTypeOf<Read | null>();
			expectTypeOf(await Person.findOneAndUpdate({}, { $set: { first: "a" } }, { projection: { first: 1 } })).toEqualTypeOf<{ _id: ObjectId; first: string } | null>();
			expectTypeOf(await Person.findOneAndDelete({})).toEqualTypeOf<Read | null>();
			expectTypeOf(Person.bind(client.db("x"))).toEqualTypeOf<typeof Person>();

			expectTypeOf(await Person.find().select({ first: 1 })).toEqualTypeOf<{ _id: ObjectId; first: string }[]>();

			// not stored: not in the filter, the sort, the projection, the update or the input
			// @ts-expect-error
			await Person.find({ fullName: "a b" });
			// @ts-expect-error
			await Person.find().sort({ fullName: 1 });
			// @ts-expect-error
			await Person.find().select({ fullName: 1 });
			// @ts-expect-error
			await Person.updateOne({}, { $set: { fullName: "a" } });
			// @ts-expect-error
			await Person.create({ first: "a", last: "b", fullName: "a b" });
			// @ts-expect-error
			await Person.count({ initials: [] });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("leave the types alone when there are none", () => {
		const check = async () => {
			const Plain = model("plain_computed", { name: t.string() }, { computed: {} });
			expectTypeOf<Infer<typeof Plain>>().toEqualTypeOf<{ _id: ObjectId; name: string }>();
			const None = model("none_computed", { name: t.string() });
			expectTypeOf(await None.find()).toEqualTypeOf<{ _id: ObjectId; name: string }[]>();
			// @ts-expect-error
			model("bad_computed", { name: t.string() }, { computed: { x: (u: { nope: 1 }) => u.nope } });
			// @ts-expect-error
			model("bad_computed", { name: t.string() }, { computed: { x: 1 } });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("hooks get the stored document", () => {
		const check = () => {
			model("hooked_computed", { name: t.string() }, {
				computed: { upper: (u) => u.name.toUpperCase() },
				hooks: {
					afterCreate: (doc) => {
						expectTypeOf(doc).toEqualTypeOf<{ _id: ObjectId; name: string }>();
					},
				},
			});
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("populate", () => {
	it("swaps the type of the path and leaves the others", () => {
		const check = async () => {
			const Tag = model("tags_t", { label: t.string() });
			const Author = model("authors_t", { name: t.string() }, { computed: { shout: (a) => a.name.toUpperCase() } });
			const Post = model(
				"posts_t",
				{
					title: t.string(),
					author: t.objectId().ref(Author),
					editor: t.objectId().ref(Author).optional(),
					reviewer: t.objectId().ref(Author).nullable(),
					tags: t.array(t.objectId().ref(Tag)),
					plain: t.objectId(),
				},
				{ computed: { loud: (p) => p.title.toUpperCase() } },
			);
			type Person = { _id: ObjectId; name: string; shout: string };
			type Label = { _id: ObjectId; label: string };

			expectTypeOf(await Post.find()).items.toHaveProperty("author").toEqualTypeOf<ObjectId>();
			const [one] = await Post.find().populate("author");
			expectTypeOf(one!).toEqualTypeOf<{
				_id: ObjectId;
				title: string;
				author: Person | null;
				editor?: ObjectId;
				reviewer: ObjectId | null;
				tags: ObjectId[];
				plain: ObjectId;
				loud: string;
			}>();

			const [more] = await Post.find().populate("editor", "reviewer").populate("tags");
			expectTypeOf(more!.author).toEqualTypeOf<ObjectId>();
			expectTypeOf(more!.editor).toEqualTypeOf<Person | null | undefined>();
			expectTypeOf(more!.reviewer).toEqualTypeOf<Person | null>();
			expectTypeOf(more!.tags).toEqualTypeOf<(Label | null)[]>();
			expectTypeOf(more!.title).toEqualTypeOf<string>();

			expectTypeOf((await Post.findOne({}, { populate: ["author"] }))!.author).toEqualTypeOf<Person | null>();
			expectTypeOf((await Post.findById("x", { populate: ["tags"] }))!.tags).toEqualTypeOf<(Label | null)[]>();
			expectTypeOf((await Post.find().populate("author").first())!.author).toEqualTypeOf<Person | null>();
			expectTypeOf((await Post.findOne())!.author).toEqualTypeOf<ObjectId>();

			const [picked] = await Post.find().populate("author").select({ author: 1, title: 1 });
			expectTypeOf(picked!).toEqualTypeOf<{ _id: ObjectId; title: string; author: Person | null }>();
			const [first] = await Post.find().select({ author: 1 }).populate("author");
			expectTypeOf(first!).toEqualTypeOf<{ _id: ObjectId; author: Person | null }>();
			expectTypeOf(Post.find().populate("author")).toExtend<ModelQuery<unknown, unknown, unknown, "author">>();

			const Account = model("accounts_t", { name: t.string(), email: t.string(), passwordHash: t.string() });
			const Note = model("notes_t", { text: t.string(), author: t.objectId().ref(Account), others: t.array(t.objectId().ref(Account)) });
			const [listed] = await Note.find().populate("author", { select: ["name", "email"] });
			expectTypeOf(listed!).toEqualTypeOf<{
				_id: ObjectId;
				text: string;
				author: { _id: ObjectId; name: string; email: string } | null;
				others: ObjectId[];
			}>();
			const [dropped] = await Note.find().populate("others", { select: { passwordHash: 0 } });
			expectTypeOf(dropped!.others).toEqualTypeOf<({ _id: ObjectId; name: string; email: string } | null)[]>();
			const [kept] = await Note.find().populate("author", { select: { name: 1 } }).select({ author: 1 });
			expectTypeOf(kept!).toEqualTypeOf<{ _id: ObjectId; author: { _id: ObjectId; name: string } | null }>();
			// @ts-expect-error
			Note.find().populate("author", { select: ["nope"] });
			// @ts-expect-error
			Note.find().populate("text", { select: ["name"] });
			// @ts-expect-error
			Note.find().populate("author", { select: { nope: 1 } });
			expectTypeOf((await Note.find().populate("author", { select: ["name"] }).populate("others"))[0]!.others).toEqualTypeOf<({ _id: ObjectId; name: string; email: string; passwordHash: string } | null)[]>();

			// @ts-expect-error
			Post.find().populate("title");
			// @ts-expect-error
			Post.find().populate("plain");
			// @ts-expect-error
			Post.find().populate("nope");
			// @ts-expect-error
			await Post.findOne({}, { populate: ["title"] });
			// @ts-expect-error
			await Post.findById("x", { populate: ["plain"] });
			// @ts-expect-error
			t.objectId().ref({ name: "x" });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("swaps the type of a path inside a populated document", () => {
		const check = async () => {
			const Org = model("orgs_n", { name: t.string() });
			const Member = model("members_n", { name: t.string(), org: t.objectId().ref(Org).optional(), friends: t.array(t.objectId().ref(Org)) });
			const Article = model("articles_n", { title: t.string(), author: t.objectId().ref(Member), editor: t.objectId().ref(Member).nullable() });
			const Comment = model("comments_n", { text: t.string(), article: t.objectId().ref(Article) });
			type OrgDoc = { _id: ObjectId; name: string };

			const [deep] = await Article.find().populate("author.org");
			expectTypeOf(deep!.author).toEqualTypeOf<{ _id: ObjectId; name: string; org?: OrgDoc | null; friends: ObjectId[] } | null>();
			expectTypeOf(deep!.editor).toEqualTypeOf<ObjectId | null>();
			const [both] = await Article.find().populate("author.org", "author.friends", "editor");
			expectTypeOf(both!.author!.friends).toEqualTypeOf<(OrgDoc | null)[]>();
			expectTypeOf(both!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			expectTypeOf(both!.editor!.org).toEqualTypeOf<ObjectId | undefined>();

			const [later] = await Article.find().populate("author.org").populate("author");
			expectTypeOf(later!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			const [earlier] = await Article.find().populate("author").populate("author.org");
			expectTypeOf(earlier!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			const [flat] = await Article.find().populate("author");
			expectTypeOf(flat!.author!.org).toEqualTypeOf<ObjectId | undefined>();

			const [three] = await Comment.find().populate("article.author.org");
			expectTypeOf(three!.article!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			expectTypeOf(three!.article!.editor).toEqualTypeOf<ObjectId | null>();

			expectTypeOf((await Article.findOne({}, { populate: ["author.org"] }))!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			expectTypeOf((await Article.findById("x", { populate: ["author.friends", "editor"] }))!.author!.friends).toEqualTypeOf<(OrgDoc | null)[]>();
			expectTypeOf((await Article.find().populate("author.org").first())!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();

			const [picked] = await Article.find().populate("author.org").select({ author: 1 });
			expectTypeOf(picked!.author!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			const [named] = await Article.find().populate("author", { select: ["name", "org"] }).populate("author.org");
			expectTypeOf(named!.author).toEqualTypeOf<{ _id: ObjectId; name: string; org?: OrgDoc | null } | null>();
			const [cut] = await Article.find().populate("author.org").populate("author", { select: ["name"] });
			expectTypeOf(cut!.author).toEqualTypeOf<{ _id: ObjectId; name: string } | null>();

			// @ts-expect-error
			Article.find().populate("author.name");
			// @ts-expect-error
			Article.find().populate("author.org.name");
			// @ts-expect-error
			Article.find().populate("title.org");
			// @ts-expect-error
			Article.find().populate("author.nope");
			// @ts-expect-error
			await Article.findOne({}, { populate: ["author.name"] });
			// @ts-expect-error
			await Article.findById("x", { populate: ["author.friends.x"] });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("swaps the type of what findOneAndUpdate and findOneAndDelete give back", () => {
		const check = async () => {
			const Org = model("orgs_f", { name: t.string() });
			const Member = model("members_f", { name: t.string(), org: t.objectId().ref(Org).optional(), token: t.string().hidden() });
			const Item = model("items_f", { title: t.string(), owner: t.objectId().ref(Member), tags: t.array(t.objectId().ref(Org)) });
			type OrgDoc = { _id: ObjectId; name: string };

			const updated = await Item.findOneAndUpdate({}, { $set: { title: "a" } }, { populate: ["owner", "tags"] });
			expectTypeOf(updated!.owner).toEqualTypeOf<{ _id: ObjectId; name: string; org?: ObjectId } | null>();
			expectTypeOf(updated!.tags).toEqualTypeOf<(OrgDoc | null)[]>();
			const deep = await Item.findOneAndUpdate({}, { $set: { title: "a" } }, { populate: ["owner.org"], returnDocument: "after" });
			expectTypeOf(deep!.owner!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			const picked = await Item.findOneAndUpdate({}, { $set: { title: "a" } }, { projection: { owner: 1 }, populate: ["owner"] });
			expectTypeOf(picked!).toEqualTypeOf<{ _id: ObjectId; owner: { _id: ObjectId; name: string; org?: ObjectId } | null }>();
			const plain = await Item.findOneAndUpdate({}, { $set: { title: "a" } });
			expectTypeOf(plain!.owner).toEqualTypeOf<ObjectId>();

			const deleted = await Item.findOneAndDelete({}, { populate: ["owner.org", "tags"] });
			expectTypeOf(deleted!.owner!.org).toEqualTypeOf<OrgDoc | null | undefined>();
			expectTypeOf(deleted!.tags).toEqualTypeOf<(OrgDoc | null)[]>();
			expectTypeOf((await Item.findOneAndDelete({}))!.owner).toEqualTypeOf<ObjectId>();

			// @ts-expect-error
			await Item.findOneAndUpdate({}, { $set: { title: "a" } }, { populate: ["title"] });
			// @ts-expect-error
			await Item.findOneAndDelete({}, { populate: ["owner.token"] });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("leaves a model without references as it is", () => {
		const check = async () => {
			const Plain = model("plain_t", { name: t.string() });
			expectTypeOf(await Plain.find()).toEqualTypeOf<{ _id: ObjectId; name: string }[]>();
			// @ts-expect-error
			Plain.find().populate("name");
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("hidden fields", () => {
	it("are written and filtered, and not read unless select names them", () => {
		const check = async () => {
			const shape = { name: t.string(), passwordHash: t.string().hidden(), note: t.string().optional().hidden(), tags: t.array(t.string()) };
			const Account = model("accounts_t", shape, {
				hooks: {
					beforeCreate: (doc) => {
						expectTypeOf(doc.passwordHash).toEqualTypeOf<string>();
						return doc;
					},
					afterCreate: (doc) => {
						expectTypeOf(doc.passwordHash).toEqualTypeOf<string>();
					},
				},
				computed: {
					label: (doc) => {
						expectTypeOf(doc).toEqualTypeOf<{ _id: ObjectId; name: string; tags: string[] }>();
						// @ts-expect-error not given to computed
						doc.passwordHash;
						return doc.name;
					},
				},
			});
			type Read = { _id: ObjectId; name: string; tags: string[]; label: string };
			expectTypeOf<Infer<typeof Account>>().toEqualTypeOf<Read>();
			expectTypeOf<Infer<ReturnType<typeof schema<typeof shape>>>>().toEqualTypeOf<{ _id: ObjectId; name: string; passwordHash: string; note?: string; tags: string[] }>();
			expectTypeOf<Input<typeof Account>>().toEqualTypeOf<{ _id?: ObjectId; name: string; passwordHash: string; note?: string; tags: string[] }>();

			expectTypeOf(await Account.create({ name: "a", passwordHash: "h", tags: [] })).toEqualTypeOf<Read>();
			expectTypeOf(await Account.create([{ name: "a", passwordHash: "h", tags: [] }])).toEqualTypeOf<Read[]>();
			expectTypeOf(await Account.find()).toEqualTypeOf<Read[]>();
			expectTypeOf(await Account.findOne()).toEqualTypeOf<Read | null>();
			expectTypeOf(await Account.findById("x")).toEqualTypeOf<Read | null>();
			expectTypeOf(await Account.findOneAndUpdate({}, { $set: { passwordHash: "h" } })).toEqualTypeOf<Read | null>();
			expectTypeOf(await Account.findOneAndDelete({})).toEqualTypeOf<Read | null>();

			// @ts-expect-error
			(await Account.find())[0]!.passwordHash;
			await Account.find({ passwordHash: "h" }).sort({ passwordHash: 1 });
			await Account.updateOne({}, { $set: { passwordHash: "h" } });
			// @ts-expect-error
			await Account.create({ name: "a", tags: [] });

			expectTypeOf(await Account.find().select({ name: 1 })).toEqualTypeOf<{ _id: ObjectId; name: string }[]>();
			expectTypeOf(await Account.find().select({ name: 0 })).toEqualTypeOf<{ _id: ObjectId; tags: string[] }[]>();
			expectTypeOf(await Account.find().select({ passwordHash: 1 })).toEqualTypeOf<{ _id: ObjectId; passwordHash: string }[]>();
			expectTypeOf(await Account.find().select({ passwordHash: 1, name: 1, _id: 0 })).toEqualTypeOf<{ name: string; passwordHash: string }[]>();
			expectTypeOf(await Account.find().select({ note: 1 })).toEqualTypeOf<{ _id: ObjectId; note?: string }[]>();
			expectTypeOf(await Account.find().select({ tags: { $slice: 1 } })).toEqualTypeOf<{ _id: ObjectId; name: string; tags: string[] }[]>();
			expectTypeOf(await Account.findOneAndUpdate({}, { $set: { name: "a" } }, { projection: { passwordHash: 1 } })).toEqualTypeOf<{ _id: ObjectId; passwordHash: string } | null>();
			expectTypeOf(await Account.findOneAndUpdate({}, { $set: { name: "a" } }, { projection: { name: 0 } })).toEqualTypeOf<{ _id: ObjectId; tags: string[] } | null>();
		};
		expectTypeOf(check).toBeFunction();
	});

	it("are left out of a populated document", () => {
		const check = async () => {
			const Author = model("authors_h", { name: t.string(), token: t.string().hidden() });
			const Post = model("posts_h", { author: t.objectId().ref(Author) });
			const [post] = await Post.find().populate("author");
			expectTypeOf(post!.author).toEqualTypeOf<{ _id: ObjectId; name: string } | null>();
		};
		expectTypeOf(check).toBeFunction();
	});
});

describe("helpers that are generic over schemas and models", () => {
	it("can name Shape, Field, Schema, Model and Hooks", () => {
		const check = async () => {
			const parseBody = <S extends Shape>(s: Schema<S>, body: unknown) => s.parse(body);
			const first = <S extends Shape, X extends object>(m: Model<S, X>) => m.find().first();
			const fieldOut = <F extends Field<unknown, unknown, boolean, boolean, unknown>>(f: F): F["~out"] => f as never;
			const withHooks = <S extends Shape>(hooks: Hooks<S>) => hooks;
			const parsed = parseBody(schema({ a: t.string(), b: t.int().optional() }), {});
			expectTypeOf(parsed).toHaveProperty("a").toEqualTypeOf<string>();
			expectTypeOf(parsed).toHaveProperty("b").toEqualTypeOf<number | undefined>();
			expectTypeOf(await first(User)).toEqualTypeOf<User | null>();
			expectTypeOf(fieldOut(t.string())).toEqualTypeOf<string>();
			expectTypeOf(fieldOut(t.string().hidden())).toEqualTypeOf<string>();
			expectTypeOf(withHooks<{ a: Field<string> }>({})).toEqualTypeOf<Hooks<{ a: Field<string> }>>();
			expectTypeOf<Populated<{ a: ObjectId }, "a", { a: { x: 1 } }>>().toEqualTypeOf<{ a: { x: 1 } | null }>();
			expectTypeOf<Refs<{}>>().toEqualTypeOf<{}>();
		};
		expectTypeOf(check).toBeFunction();
	});
});
