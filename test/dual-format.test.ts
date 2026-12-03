import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	AuthenticationError,
	connect,
	DuplicateKeyError,
	Float,
	FerriteError,
	model,
	ObjectId,
	t,
	type Client,
} from "../src/index.js";
import { hasOpenssl, Pki } from "./helpers/pki.js";
import { TestServer, TOKEN } from "./helpers/server.js";

// The same calls over the JSON lines and the binary wire have to give the same results, ids apart,
// which the server makes up.
type Scenario = (client: Client) => Promise<unknown>;

const hex = (n: number) => n.toString(16).padStart(24, "0");

function scrub(value: unknown): unknown {
	if (value instanceof ObjectId) {
		return "<id>";
	}
	if (Array.isArray(value)) {
		return value.map(scrub);
	}
	if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)]));
	}
	return value;
}

const failure = (error: unknown) => {
	const e = error as FerriteError;
	return { name: e.constructor.name, code: e.code, message: e.message };
};

const scenarios: Record<string, Scenario> = {
	async crud(client) {
		const people = client.db().collection("people");
		const out: unknown[] = [];
		const { insertedId } = await people.insertOne({ name: "Ada", age: 36, score: new Float(2), at: new Date(1700000000000) });
		out.push(await people.get(insertedId));
		out.push(await people.insertMany([{ name: "Bob", age: 30 }, { name: "Cy", age: 17, tags: ["new"] }, { name: "Di", age: 52 }]));
		out.push(await people.find({ age: { $gt: 18 } }).sort({ age: -1 }).skip(1).limit(2));
		out.push(await people.find({}, { projection: { name: 1 } }).sort({ name: 1 }));
		out.push(await people.findOne({ name: "Cy" }));
		out.push(await people.count({ age: { $lt: 40 } }));
		out.push(await people.updateOne({ name: "Ada" }, { $inc: { age: 1 }, $set: { "address.city": "Leeds" } }));
		out.push(await people.updateMany({}, { $push: { tags: "all" } }));
		out.push(await people.updateOne({ name: "Zed" }, { $set: { age: 1 } }, { upsert: true }));
		out.push(await people.findOneAndUpdate({ name: "Bob" }, { $set: { age: 31 } }, { returnDocument: "after" }));
		out.push(await people.replaceOne({ name: "Cy" }, { name: "Cy", age: 18 }));
		out.push(await people.distinct("name"));
		out.push(await people.deleteOne({ name: "Di" }));
		out.push(await people.deleteMany({ age: { $lt: 20 } }));
		out.push(await people.find().sort({ name: 1 }));
		return out;
	},

	async aggregate(client) {
		const sales = client.db().collection("sales");
		await sales.insertMany(
			Array.from({ length: 60 }, (_, n) => ({ region: ["n", "s", "e"][n % 3], qty: n, price: n % 4 === 0 ? new Float(n) : n + 0.5, at: new Date(1700000000000 + n * 86_400_000) })),
		);
		return [
			await sales.aggregate([{ $group: { _id: "$region", total: { $sum: "$qty" }, avg: { $avg: "$price" }, first: { $min: "$at" } } }, { $sort: { _id: 1 } }]),
			await sales.aggregate([{ $match: { qty: { $gte: 50 } } }, { $sort: { qty: -1 } }, { $limit: 3 }, { $project: { qty: 1, at: 1 } }]),
			await sales.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]),
		];
	},

	async dates(client) {
		const dates = client.db().collection("dates");
		const values = [new Date(0), new Date(-1), new Date(1700000000123), new Date(-62135596800000), new Date(8.64e15), new Date(-8.64e15)];
		await dates.insertMany(values.map((at, n) => ({ n, at, list: [at], nested: { at } })));
		return [
			await dates.find().sort({ n: 1 }),
			await dates.find({ at: { $gte: new Date(0) } }).sort({ at: 1 }),
			await dates.count({ at: new Date(1700000000123) }),
			await dates.distinct("at"),
		];
	},

	async objectIds(client) {
		const things = client.db().collection("things");
		const ids = [1, 2, 3].map((n) => new ObjectId(hex(n)));
		await things.insertMany(ids.map((_id, n) => ({ _id, n, ref: ids[0], refs: ids, nested: { ref: ids[2] } })));
		return [
			await things.find({ _id: { $in: [ids[0], ids[2]] } }).sort({ n: 1 }),
			await things.get(ids[1]!),
			await things.count({ ref: ids[0] }),
			await things.deleteOne({ _id: ids[1] }),
			await things.distinct("nested.ref"),
			(await things.insertOne({ n: 9 })).insertedId instanceof ObjectId,
		];
	},

	async numbers(client) {
		const nums = client.db().collection("nums");
		const doc = {
			int: 7,
			neg: -7,
			zero: 0,
			float: 1.5,
			wholeFloat: new Float(3),
			negZero: new Float(-0),
			tiny: 1e-300,
			huge: 1.7976931348623157e308,
			big: 9223372036854775807n,
			small: -9223372036854775808n,
			edge: 9007199254740993n,
			safe: 9007199254740991,
			p62: 2 ** 62,
			list: [1, new Float(1), 1.25, 2n ** 53n, -(2n ** 53n)],
		};
		const { insertedId } = await nums.insertOne(doc);
		const out: unknown[] = [await nums.get(insertedId)];
		await nums.updateOne({ _id: insertedId }, { $inc: { int: 1, edge: 1, float: 1 } });
		out.push(await nums.get(insertedId));
		out.push(await nums.count({ wholeFloat: new Float(3) }), await nums.count({ int: 8 }), await nums.count({ big: 9223372036854775807n }));
		return out;
	},

	async strings(client) {
		const text = client.db().collection("text");
		const strings = ["", "héllo wörld", "日本語", "😀 emoji", "tab\tquote\"back\\slash\nnewline\0nul", "x".repeat(100_000)];
		await text.insertMany(strings.map((s, n) => ({ n, s, [s.slice(0, 10) || "empty"]: s, nested: [[s], { s }] })));
		return [await text.find().sort({ n: 1 }), await text.count({ s: "日本語" })];
	},

	async shapes(client) {
		const odd = client.db().collection("odd");
		await odd.insertOne({ n: 1, nul: null, yes: true, no: false, emptyDoc: {}, emptyList: [], deep: { a: { b: { c: [[], [[]], [{ d: null }]] } } }, mixed: [1, "a", null, true, { x: 1 }, [2], new Date(5)] });
		await odd.insertOne(JSON.parse('{"n":2,"__proto__":{"a":1}}'));
		return [await odd.find().sort({ n: 1 }), await odd.count({ nul: null })];
	},

	async errors(client) {
		const things = client.db().collection("unique");
		await things.createIndex("email", { unique: true });
		await things.insertOne({ email: "a@x.dev" });
		return [
			await things.insertOne({ email: "a@x.dev" }).catch(failure),
			await client.command({ cmd: "nope" }).catch(failure),
			await things.find({ $bad: 1 }).toArray().catch(failure),
			await things.insertMany([{ email: "b@x.dev" }, { email: "b@x.dev" }]).catch(failure),
			await things.count(),
		];
	},

	async bigBatches(client) {
		const rows = client.db().collection("rows");
		const docs = Array.from({ length: 5000 }, (_, n) => ({ n, name: `user${n}`, score: n % 7 === 0 ? new Float(n) : n / 4, big: BigInt(n) * 2_000_000_000_000n, at: new Date(1700000000000 + n * 1000), tags: ["a", "b", `t${n % 10}`], address: { city: "Leeds", zip: n } }));
		const inserted = await rows.insertMany(docs);
		const found = await rows.find().sort({ n: 1 });
		const pieces = await Promise.all(Array.from({ length: 50 }, (_, k) => rows.find({ n: { $gte: k * 100, $lt: k * 100 + 100 } }).sort({ n: 1 })));
		return [inserted.insertedIds.length, found, pieces, await rows.count(), await rows.deleteMany({ n: { $gte: 2500 } })];
	},

	async models(client) {
		const Item = model(
			"items",
			{ name: t.string(), qty: t.int(), price: t.float(), big: t.bigint().optional(), born: t.date(), owner: t.objectId().optional(), tags: t.array(t.string()), dims: t.array(t.float()).optional() },
			{ db: client },
		);
		const owner = new ObjectId(hex(77));
		const made = await Item.create({ name: "bolt", qty: 3, price: 2, big: 2n ** 60n, born: new Date(1700000000000), owner, tags: ["a"], dims: [1, 2.5] });
		await Item.insertMany([
			{ name: "nut", qty: 10, price: 0.5, born: new Date(5), tags: [] },
			{ name: "gear", qty: 1, price: 9, born: new Date(6), tags: ["x", "y"] },
		]);
		return [
			scrub(made),
			scrub(await Item.find({ price: { $gte: 1 } }).sort({ name: 1 })),
			scrub(await Item.findOne({ owner })),
			await Item.updateOne({ name: "nut" }, { $inc: { qty: 1, price: 1 } }),
			scrub(await Item.find().sort({ qty: -1 }).limit(2)),
			await Item.aggregate([{ $group: { _id: null, qty: { $sum: "$qty" }, price: { $sum: "$price" } } }]),
		];
	},
};

