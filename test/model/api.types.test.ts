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
			// @ts-expect-error a date, not a string
			await Stamped.create({ name: "a", createdAt: "now" });
			// @ts-expect-error not a field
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
			// @ts-expect-error turned off
			await Named.find({ updatedAt: { $gt: new Date() } });
			// @ts-expect-error renamed
			await Named.find({ createdAt: { $gt: new Date() } });

			const Half = model("half", { name: t.string() }, { timestamps: { updatedAt: "modified" } });
			expectTypeOf<Infer<typeof Half>>().toEqualTypeOf<{ _id: ObjectId; name: string; createdAt: Date; modified: Date }>();

			const Off = model("off", { name: t.string() }, { timestamps: false });
			expectTypeOf<Infer<typeof Off>>().toEqualTypeOf<{ _id: ObjectId; name: string }>();
			const Db = model("db", { name: t.string() }, { collection: "other" });
			expectTypeOf<Infer<typeof Db>>().toEqualTypeOf<{ _id: ObjectId; name: string }>();
			// @ts-expect-error the names are strings or false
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
			// @ts-expect-error a number is not a name
			model("bad_hooks", { name: t.string() }, { hooks: { beforeCreate: (doc) => ({ ...doc, name: 1 }) } });
			// @ts-expect-error not a hook
			model("bad_hook_name", { name: t.string() }, { hooks: { beforeSave: (doc: unknown) => doc } });
			// @ts-expect-error not a field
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
			expectTypeOf(await Person.findOneAndDelete({})).toEqualTypeOf<Read | null>();
			expectTypeOf(Person.bind(client.db("x"))).toEqualTypeOf<typeof Person>();

			// select gives stored fields only
			expectTypeOf(await Person.find().select({ first: 1 })).toEqualTypeOf<{ _id: ObjectId; first: string }[]>();

			// not stored: not in the filter, the sort, the projection, the update or the input
			// @ts-expect-error not a field
			await Person.find({ fullName: "a b" });
			// @ts-expect-error not a field
			await Person.find().sort({ fullName: 1 });
			// @ts-expect-error not a field
			await Person.find().select({ fullName: 1 });
			// @ts-expect-error not a field
			await Person.updateOne({}, { $set: { fullName: "a" } });
			// @ts-expect-error not a field
			await Person.create({ first: "a", last: "b", fullName: "a b" });
			// @ts-expect-error not a field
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
			// @ts-expect-error the functions take the document
			model("bad_computed", { name: t.string() }, { computed: { x: (u: { nope: 1 }) => u.nope } });
			// @ts-expect-error not a function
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

			// select keeps the populated types, in either order
			const [picked] = await Post.find().populate("author").select({ author: 1, title: 1 });
			expectTypeOf(picked!).toEqualTypeOf<{ _id: ObjectId; title: string; author: Person | null }>();
			const [first] = await Post.find().select({ author: 1 }).populate("author");
			expectTypeOf(first!).toEqualTypeOf<{ _id: ObjectId; author: Person | null }>();
			expectTypeOf(Post.find().populate("author")).toExtend<ModelQuery<unknown, unknown, unknown, "author">>();

			// not a reference
			// @ts-expect-error title is not a reference
			Post.find().populate("title");
			// @ts-expect-error plain is not a reference
			Post.find().populate("plain");
			// @ts-expect-error no such path
			Post.find().populate("nope");
			// @ts-expect-error not a reference
			await Post.findOne({}, { populate: ["title"] });
			// @ts-expect-error not a reference
			await Post.findById("x", { populate: ["plain"] });
			// @ts-expect-error a reference needs a model
			t.objectId().ref({ name: "x" });
		};
		expectTypeOf(check).toBeFunction();
	});

	it("leaves a model without references as it is", () => {
		const check = async () => {
			const Plain = model("plain_t", { name: t.string() });
			expectTypeOf(await Plain.find()).toEqualTypeOf<{ _id: ObjectId; name: string }[]>();
			// @ts-expect-error nothing to populate
			Plain.find().populate("name");
		};
		expectTypeOf(check).toBeFunction();
	});
});
