import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
	BadRequestError,
	connect,
	DuplicateKeyError,
	Float,
	InvalidError,
	ObjectId,
	type Client,
	type Collection,
	type Document,
} from "../src/index.js";
import { TestServer } from "./helpers/server.js";

let server: TestServer;
let client: Client;
let people: Collection;
let n = 0;

beforeAll(async () => {
	server = await TestServer.start();
	client = await connect(server.uri("/shop"));
});

afterAll(async () => {
	await client.close();
	await server.stop();
});

// a collection of its own for each test
beforeEach(() => {
	people = client.db().collection(`people${n++}`);
});

describe("insert and read", () => {
	test("insertOne gives the id, and the document comes back typed", async () => {
		const at = new Date(1700000000000);
		const { insertedId } = await people.insertOne({ name: "Ada", age: 36, score: new Float(2), ratio: 0.5, at, tags: ["a", "b"], address: { city: "Leeds" } });
		expect(insertedId).toBeInstanceOf(ObjectId);
		const doc = await people.get(insertedId);
		expect(doc).toMatchObject({ name: "Ada", age: 36, score: 2, ratio: 0.5, at, tags: ["a", "b"], address: { city: "Leeds" } });
		expect(doc!._id.equals(insertedId)).toBe(true);
		expect(await people.get(insertedId.hex)).toEqual(doc);
	});

	test("an _id of our own is kept, and taken twice is a duplicate", async () => {
		const _id = new ObjectId("0123456789abcdef01234567");
		expect((await people.insertOne({ _id, a: 1 })).insertedId.equals(_id)).toBe(true);
		const error = await people.insertOne({ _id, a: 2 }).catch((e) => e);
		expect(error).toBeInstanceOf(DuplicateKeyError);
		expect(error.code).toBe("duplicate");
	});

	test("insertMany is one request and gives the ids in order", async () => {
		const { insertedIds } = await people.insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
		expect(insertedIds).toHaveLength(3);
		const docs = await people.find().sort({ n: 1 });
		expect(docs.map((d) => d._id.hex)).toEqual(insertedIds.map((id) => id.hex));
		await expect(people.insertMany([])).rejects.toBeInstanceOf(BadRequestError);
	});

	test("insertMany is all or nothing", async () => {
		await people.createIndex("email", { unique: true });
		await people.insertOne({ email: "a@x" });
		await expect(people.insertMany([{ email: "b@x" }, { email: "a@x" }])).rejects.toBeInstanceOf(DuplicateKeyError);
		expect(await people.count()).toBe(1);
	});

	test("Int and Float keep their type through a read and a write back", async () => {
		const { insertedId } = await people.insertOne({ i: 1, f: new Float(1), big: 9007199254740993n, maxInt: 9223372036854775807n });
		const raw = await client.command({ cmd: "get", collection: people.name, id: insertedId, db: "shop" });
		expect(raw.doc).toMatchObject({ i: 1, f: 1, big: 9007199254740993n, maxInt: 9223372036854775807n });

		const tagged = await connect(server.uri("/shop?tagFloats=true"));
		try {
			const doc = (await tagged.db().collection(people.name).get(insertedId))!;
			expect(doc.i).toBe(1);
			expect(doc.f).toBeInstanceOf(Float);
			expect(doc.big).toBe(9007199254740993n);
			// write the whole document back: the Float stays a Float and the Int an Int
			await tagged.db().collection(people.name).replaceOne({ _id: insertedId }, doc as never);
			const types = await tagged.db().collection(people.name).aggregate([{ $project: { i: { $type: "$i" }, f: { $type: "$f" } } }]);
			expect(types[0]).toMatchObject({ i: "int", f: "double" });
		} finally {
			await tagged.close();
		}
	});

	test("get on a missing id is null", async () => {
		expect(await people.get(new ObjectId("0123456789abcdef01234567"))).toBeNull();
	});

	test("count and findOne", async () => {
		await people.insertMany([{ n: 1, g: "a" }, { n: 2, g: "a" }, { n: 3, g: "b" }]);
		expect(await people.count()).toBe(3);
		expect(await people.count({ g: "a" })).toBe(2);
		expect(await people.findOne({ n: 3 })).toMatchObject({ g: "b" });
		expect(await people.findOne({ n: 9 })).toBeNull();
		expect(await people.findOne({ g: "a" }, { sort: { n: -1 } })).toMatchObject({ n: 2 });
	});

	test("a collection that is not there is empty", async () => {
		const none = client.db().collection("never_made");
		expect(await none.find()).toEqual([]);
		expect(await none.count()).toBe(0);
		expect(await none.findOne()).toBeNull();
	});
});

