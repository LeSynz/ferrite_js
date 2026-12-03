import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BadRequestError, connect, Float, model, ObjectId, t, ValidationError, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";
import { users } from "./fixtures.js";

describe("a model against the server", () => {
	let server: TestServer;
	let client: Client;
	const User = users();

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/shop"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("creates, finds, updates and deletes", async () => {
		const ada = await User.create({ name: " Ada ", email: "ADA@X.dev", tags: ["admin"] });
		expect(ada).toMatchObject({ name: "Ada", email: "ada@x.dev", score: 0, tags: ["admin"] });
		expect(ada._id).toBeInstanceOf(ObjectId);
		expect(ada.createdAt).toEqual(new Date(1700000000000));
		await User.create({ name: "Bob", email: "bob@x.dev", age: 30, tags: [] });
		await User.create({ name: "Cy", email: "cy@x.dev", age: 17, tags: ["new"] });

		const adults = await User.find({ age: { $gt: 18 } }).sort({ name: 1 }).limit(10);
		expect(adults.map((u) => u.name)).toEqual(["Bob"]);
		expect(await User.findOne({ email: "ada@x.dev" })).toEqual(ada);
		expect(await User.count()).toBe(3);
		expect(await User.exists({ name: "Cy" })).toBe(true);
		expect(await User.exists({ name: "Nobody" })).toBe(false);

		expect(await User.updateOne({ email: "ada@x.dev" }, { $inc: { score: 1 }, $set: { name: "  Ada L  " } })).toEqual({ count: 1 });
		const after = await User.findOne({ email: "ada@x.dev" });
		expect(after).toMatchObject({ name: "Ada L", score: 1 });
		expect(await User.updateMany({}, { $push: { tags: "all" } })).toEqual({ count: 3 });
		expect((await User.findById(ada._id))!.tags).toEqual(["admin", "all"]);

		expect(await User.deleteOne({ email: "cy@x.dev" })).toEqual({ deleted: 1 });
		expect(await User.deleteMany({ age: { $exists: false } })).toEqual({ deleted: 1 });
		expect(await User.count()).toBe(1);
		await User.drop();
		expect(await User.count()).toBe(0);
	});

	it("rejects a bad document with every issue, and sends nothing", async () => {
		const bad = User.create({ name: 3, email: undefined, tags: "x", extra: 1 } as never);
		await expect(bad).rejects.toBeInstanceOf(ValidationError);
		const error = (await bad.catch((e: unknown) => e)) as ValidationError;
		expect(error.issues.map((i) => i.path).sort()).toEqual(["email", "extra", "name", "tags"]);
		expect(await User.count()).toBe(0);

		await expect(User.create([{ name: "ok", email: "a@x.dev", tags: [] }, { email: "b@x.dev", tags: [] }] as never)).rejects.toMatchObject({
			issues: [{ path: "1.name", message: "required" }],
		});
		expect(await User.count()).toBe(0);
		await expect(User.updateOne({}, { $set: { age: "old" } } as never)).rejects.toBeInstanceOf(ValidationError);
		await expect(User.updateOne({}, { $inc: { agee: 1 } } as never)).rejects.toMatchObject({ issues: [{ path: "agee" }] });
		await expect(User.updateOne({}, { $push: { tags: 4 } } as never)).rejects.toBeInstanceOf(ValidationError);
		await expect(User.replaceOne({}, { name: "x" } as never)).rejects.toBeInstanceOf(ValidationError);
	});

	it("creates many in one request and returns documents with ids", async () => {
		const made = await User.create([
			{ name: "A", email: "a@x.dev", tags: [] },
			{ name: "B", email: "b@x.dev", tags: [] },
		]);
		expect(made.map((u) => u.name)).toEqual(["A", "B"]);
		expect(await User.find().sort({ name: -1 })).toEqual([made[1], made[0]]);
		expect(await User.create([])).toEqual([]);
		const { insertedIds } = await User.insertMany([{ name: "C", email: "c@x.dev", tags: [] }]);
		expect(insertedIds).toHaveLength(1);
		expect(await User.count()).toBe(3);
	});

	it("keeps a whole float a float on the server", async () => {
		const F = model("floats", { score: t.float(), ratings: t.array(t.float()), n: t.int() });
		await F.create({ score: 1, ratings: [2, 2.5], n: 1 });
		await F.updateOne({}, { $set: { score: 3 } });
		const tagged = await connect(server.uri("/shop?tagFloats=true"), { setDefault: false });
		const raw = (await tagged.db().collection("floats").findOne({}))!;
		expect(raw.score).toEqual(new Float(3));
		expect(raw.ratings).toEqual([new Float(2), new Float(2.5)]);
		expect(raw.n).toBe(1);
		await tagged.close();
		expect(await F.findOne({ score: 3 })).toMatchObject({ score: 3, n: 1 });
		expect(await F.count({ score: { $in: [3] } })).toBe(1);
	});

	it("round trips bigints, dates and ObjectIds", async () => {
		const Thing = model("things", {
			big: t.bigint(),
			small: t.bigint(),
			at: t.date(),
			owner: t.objectId(),
			many: t.array(t.objectId()),
		});
		const owner = new ObjectId("0123456789abcdef01234567");
		const made = await Thing.create({ big: 2n ** 62n + 1n, small: 5n, at: new Date(1234567890123), owner, many: [owner] });
		const found = (await Thing.findById(made._id))!;
		expect(found).toEqual(made);
		expect(found.big).toBe(2n ** 62n + 1n);
		expect(typeof found.small).toBe("bigint");
		expect(found.owner).toBeInstanceOf(ObjectId);
		expect(await Thing.count({ big: 2n ** 62n + 1n })).toBe(1);
		expect(await Thing.count({ owner: owner })).toBe(1);
	});

	it("takes the hex string of an _id wherever a filter has one", async () => {
		const [a, b] = await User.create([
			{ name: "Hex", email: "h@x.dev", tags: [] },
			{ name: "Hex2", email: "h2@x.dev", tags: [] },
		]);
		expect((await User.findById(a!._id.hex))!.name).toBe("Hex");
		expect((await User.findOne({ _id: a!._id.hex }))!.name).toBe("Hex");
		expect(await User.count({ _id: { $in: [a!._id.hex, b!._id] } })).toBe(2);
		expect(await User.count({ $or: [{ _id: { $ne: a!._id.hex } }, { name: "none" }] })).toBe(await User.count() - 1);
		expect(await User.findById("0123456789abcdef01234567")).toBeNull();
		await expect(User.findById("nope")).rejects.toBeInstanceOf(BadRequestError);
		expect(() => User.find({ _id: "nope" })).toThrow(BadRequestError);
		expect(await User.updateOne({ _id: b!._id.hex }, { $set: { age: 5 } })).toEqual({ count: 1 });
	});

	it("selects, sorts, skips, limits and counts", async () => {
		const P = model("people", { name: t.string(), age: t.int(), city: t.object({ name: t.string(), zip: t.string() }) });
		await P.create([1, 2, 3, 4, 5].map((age) => ({ name: `p${age}`, age, city: { name: "X", zip: "1" } })));
		const page = await P.find({}).sort({ age: -1 }).skip(1).limit(2).select({ name: 1, age: 1 });
		expect(page).toEqual([
			{ _id: expect.any(ObjectId), name: "p4", age: 4 },
			{ _id: expect.any(ObjectId), name: "p3", age: 3 },
		]);
		const slim = await P.find({ age: 1 }).select({ _id: 0, city: 0 }).first();
		expect(slim).toEqual({ name: "p1", age: 1 });
		expect(await P.find({ age: { $gt: 1 } }).limit(1).count()).toBe(4);
		expect(await P.find({ age: 99 }).first()).toBeNull();
		const query = P.find({ age: { $lte: 2 } });
		expect((await query.sort({ age: 1 }).toArray()).length).toBe(2);
		expect((await query.limit(1)).length).toBe(1);
		expect((await query).length).toBe(2);
		expect(await P.find({ age: 5 }).select({ "city.zip": 1 })).toEqual([{ _id: expect.any(ObjectId), city: { zip: "1" } }]);
	});

	it("gives distinct values, decoded", async () => {
		const D = model("dist", { kind: t.string(), tags: t.array(t.string()), at: t.date(), big: t.bigint(), pts: t.array(t.object({ k: t.string() })) });
		const at = new Date(5000);
		await D.create([
			{ kind: "a", tags: ["x", "y"], at, big: 1n, pts: [{ k: "p" }] },
			{ kind: "b", tags: ["y"], at, big: 2n, pts: [{ k: "q" }, { k: "p" }] },
			{ kind: "a", tags: [], at: new Date(6000), big: 1n, pts: [] },
		]);
		expect((await D.distinct("kind")).sort()).toEqual(["a", "b"]);
		expect((await D.distinct("tags")).sort()).toEqual(["x", "y"]);
		expect((await D.distinct("at")).length).toBe(2);
		expect((await D.distinct("at"))[0]).toBeInstanceOf(Date);
		expect((await D.distinct("big", { kind: "b" }))).toEqual([2n]);
		expect((await D.distinct("pts.k")).sort()).toEqual(["p", "q"]);
	});

	it("aggregates, with floats in $match and plain rows", async () => {
		const A = model("agg", { kind: t.string(), price: t.float(), n: t.int() });
		await A.create([
			{ kind: "a", price: 1, n: 1 },
			{ kind: "a", price: 2.5, n: 2 },
			{ kind: "b", price: 1, n: 3 },
		]);
		const rows = await A.aggregate([
			{ $match: { price: { $in: [1] } } },
			{ $group: { _id: "$kind", total: { $sum: "$n" } } },
			{ $sort: { _id: 1 } },
		]);
		expect(rows).toEqual([
			{ _id: "a", total: 1 },
			{ _id: "b", total: 3 },
		]);
		const typed = await A.aggregate<{ _id: null; avg: number }>([{ $group: { _id: null, avg: { $avg: "$price" } } }]);
		expect(typed[0]!.avg).toBeCloseTo(1.5);
		const tagged = await connect(server.uri("/shop?tagFloats=true"), { setDefault: false });
		const B = model("agg", { kind: t.string(), price: t.float(), n: t.int() }, { db: tagged });
		const [row] = await B.aggregate([{ $group: { _id: null, top: { $max: "$price" } } }]);
		expect(row).toEqual({ _id: null, top: 2.5 });
		const [whole] = await B.aggregate([{ $match: { kind: "b" } }, { $group: { _id: null, top: { $max: "$price" } } }]);
		expect(whole!.top).toBe(1);
		await tagged.close();
	});

	it("upserts, and returns what the server says", async () => {
		const first = await User.updateOne({ email: "up@x.dev" }, { $set: { name: "Up" }, $setOnInsert: { email: "up@x.dev", tags: [] } }, { upsert: true });
		expect(first.count).toBe(1);
		expect(first.upsertedId).toBeInstanceOf(ObjectId);
		const again = await User.updateOne({ email: "up@x.dev" }, { $set: { name: "Up" }, $setOnInsert: { tags: [] } }, { upsert: true });
		expect(again.upsertedId).toBeUndefined();
		expect(await User.count({ email: "up@x.dev" })).toBe(1);
	});

	it("replaces a document with a validated one, and finds and changes in one step", async () => {
		const made = await User.create({ name: "R", email: "r@x.dev", tags: [] });
		expect(await User.replaceOne({ _id: made._id }, { name: " R2 ", email: "R2@x.dev", tags: ["r"] })).toEqual({ count: 1 });
		expect(await User.findById(made._id)).toMatchObject({ _id: made._id, name: "R2", email: "r2@x.dev", tags: ["r"], score: 0 });

		const before = await User.findOneAndUpdate({ _id: made._id }, { $inc: { score: 2 } });
		expect(before!.score).toBe(0);
		const now = await User.findOneAndUpdate({ _id: made._id }, { $inc: { score: 2 } }, { returnDocument: "after" });
		expect(now!.score).toBe(4);
		expect(await User.findOneAndUpdate({ email: "none" }, { $set: { name: "x" } })).toBeNull();
		const gone = await User.findOneAndDelete({ _id: made._id });
		expect(gone!.email).toBe("r2@x.dev");
		expect(await User.findOneAndDelete({ _id: made._id })).toBeNull();
	});

	it("updates the elements an array filter lets through", async () => {
		const Order = model("orders", {
			items: t.array(t.object({ sku: t.string(), qty: t.int(), price: t.float() })),
		});
		const order = await Order.create({
			items: [
				{ sku: "a", qty: 1, price: 1 },
				{ sku: "b", qty: 5, price: 2 },
				{ sku: "c", qty: 9, price: 3 },
			],
		});
		const result = await Order.updateOne(
			{ _id: order._id },
			{ $set: { "items.$[big].qty": 0 }, $inc: { "items.$[big].price": 0.5 } },
			{ arrayFilters: [{ "big.qty": { $gte: 5 } }] },
		);
		expect(result.count).toBe(1);
		expect((await Order.findById(order._id))!.items).toEqual([
			{ sku: "a", qty: 1, price: 1 },
			{ sku: "b", qty: 0, price: 2.5 },
			{ sku: "c", qty: 0, price: 3.5 },
		]);
		await expect(Order.updateOne({}, { $set: { "items.$[big].qty": "x" } } as never, { arrayFilters: [{ "big.qty": 1 }] })).rejects.toBeInstanceOf(ValidationError);
		await Order.updateMany({}, { $set: { "items.$[].qty": 7 } });
		expect((await Order.findById(order._id))!.items.map((i) => i.qty)).toEqual([7, 7, 7]);
	});

	it("findOneAndUpdate takes arrayFilters and a projection", async () => {
		const Order = model("fau_orders", {
			ref: t.string(),
			items: t.array(t.object({ sku: t.string(), qty: t.int() })),
		});
		const order = await Order.create({ ref: "r1", items: [{ sku: "a", qty: 1 }, { sku: "b", qty: 9 }] });
		const before = await Order.findOneAndUpdate({ _id: order._id }, { $set: { "items.$[big].qty": 0 } }, { arrayFilters: [{ "big.qty": { $gte: 5 } }] });
		expect(before!.items).toEqual([{ sku: "a", qty: 1 }, { sku: "b", qty: 9 }]);
		expect((await Order.findById(order._id))!.items.map((i) => i.qty)).toEqual([1, 0]);

		const kept = await Order.findOneAndUpdate({ _id: order._id }, { $set: { ref: "r2" } }, { projection: { ref: 1, _id: 0 }, returnDocument: "after" });
		expect(kept).toEqual({ ref: "r2" });
		const left = await Order.findOneAndUpdate({ _id: order._id }, { $set: { ref: "r3" } }, { projection: { items: 0 } });
		expect(left).toEqual({ _id: order._id, ref: "r2" });
		const both = await Order.findOneAndUpdate(
			{ _id: order._id },
			{ $inc: { "items.$[e].qty": 5 } },
			{ arrayFilters: [{ "e.sku": "a" }], projection: { items: 1 }, returnDocument: "after", sort: { ref: 1 } },
		);
		expect(both).toEqual({ _id: order._id, items: [{ sku: "a", qty: 6 }, { sku: "b", qty: 0 }] });
		expect(await Order.findOneAndUpdate({ ref: "none" }, { $set: { ref: "x" } }, { projection: { ref: 1 } })).toBeNull();
		await expect(
			Order.findOneAndUpdate({}, { $set: { "items.$[e].qty": "x" } } as never, { arrayFilters: [{ "e.qty": 1 }], projection: { ref: 1 } }),
		).rejects.toBeInstanceOf(ValidationError);
	});
});