describe("the same calls over JSON lines and the binary wire", () => {
	let server: TestServer;

	beforeAll(async () => {
		server = await TestServer.start();
	});

	afterAll(async () => {
		await server.stop();
	});

	describe.each([{ tagFloats: false }, { tagFloats: true }])("tagFloats $tagFloats", ({ tagFloats }) => {
		test.each(Object.keys(scenarios))("%s", async (name) => {
			const results: unknown[] = [];
			for (const format of ["json", "binary"] as const) {
				const client = await connect(server.uri(`/${name}_${format}_${tagFloats}`), { format, tagFloats, setDefault: false });
				try {
					results.push(scrub(await scenarios[name]!(client)));
				} finally {
					await client.close();
				}
			}
			expect(results[1]).toStrictEqual(results[0]);
		});
	});

	test("what comes back has the right types over binary", async () => {
		const client = await connect(server.uri("/types?format=binary"), { setDefault: false });
		const things = client.db().collection("things");
		const { insertedId } = await things.insertOne({ i: 1, f: new Float(1), big: 2n ** 62n, at: new Date(5) });
		const doc = (await things.get(insertedId))!;
		expect(insertedId).toBeInstanceOf(ObjectId);
		expect(doc._id).toBeInstanceOf(ObjectId);
		expect(doc.at).toBeInstanceOf(Date);
		expect(doc.big).toBe(2n ** 62n);
		expect(await things.count({ f: new Float(1) })).toBe(1);
		await client.close();
	});

	test("a message the server refuses is its typed error, and the connection is still there", async () => {
		const client = await connect(server.uri("/refused?format=binary"), { setDefault: false, poolSize: 1 });
		const things = client.db().collection("things");
		await things.createIndex("n", { unique: true });
		await things.insertOne({ n: 1 });
		const duplicate = await things.insertOne({ n: 1 }).catch((e) => e);
		expect(duplicate).toBeInstanceOf(DuplicateKeyError);
		expect(await things.count()).toBe(1);
		await client.close();
	});
});

