import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, Float, model, t, ValidationError, type Client } from "../../src/index.js";
import { Schema } from "../../src/schema/index.js";
import { keepBounds } from "../../src/model/update.js";
import { TestServer } from "../helpers/server.js";

const shape = {
	sku: t.string(),
	stock: t.int().min(0).max(10).default(0),
	price: t.float().min(1.5).optional(),
	free: t.int().default(0),
	big: t.bigint().min(0n).default(0n),
	stats: t.object({ hits: t.int().min(0) }).optional(),
};

describe("$inc keeps the bounds of the field", () => {
	let server: TestServer;
	let client: Client;
	const Item = model("items", shape);

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/bounds"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("adds the bound to the filter only where the write could break it", () => {
		const schema = new Schema(shape);
		expect(keepBounds(schema, { sku: "a" }, { $inc: { stock: -1 } })).toEqual({ sku: "a", stock: { $gte: 1 } });
		expect(keepBounds(schema, { sku: "a" }, { $inc: { stock: 3 } })).toEqual({ sku: "a", stock: { $lte: 7 } });
		expect(keepBounds(schema, { sku: "a" }, { $inc: { stock: 0 } })).toEqual({ sku: "a" });
		expect(keepBounds(schema, { sku: "a" }, { $inc: { free: -1 }, $set: { stock: 1 } })).toEqual({ sku: "a" });
		expect(keepBounds(schema, { sku: "a" }, { $inc: { price: -0.5 } })).toEqual({ sku: "a", price: { $gte: new Float(2) } });
		expect(keepBounds(schema, {}, { $inc: { big: -2n, "stats.hits": -1 } })).toEqual({ big: { $gte: 2n }, "stats.hits": { $gte: 1 } });
		expect(keepBounds(schema, { stock: { $gt: 2 } }, { $inc: { stock: -1 } })).toEqual({ $and: [{ stock: { $gt: 2 } }, { stock: { $gte: 1 } }] });
		expect(() => keepBounds(schema, { sku: "a" }, { $inc: { stock: -1 } }, true)).toThrow(ValidationError);
	});

	it("matches nothing in updateOne when the result would leave the range", async () => {
		await Item.create({ sku: "one", stock: 2 });
		expect(await Item.updateOne({ sku: "one" }, { $inc: { stock: -1 } })).toEqual({ count: 1 });
		expect(await Item.updateOne({ sku: "one" }, { $inc: { stock: -1 } })).toEqual({ count: 1 });
		expect(await Item.updateOne({ sku: "one" }, { $inc: { stock: -1 } })).toEqual({ count: 0 });
		expect((await Item.findOne({ sku: "one" }))!.stock).toBe(0);
		expect(await Item.updateOne({ sku: "one" }, { $inc: { stock: 11 } })).toEqual({ count: 0 });
		expect(await Item.updateOne({ sku: "one" }, { $inc: { stock: 10 } })).toEqual({ count: 1 });
		expect(await Item.updateOne({ sku: "one" }, { $inc: { stock: 1 } })).toEqual({ count: 0 });
		expect((await Item.findOne({ sku: "one" }))!.stock).toBe(10);
	});

	it("leaves out the documents that would break it in updateMany", async () => {
		await Item.create([{ sku: "m1", stock: 0 }, { sku: "m2", stock: 1 }, { sku: "m3", stock: 5 }]);
		expect(await Item.updateMany({ sku: { $in: ["m1", "m2", "m3"] } }, { $inc: { stock: -2 } })).toEqual({ count: 1 });
		const stocks = (await Item.find({ sku: { $in: ["m1", "m2", "m3"] } }).sort({ sku: 1 })).map((d) => d.stock);
		expect(stocks).toEqual([0, 1, 3]);
	});

	it("returns null from findOneAndUpdate, and merges with a filter on the same field", async () => {
		await Item.create({ sku: "f", stock: 1 });
		const taken = await Item.findOneAndUpdate({ sku: "f", stock: { $lte: 5 } }, { $inc: { stock: -1 } }, { returnDocument: "after" });
		expect(taken!.stock).toBe(0);
		expect(await Item.findOneAndUpdate({ sku: "f", stock: { $lte: 5 } }, { $inc: { stock: -1 } }, { returnDocument: "after" })).toBeNull();
		expect(await Item.findOneAndUpdate({ sku: "f", stock: 0 }, { $inc: { stock: -1 } })).toBeNull();
		expect((await Item.findOne({ sku: "f" }))!.stock).toBe(0);
		const up = await Item.findOneAndUpdate({ sku: "f", stock: 0 }, { $inc: { stock: 4 } }, { returnDocument: "after", projection: { stock: 1, _id: 0 } });
		expect(up).toEqual({ stock: 4 });
	});

	it("covers floats, bigints, nested fields and several fields at once", async () => {
		await Item.create({ sku: "x", price: 2, big: 1n, stats: { hits: 1 } });
		expect(await Item.updateOne({ sku: "x" }, { $inc: { price: -0.5 } })).toEqual({ count: 1 });
		expect(await Item.updateOne({ sku: "x" }, { $inc: { price: -0.5 } })).toEqual({ count: 0 });
		expect(await Item.updateOne({ sku: "x" }, { $inc: { big: -2n } })).toEqual({ count: 0 });
		expect(await Item.updateOne({ sku: "x" }, { $inc: { "stats.hits": -2 } })).toEqual({ count: 0 });
		expect(await Item.updateOne({ sku: "x" }, { $inc: { big: -1n, "stats.hits": -1, free: -5 } })).toEqual({ count: 1 });
		expect(await Item.findOne({ sku: "x" })).toMatchObject({ price: 1.5, big: 0n, stats: { hits: 0 }, free: -5 });
		expect(await Item.updateOne({ sku: "x" }, { $inc: { big: -1n, free: -5 } })).toEqual({ count: 0 });
		expect((await Item.findOne({ sku: "x" }))!.free).toBe(-5);
	});

	it("lets an optional field that is missing start from the amount, if that is in range", async () => {
		const Counter = model("counters", { k: t.string(), hits: t.int().min(-5).max(10).optional(), stats: t.object({ n: t.int().max(5) }).optional() });
		await Counter.create({ k: "a" });
		expect(await Counter.updateOne({ k: "a" }, { $inc: { hits: 1, "stats.n": 2 } })).toEqual({ count: 1 });
		expect(await Counter.findOne({ k: "a" })).toMatchObject({ hits: 1, stats: { n: 2 } });
		await Counter.create({ k: "b" });
		expect(await Counter.updateOne({ k: "b" }, { $inc: { hits: -6 } })).toEqual({ count: 0 });
		expect(await Counter.updateOne({ k: "b" }, { $inc: { hits: -2 } })).toEqual({ count: 1 });
		expect(await Counter.updateOne({ k: "b" }, { $inc: { hits: -4 } })).toEqual({ count: 0 });
		expect((await Counter.findOne({ k: "b" }))!.hits).toBe(-2);
		await Counter.create({ k: "c" });
		expect(await Counter.updateOne({ k: "c" }, { $inc: { "stats.n": 6 } })).toEqual({ count: 0 });
	});

	it("refuses an upsert that could break a bound, and allows the rest", async () => {
		await expect(Item.updateOne({ sku: "u" }, { $inc: { stock: -1 } }, { upsert: true })).rejects.toBeInstanceOf(ValidationError);
		await expect(Item.updateMany({ sku: "u" }, { $inc: { free: 1 } }, { upsert: true })).resolves.toMatchObject({ count: 1 });
		await expect(Item.findOneAndUpdate({ sku: "u2" }, { $inc: { stock: -1 } }, { upsert: true })).rejects.toBeInstanceOf(ValidationError);
		expect(await Item.count({ sku: "u" })).toBe(1);
		expect(await Item.count({ sku: "u2" })).toBe(0);
		await Item.updateOne({ sku: "u" }, { $inc: { free: -1 } }, { upsert: true });
		expect((await Item.findOne({ sku: "u" }))!.free).toBe(0);
	});

	it("refuses a bounded path through $[name]", async () => {
		const Lists = model("lists", { xs: t.array(t.int().min(0)) });
		const doc = await Lists.create({ xs: [1, 2] });
		await expect(Lists.updateOne({ _id: doc._id }, { $inc: { "xs.$[a]": -1 } }, { arrayFilters: [{ a: 1 }] })).rejects.toBeInstanceOf(ValidationError);
		expect(await Lists.updateOne({ _id: doc._id }, { $inc: { "xs.$[a]": 1 } }, { arrayFilters: [{ a: 1 }] })).toEqual({ count: 1 });
	});

	it("applies to the update a hook returns, and hooks see the filter as given", async () => {
		const seen = vi.fn();
		const Hooked = model("hooked_bounds", { n: t.int().min(0).default(0) }, {
			hooks: { beforeUpdate: (f, u) => ({ ...u, $inc: { n: -1 } }), afterUpdate: (r, f) => seen(f) },
		});
		await Hooked.create({ n: 1 });
		expect(await Hooked.updateOne({}, {})).toEqual({ count: 1 });
		expect(await Hooked.updateOne({}, {})).toEqual({ count: 0 });
		expect(seen).toHaveBeenLastCalledWith({});
	});
});
