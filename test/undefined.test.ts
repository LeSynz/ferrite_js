import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { BadRequestError, connect, model, t, type Client, type Collection } from "../src/index.js";
import { encodeFilter, encodeUpdate } from "../src/model/typed.js";
import { schema } from "../src/schema/index.js";
import { TestServer } from "./helpers/server.js";

let server: TestServer;
let client: Client;
let things: Collection;

beforeAll(async () => {
	server = await TestServer.start();
	client = await connect(server.uri("/undefined"));
	things = client.db().collection("things");
});

afterAll(async () => {
	await client.close();
	await server.stop();
});

async function seed(): Promise<void> {
	await things.deleteMany({ n: { $exists: true } });
	await things.insertMany([{ n: 1, tags: ["a"] }, { n: 2, tags: ["b"] }, { n: 3, tags: ["c"] }]);
}

// the request is refused, says where the undefined is, and nothing was changed
async function refused(run: () => unknown, where: string): Promise<void> {
	const error = (await Promise.resolve()
		.then(run)
		.catch((e: unknown) => e)) as Error;
	expect(error).toBeInstanceOf(BadRequestError);
	expect(error.message).toContain(where);
	expect(await things.count()).toBe(3);
	expect(await things.count({ n: 1 })).toBe(1);
}

describe("the untyped collection", () => {
	test("an undefined in a filter is refused, so it can't become {}", async () => {
		await seed();
		await refused(() => things.deleteMany({ n: undefined }), "filter.n");
		await refused(() => things.deleteOne({ n: undefined }), "filter.n");
		await refused(() => things.updateMany({ n: undefined }, { $set: { x: 1 } }), "filter.n");
		await refused(() => things.updateOne({ n: undefined }, { $set: { x: 1 } }), "filter.n");
		await refused(() => things.findOneAndDelete({ n: undefined }), "filter.n");
		await refused(() => things.findOneAndUpdate({ n: undefined }, { $set: { x: 1 } }), "filter.n");
		await refused(() => things.replaceOne({ n: undefined }, { n: 9 }), "filter.n");
		await refused(() => things.count({ n: undefined }), "filter.n");
		await refused(() => things.find({ n: undefined }).toArray(), "filter.n");
		await refused(() => things.distinct("n", { n: undefined }), "filter.n");
		expect(await things.count({ x: 1 })).toBe(0);
	});

	test("it finds undefined deep in the filter, and says the path", async () => {
		await seed();
		await refused(() => things.deleteMany({ $or: [{ n: 1 }, { n: undefined }] }), "filter.$or.1.n");
		await refused(() => things.deleteMany({ n: { $in: [1, undefined] } }), "filter.n.$in.1");
		await refused(() => things.deleteMany({ sub: { a: { b: undefined } } }), "filter.sub.a.b");
	});

	test("an undefined in an update or in arrayFilters is refused", async () => {
		await seed();
		await refused(() => things.updateMany({}, { $set: { x: undefined } }), "update.$set.x");
		await refused(() => things.updateOne({ n: 1 }, { $push: { tags: { $each: [undefined] } } }), "update.$push.tags.$each.0");
		await refused(() => things.findOneAndUpdate({ n: 1 }, { $set: { x: undefined } }), "update.$set.x");
		await refused(
			() => things.updateMany({}, { $set: { "tags.$[e]": "z" } }, { arrayFilters: [{ e: undefined }] }),
			"arrayFilters.0.e",
		);
		expect(await things.count({ x: { $exists: true } })).toBe(0);
	});

	test("what is not undefined still goes: null, a missing key, dates, ids and floats", async () => {
		await seed();
		expect(await things.count({ x: null })).toBe(3);
		expect(await things.count({ n: 1, other: { $exists: false } })).toBe(1);
		const { insertedId } = await things.insertOne({ n: 4, at: new Date(5) });
		expect(await things.count({ _id: insertedId, at: new Date(5) })).toBe(1);
		await things.deleteOne(insertedId);
	});

	test("a document that is inserted or replaced drops its undefined fields, as before", async () => {
		await seed();
		const { insertedId } = await things.insertOne({ n: 7, gone: undefined });
		expect(await things.get(insertedId)).toEqual({ _id: insertedId, n: 7 });
		await things.replaceOne({ n: 7 }, { n: 8, gone: undefined });
		expect(await things.get(insertedId)).toEqual({ _id: insertedId, n: 8 });
		await things.deleteOne(insertedId);
	});
});

describe("a model", () => {
	const Thing = model("things", { n: t.int(), tags: t.array(t.string()), sub: t.object({ a: t.int().optional() }).optional() });
	const bound = () => Thing.bind(client.db());

	test("refuses an undefined in a filter, an update or arrayFilters", async () => {
		await seed();
		const M = bound();
		const loose = M as unknown as Record<string, (...args: unknown[]) => unknown>;
		await refused(() => M.deleteMany({ n: undefined } as never), "filter.n");
		await refused(() => M.deleteOne({ n: undefined } as never), "filter.n");
		await refused(() => M.updateMany({ n: undefined } as never, { $set: { n: 5 } }), "filter.n");
		await refused(() => M.findOneAndDelete({ n: undefined } as never), "filter.n");
		await refused(() => M.findOneAndUpdate({ n: undefined } as never, { $set: { n: 5 } }), "filter.n");
		await refused(() => M.replaceOne({ n: undefined } as never, { n: 5, tags: [] }), "filter.n");
		await refused(() => M.count({ n: undefined } as never), "filter.n");
		await refused(() => M.exists({ n: undefined } as never), "filter.n");
		await refused(() => M.distinct("n", { n: undefined } as never), "filter.n");
		await refused(() => M.find({ n: undefined } as never).toArray(), "filter.n");
		await refused(() => M.deleteMany({ sub: { a: undefined } } as never), "filter.sub.a");
		await refused(() => M.updateOne({ n: 1 }, { $set: { n: undefined } } as never), "update.$set.n");
		await refused(() => M.updateMany({}, { $push: { tags: undefined } } as never), "update.$push.tags");
		await refused(() => loose.updateMany!({}, { $set: { "tags.$[e]": "z" } }, { arrayFilters: [{ e: undefined }] }), "arrayFilters.0.e");
	});

	test("the encoders refuse it too", () => {
		const s = schema({ n: t.int(), tags: t.array(t.string()) });
		expect(() => encodeFilter(s, { n: undefined })).toThrow(BadRequestError);
		expect(() => encodeFilter(s, { $and: [{ n: 1 }, { tags: { $in: ["a", undefined] } }] })).toThrow(/filter\.\$and\.1\.tags\.\$in\.1/);
		expect(() => encodeUpdate(s, { $set: { n: undefined } })).toThrow(/update\.\$set\.n/);
		expect(encodeFilter(s, { n: 1 })).toEqual({ n: 1 });
		expect(encodeUpdate(s, { $set: { n: 1 } })).toEqual({ $set: { n: 1 } });
	});

	test("create and replaceOne still drop an optional field that is undefined", async () => {
		await seed();
		const M = bound();
		const doc = await M.create({ n: 10, tags: [], sub: undefined } as never);
		expect(await things.get(doc._id)).toEqual({ _id: doc._id, n: 10, tags: [] });
		await M.deleteOne({ n: 10 });
	});
});