describe("logins over both formats", () => {
	let server: TestServer;
	const password = "a long password";

	beforeAll(async () => {
		server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN } });
		const admin = await connect(server.uri(`/?token=${encodeURIComponent(TOKEN)}`), { setDefault: false });
		await admin.createUser({ user: "boss", password, role: "admin" });
		await admin.createUser({ user: "shopper", password, grants: [{ db: "shop", role: "readWrite" }] });
		await admin.close();
	});

	afterAll(async () => {
		await server.stop();
	});

	test.each(["json", "binary"] as const)("token, SCRAM and a wrong password with %s", async (format) => {
		const viaToken = await connect(server.uri(`/shop?token=${encodeURIComponent(TOKEN)}`), { format, setDefault: false });
		await viaToken.db().collection("c").insertOne({ format });
		await viaToken.close();

		const viaScram = await connect(server.uri("/shop"), { format, user: "shopper", password, setDefault: false });
		expect(await viaScram.db().collection("c").count({ format })).toBe(1);
		await viaScram.close();

		const wrong = await connect(server.uri("/shop"), { format, user: "shopper", password: "not the password", setDefault: false }).catch((e) => e);
		expect(wrong).toBeInstanceOf(AuthenticationError);
	});
});

describe.skipIf(!hasOpenssl)("tls over both formats", () => {
	test.each(["json", "binary"] as const)("%s", async (format) => {
		const pki = new Pki();
		const { cert, key } = pki.issue("server");
		const server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN, FERRITE_TLS_CERT: cert, FERRITE_TLS_KEY: key } });
		try {
			const client = await connect(server.uri(`/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}&token=${encodeURIComponent(TOKEN)}`), { format, setDefault: false });
			await client.db().collection("c").insertOne({ n: 1, at: new Date(5) });
			expect(await client.db().collection("c").find()).toMatchObject([{ n: 1, at: new Date(5) }]);
			await client.close();
		} finally {
			await server.stop();
			pki.cleanup();
		}
	});
});