describe("find", () => {
	beforeEach(async () => {
		await people.insertMany(Array.from({ length: 10 }, (_, i) => ({ n: i, even: i % 2 === 0, name: `p${i}`, a: { b: i } })));
	});

	test("it is lazy, awaitable and chainable", async () => {
		const query = people.find({ even: true });
		expect(typeof query.then).toBe("function");
		const docs = await query.sort({ n: -1 }).skip(1).limit(2);
		expect(docs.map((d) => d.n)).toEqual([6, 4]);
		expect((await people.find({ even: true }).sort({ n: 1 }).toArray()).map((d) => d.n)).toEqual([0, 2, 4, 6, 8]);
	});

	test("options in the call, and a projection", async () => {
		const docs = await people.find({}, { sort: { n: 1 }, limit: 3, skip: 2, projection: { n: 1, _id: 0 } });
		expect(docs).toEqual([{ n: 2 }, { n: 3 }, { n: 4 }]);
		const named = await people.find({ n: 5 }).project({ name: 1 });
		expect(Object.keys(named[0]!).sort()).toEqual(["_id", "name"]);
		const hidden = await people.find({ n: 5 }).project({ a: 0, even: 0 });
		expect(Object.keys(hidden[0]!).sort()).toEqual(["_id", "n", "name"]);
	});

	test("a sort on two fields keeps the order given", async () => {
		const docs = await people.find({}).sort({ even: -1, n: -1 });
		expect(docs.map((d) => d.n)).toEqual([8, 6, 4, 2, 0, 9, 7, 5, 3, 1]);
		const pairs = await people.find().sort([["even", 1], ["n", 1]]);
		expect(pairs.map((d) => d.n)).toEqual([1, 3, 5, 7, 9, 0, 2, 4, 6, 8]);
	});

	test("query.count ignores skip and limit", async () => {
		expect(await people.find({ even: true }).skip(1).limit(1).count()).toBe(5);
	});

	test("a query that is awaited twice is sent twice", async () => {
		const query = people.find({ n: 1 });
		expect(await query).toHaveLength(1);
		await people.deleteMany({});
		expect(await query).toHaveLength(0);
	});

	test("filters with operators, paths and regex", async () => {
		expect(await people.count({ n: { $gte: 3, $lt: 6 } })).toBe(3);
		expect(await people.count({ "a.b": 4 })).toBe(1);
		expect(await people.count({ name: { $regex: "^p[12]$" } })).toBe(2);
		expect(await people.count({ $or: [{ n: 1 }, { n: 2 }] })).toBe(2);
	});

	test("a bad filter is an InvalidError", async () => {
		await expect(people.find({ n: { $nope: 1 } })).rejects.toBeInstanceOf(InvalidError);
	});
});

describe("update and replace", () => {
	beforeEach(async () => {
		await people.insertMany([{ n: 1, g: "a" }, { n: 2, g: "a" }, { n: 3, g: "b" }]);
	});

	test("updateOne changes one, updateMany all", async () => {
		expect(await people.updateOne({ g: "a" }, { $set: { done: true } })).toEqual({ count: 1 });
		expect(await people.count({ done: true })).toBe(1);
		expect(await people.updateMany({ g: "a" }, { $inc: { n: 10 } })).toEqual({ count: 2 });
		expect((await people.find({ g: "a" }).sort({ n: 1 })).map((d) => d.n)).toEqual([11, 12]);
		expect(await people.updateMany({ g: "zzz" }, { $set: { x: 1 } })).toEqual({ count: 0 });
	});

	test("upsert says what it inserted", async () => {
		const result = await people.updateOne({ n: 99 }, { $set: { g: "new" } }, { upsert: true });
		expect(result.count).toBe(1);
		expect(result.upsertedId).toBeInstanceOf(ObjectId);
		expect(await people.get(result.upsertedId!)).toMatchObject({ n: 99, g: "new" });
		const again = await people.updateOne({ n: 99 }, { $set: { g: "again" } }, { upsert: true });
		expect(again).toEqual({ count: 1 });
	});

	test("arrayFilters", async () => {
		const { insertedId } = await people.insertOne({ scores: [{ s: 1, ok: false }, { s: 5, ok: false }, { s: 9, ok: false }] });
		await people.updateOne({ _id: insertedId }, { $set: { "scores.$[hi].ok": true } }, { arrayFilters: [{ "hi.s": { $gt: 4 } }] });
		const doc = await people.get(insertedId);
		expect(doc!.scores).toEqual([{ s: 1, ok: false }, { s: 5, ok: true }, { s: 9, ok: true }]);
	});

	test("replaceOne keeps the _id", async () => {
		const doc = (await people.findOne({ n: 3 }))!;
		expect(await people.replaceOne({ n: 3 }, { brand: "new" })).toEqual({ count: 1 });
		const after = (await people.get(doc._id))!;
		expect(after).toEqual({ _id: doc._id, brand: "new" });
		expect(await people.replaceOne({ n: 404 }, { x: 1 })).toEqual({ count: 0 });
		const upserted = await people.replaceOne({ n: 404 }, { n: 404, x: 1 }, { upsert: true });
		expect(upserted.upsertedId).toBeInstanceOf(ObjectId);
	});

	test("a bad update is an error and changes nothing", async () => {
		await expect(people.updateMany({}, { $inc: { g: 1 } })).rejects.toBeInstanceOf(InvalidError);
		expect(await people.count({ g: "a" })).toBe(2);
	});

	test("a unique index refuses the update that would clash", async () => {
		await people.createIndex("n", { unique: true });
		await expect(people.updateOne({ n: 3 }, { $set: { n: 1 } })).rejects.toBeInstanceOf(DuplicateKeyError);
		expect(await people.count({ n: 3 })).toBe(1);
	});
});

describe("delete", () => {
	beforeEach(async () => {
		await people.insertMany([{ n: 1, g: "a" }, { n: 2, g: "a" }, { n: 3, g: "b" }]);
	});

	test("deleteOne by filter, and by id", async () => {
		expect(await people.deleteOne({ g: "a" })).toEqual({ deleted: 1 });
		expect(await people.count()).toBe(2);
		const doc = (await people.findOne({ n: 3 }))!;
		expect(await people.deleteOne(doc._id)).toEqual({ deleted: 1 });
		expect(await people.deleteOne(doc._id)).toEqual({ deleted: 0 });
		expect(await people.count()).toBe(1);
	});

	test("deleteMany", async () => {
		expect(await people.deleteMany({ g: "a" })).toEqual({ deleted: 2 });
		expect(await people.deleteMany({})).toEqual({ deleted: 1 });
		expect(await people.count()).toBe(0);
	});
});

describe("find and modify", () => {
	beforeEach(async () => {
		await people.insertMany([{ n: 1, g: "a" }, { n: 2, g: "a" }, { n: 3, g: "b" }]);
	});

	test("findOneAndUpdate gives the document before, or after", async () => {
		const before = await people.findOneAndUpdate({ n: 1 }, { $inc: { n: 100 } });
		expect(before).toMatchObject({ n: 1 });
		const after = await people.findOneAndUpdate({ n: 101 }, { $inc: { n: 1 } }, { returnDocument: "after" });
		expect(after).toMatchObject({ n: 102 });
		expect(await people.findOneAndUpdate({ n: 5000 }, { $set: { x: 1 } })).toBeNull();
	});

	test("with sort, upsert and projection", async () => {
		const first = await people.findOneAndUpdate({ g: "a" }, { $set: { hit: true } }, { sort: { n: -1 }, returnDocument: "after", projection: { n: 1 } });
		expect(first).toEqual({ _id: expect.any(ObjectId), n: 2 });
		expect(await people.count({ hit: true })).toBe(1);
		const made = await people.findOneAndUpdate({ n: 77 }, { $set: { made: true } }, { upsert: true, returnDocument: "after" });
		expect(made).toMatchObject({ n: 77, made: true });
		expect(await people.findOneAndUpdate({ n: 78 }, { $set: { made: true } }, { upsert: true })).toBeNull();
	});

	test("findOneAndDelete", async () => {
		expect(await people.findOneAndDelete({ g: "a" }, { sort: { n: 1 } })).toMatchObject({ n: 1 });
		expect(await people.count()).toBe(2);
		expect(await people.findOneAndDelete({ n: 5000 })).toBeNull();
	});

	test("it is atomic: concurrent counters lose no update", async () => {
		const { insertedId } = await people.insertOne({ counter: 0 });
		await Promise.all(Array.from({ length: 50 }, () => people.findOneAndUpdate({ _id: insertedId }, { $inc: { counter: 1 } })));
		expect((await people.get(insertedId))!.counter).toBe(50);
	});
});

describe("distinct and aggregate", () => {
	beforeEach(async () => {
		await people.insertMany([
			{ n: 1, g: "a", tags: ["x", "y"] },
			{ n: 2, g: "a", tags: ["y"] },
			{ n: 3, g: "b" },
		]);
	});

	test("distinct", async () => {
		expect(await people.distinct("g")).toEqual(["a", "b"]);
		expect(await people.distinct("tags")).toEqual(["x", "y"]);
		expect(await people.distinct("n", { g: "a" })).toEqual([1, 2]);
	});

	test("aggregate", async () => {
		const out = await people.aggregate([{ $group: { _id: "$g", total: { $sum: "$n" }, people: { $sum: 1 } } }, { $sort: { _id: 1 } }]);
		expect(out).toEqual([
			{ _id: "a", total: 3, people: 2 },
			{ _id: "b", total: 3, people: 1 },
		]);
	});
});

describe("indexes and drop", () => {
	test("createIndex, listIndexes and dropIndex", async () => {
		await people.insertOne({ a: 1, b: 2 });
		expect(await people.createIndex("a")).toBe(true);
		expect(await people.createIndex(["a", "b"], { unique: true })).toBe(true);
		expect(await people.createIndex("a")).toBe(false);
		const indexes = await people.listIndexes();
		expect(indexes).toContainEqual({ fields: ["a"], unique: false });
		expect(indexes).toContainEqual({ fields: ["a", "b"], unique: true });
		expect(await people.dropIndex("a")).toBe(true);
		expect(await people.dropIndex("a")).toBe(false);
		expect(await people.dropIndex(["a", "b"])).toBe(true);
		expect(await people.listIndexes()).toEqual([]);
	});

	test("a unique index over duplicates fails", async () => {
		await people.insertMany([{ a: 1 }, { a: 1 }]);
		await expect(people.createIndex("a", { unique: true })).rejects.toBeInstanceOf(DuplicateKeyError);
	});

	test("a unique index refuses a second document", async () => {
		await people.createIndex("email", { unique: true });
		await people.insertOne({ email: "a@x" });
		const error = await people.insertOne({ email: "a@x" }).catch((e) => e);
		expect(error).toBeInstanceOf(DuplicateKeyError);
		expect(error.code).toBe("duplicate_key");
	});

	test("drop", async () => {
		await people.insertOne({ a: 1 });
		expect(await client.db().listCollections()).toContain(people.name);
		expect(await people.drop()).toBe(true);
		expect(await people.drop()).toBe(false);
		expect(await client.db().listCollections()).not.toContain(people.name);
		expect(await people.count()).toBe(0);
	});
});

describe("databases", () => {
	test("two databases with the same collection stay apart", async () => {
		const a = client.db("alpha").collection("things");
		const b = client.db("beta").collection("things");
		await a.insertOne({ in: "alpha" });
		await b.insertMany([{ in: "beta" }, { in: "beta" }]);
		expect((await a.find()).map((d) => d.in)).toEqual(["alpha"]);
		expect(await b.count()).toBe(2);
		expect(await Promise.all([a.count(), b.count(), a.count(), b.count()])).toEqual([1, 2, 1, 2]);
		expect(await client.listDatabases()).toEqual(expect.arrayContaining(["alpha", "beta", "shop"]));
	});

	test("listCollections, compact and drop", async () => {
		const db = client.db("scratch");
		await db.collection("one").insertOne({ a: 1 });
		await db.collection("two").insertOne({ a: 1 });
		expect(await db.listCollections()).toEqual(["one", "two"]);
		await db.compact();
		expect(await db.collection("one").count()).toBe(1);
		expect(await db.drop()).toBe(2);
		expect(await db.listCollections()).toEqual([]);
		expect(await client.listDatabases()).not.toContain("scratch");
	});

	test("db() takes the name of the connection string, and fails without one", async () => {
		expect(client.db().name).toBe("shop");
		expect(client.db("other").name).toBe("other");
		const bare = await connect(server.uri());
		try {
			expect(() => bare.db()).toThrow(/no database name/);
			expect(await bare.listDatabases()).toContain("shop");
			await expect(bare.command({ cmd: "listCollections" })).rejects.toBeInstanceOf(BadRequestError);
			expect(await bare.db("shop").listCollections()).toBeInstanceOf(Array);
		} finally {
			await bare.close();
		}
	});

	test("a bad database name fails connect", async () => {
		await expect(connect(server.uri("/admin"))).rejects.toMatchObject({ code: "invalid" });
	});
});

describe("raw commands", () => {
	test("command sends any request and gives the reply", async () => {
		const reply = await client.command({ cmd: "insert", collection: people.name, doc: { raw: true } });
		expect(reply.ok).toBe(true);
		expect(reply.id).toBeInstanceOf(ObjectId);
		await expect(client.command({ cmd: "nope" })).rejects.toBeInstanceOf(BadRequestError);
	});

	test("the dates and ids a document holds are read back as Date and ObjectId", async () => {
		const ref = new ObjectId("0123456789abcdef01234567");
		const when = new Date(0);
		const { insertedId } = await people.insertOne({ ref, when, list: [ref, when] });
		const doc = (await people.get(insertedId)) as Document;
		expect(doc.ref).toBeInstanceOf(ObjectId);
		expect(doc.when).toEqual(when);
		expect(doc.list).toEqual([ref, when]);
	});

	test("what can't be sent fails before it is", async () => {
		await expect(people.insertOne({ bad: Number.NaN })).rejects.toBeInstanceOf(RangeError);
		await expect(people.insertOne({ bad: () => 1 })).rejects.toBeInstanceOf(TypeError);
		expect(await people.count()).toBe(0);
	});
});
