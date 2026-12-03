import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, model, schema, t, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

const T0 = new Date("2026-01-01T00:00:00.000Z");
const T1 = new Date("2026-01-02T00:00:00.000Z");
const T2 = new Date("2026-01-03T00:00:00.000Z");

const shape = { name: t.string(), n: t.int().default(0) };

describe("timestamps", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/stamps"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	// only Date is faked, the sockets keep their timers
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(T0);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("adds nothing without the option", async () => {
		const Plain = model("plain", shape);
		const doc = await Plain.create({ name: "a" });
		expect(Object.keys(doc).sort()).toEqual(["_id", "n", "name"]);
		const off = model("off", shape, { timestamps: false });
		expect(Object.keys(await off.create({ name: "a" })).sort()).toEqual(["_id", "n", "name"]);
		expect(off.schema.field("createdAt")).toBeUndefined();
	});

	it("sets both on create, with one clock reading", async () => {
		const Stamped = model("created", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a" });
		expect(doc.createdAt).toEqual(T0);
		expect(doc.updatedAt).toEqual(T0);
		expect(await Stamped.findById(doc._id)).toEqual(doc);

		vi.setSystemTime(T1);
		const many = await Stamped.create([{ name: "b" }, { name: "c" }]);
		expect(many.map((d) => [d.createdAt, d.updatedAt])).toEqual([[T1, T1], [T1, T1]]);
		expect((await Stamped.find({ name: "c" }))[0]).toMatchObject({ createdAt: T1, updatedAt: T1 });

		vi.setSystemTime(T2);
		await Stamped.insertMany([{ name: "d" }, { name: "e" }]);
		const inserted = await Stamped.find({ name: { $in: ["d", "e"] } });
		expect(inserted.map((d) => [d.createdAt, d.updatedAt])).toEqual([[T2, T2], [T2, T2]]);
	});

	it("keeps a value given on create", async () => {
		const Stamped = model("given", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a", createdAt: T2 });
		expect(doc).toMatchObject({ createdAt: T2, updatedAt: T0 });
		await expect(Stamped.create({ name: "b", createdAt: "yesterday" } as never)).rejects.toMatchObject({ issues: [{ path: "createdAt" }] });
	});

	it("sets updatedAt on every kind of update, and leaves createdAt", async () => {
		const Stamped = model("updates", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a" });
		await Stamped.create({ name: "b" });

		vi.setSystemTime(T1);
		expect(await Stamped.updateOne({ name: "a" }, { $inc: { n: 1 } })).toEqual({ count: 1 });
		expect(await Stamped.findById(doc._id)).toMatchObject({ n: 1, createdAt: T0, updatedAt: T1 });
		expect(await Stamped.findOne({ name: "b" })).toMatchObject({ updatedAt: T0 });

		vi.setSystemTime(T2);
		expect(await Stamped.updateMany({}, { $set: { n: 5 } })).toEqual({ count: 2 });
		const all = await Stamped.find({});
		expect(all.map((d) => [d.n, d.createdAt, d.updatedAt])).toEqual([[5, T0, T2], [5, T0, T2]]);

		vi.setSystemTime(T1);
		const before = await Stamped.findOneAndUpdate({ name: "a" }, { $set: { n: 6 } });
		expect(before).toMatchObject({ n: 5, updatedAt: T2 });
		const after = await Stamped.findOneAndUpdate({ name: "a" }, { $set: { n: 7 } }, { returnDocument: "after" });
		expect(after).toMatchObject({ n: 7, createdAt: T0, updatedAt: T1 });
	});

	it("stamps a findOneAndUpdate that has a projection", async () => {
		const Stamped = model("fau_stamps", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a" });
		vi.setSystemTime(T1);
		const got = await Stamped.findOneAndUpdate({ name: "a" }, { $set: { n: 2 } }, { projection: { updatedAt: 1, _id: 0 }, returnDocument: "after" });
		expect(got).toEqual({ updatedAt: T1 });
		expect(await Stamped.findById(doc._id)).toMatchObject({ n: 2, createdAt: T0, updatedAt: T1 });
	});

	it("keeps the other operators and the array filters when it adds to $set", async () => {
		const Tagged = model("tagged", { tags: t.array(t.object({ k: t.string(), v: t.int() })) }, { timestamps: true });
		const doc = await Tagged.create({ tags: [{ k: "a", v: 1 }, { k: "b", v: 1 }] });
		vi.setSystemTime(T1);
		await Tagged.updateOne({ _id: doc._id }, { $inc: { "tags.$[x].v": 1 } }, { arrayFilters: [{ "x.k": "b" }] });
		expect(await Tagged.findById(doc._id)).toMatchObject({ tags: [{ k: "a", v: 1 }, { k: "b", v: 2 }], updatedAt: T1 });
	});

	it("does not touch an empty update", async () => {
		const Stamped = model("empty", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a" });
		vi.setSystemTime(T1);
		await Stamped.updateOne({ name: "a" }, {});
		await Stamped.updateMany({ name: "a" }, { $set: {} });
		await Stamped.findOneAndUpdate({ name: "a" }, { $inc: {} });
		expect(await Stamped.findById(doc._id)).toEqual(doc);
	});

	it("lets an updatedAt written by the caller stand, in any operator", async () => {
		const Stamped = model("own", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a" });
		vi.setSystemTime(T1);
		await Stamped.updateOne({ name: "a" }, { $set: { updatedAt: T2, n: 1 } });
		expect(await Stamped.findById(doc._id)).toMatchObject({ n: 1, updatedAt: T2 });

		await Stamped.updateOne({ name: "a" }, { $currentDate: { updatedAt: true } });
		// the server's clock, not the faked one
		expect((await Stamped.findById(doc._id))!.updatedAt.getTime()).toBeGreaterThan(T2.getTime());
		await Stamped.updateOne({ name: "a" }, { $min: { updatedAt: T2 } });
		expect((await Stamped.findById(doc._id))!.updatedAt).toEqual(T2);
		await Stamped.findOneAndUpdate({ name: "a" }, { $set: { updatedAt: T0 } });
		expect((await Stamped.findById(doc._id))!.updatedAt).toEqual(T0);
	});

	it("puts createdAt in $setOnInsert on an upsert", async () => {
		const Stamped = model("upserts", shape, { timestamps: true });
		const first = await Stamped.updateOne({ name: "u" }, { $set: { n: 1 } }, { upsert: true });
		expect(first.upsertedId).toBeDefined();
		expect(await Stamped.findById(first.upsertedId!)).toMatchObject({ name: "u", n: 1, createdAt: T0, updatedAt: T0 });

		vi.setSystemTime(T1);
		const again = await Stamped.updateOne({ name: "u" }, { $set: { n: 2 } }, { upsert: true });
		expect(again.upsertedId).toBeUndefined();
		expect(await Stamped.findById(first.upsertedId!)).toMatchObject({ n: 2, createdAt: T0, updatedAt: T1 });

		vi.setSystemTime(T2);
		await Stamped.updateMany({ name: "m" }, { $set: { n: 3 } }, { upsert: true });
		expect(await Stamped.findOne({ name: "m" })).toMatchObject({ createdAt: T2, updatedAt: T2 });
		await Stamped.findOneAndUpdate({ name: "f" }, { $set: { n: 4 } }, { upsert: true });
		expect(await Stamped.findOne({ name: "f" })).toMatchObject({ createdAt: T2, updatedAt: T2 });
	});

	it("does not clash with a createdAt the caller writes on an upsert", async () => {
		const Stamped = model("upsert_own", shape, { timestamps: true });
		await Stamped.updateOne({ name: "a" }, { $set: { createdAt: T2 } }, { upsert: true });
		expect(await Stamped.findOne({ name: "a" })).toMatchObject({ createdAt: T2, updatedAt: T0 });
		await Stamped.updateOne({ name: "b" }, { $setOnInsert: { createdAt: T1 } }, { upsert: true });
		expect(await Stamped.findOne({ name: "b" })).toMatchObject({ createdAt: T1, updatedAt: T0 });
		await Stamped.updateOne({ name: "c" }, { $min: { createdAt: T1 } }, { upsert: true });
		expect(await Stamped.findOne({ name: "c" })).toMatchObject({ createdAt: T1, updatedAt: T0 });
	});

	it("does not set createdAt without an upsert, or when the update is empty", async () => {
		const Stamped = model("no_created", shape, { timestamps: true });
		const raw = client.db().collection("no_created");
		await raw.insertOne({ name: "old" });
		await Stamped.updateOne({ name: "old" }, { $set: { n: 1 } });
		const old = await raw.findOne({ name: "old" });
		expect(old).toMatchObject({ updatedAt: T0 });
		expect(old).not.toHaveProperty("createdAt");
		await Stamped.updateOne({ name: "nobody" }, {}, { upsert: true });
		expect(await raw.findOne({ name: "nobody" })).toMatchObject({ createdAt: T0, updatedAt: T0 });
		await raw.insertOne({ name: "bare" });
		await Stamped.updateOne({ name: "bare" }, {});
		expect(await raw.findOne({ name: "bare" })).not.toHaveProperty("updatedAt");
	});

	it("replaceOne refreshes updatedAt and keeps the createdAt it is given", async () => {
		const Stamped = model("replaces", shape, { timestamps: true });
		const doc = await Stamped.create({ name: "a" });
		vi.setSystemTime(T1);
		const { _id, ...rest } = doc;
		await Stamped.replaceOne({ _id }, { ...rest, name: "b" });
		expect(await Stamped.findById(_id)).toEqual({ ...doc, name: "b", updatedAt: T1 });

		vi.setSystemTime(T2);
		await Stamped.replaceOne({ _id }, { name: "c" });
		expect(await Stamped.findById(_id)).toMatchObject({ name: "c", createdAt: T2, updatedAt: T2 });

		const upserted = await Stamped.replaceOne({ name: "zz" }, { name: "zz" }, { upsert: true });
		expect(await Stamped.findById(upserted.upsertedId!)).toMatchObject({ createdAt: T2, updatedAt: T2 });
	});

	it("takes other names, and each can be turned off", async () => {
		const Named = model("named", shape, { timestamps: { createdAt: "created", updatedAt: "modified" } });
		const doc = await Named.create({ name: "a" });
		expect(doc).toMatchObject({ created: T0, modified: T0 });
		expect(doc).not.toHaveProperty("createdAt");
		vi.setSystemTime(T1);
		await Named.updateOne({ name: "a" }, { $inc: { n: 1 } });
		expect(await Named.findById(doc._id)).toMatchObject({ created: T0, modified: T1 });
		const up = await Named.updateOne({ name: "up" }, { $set: { n: 1 } }, { upsert: true });
		expect(await Named.findById(up.upsertedId!)).toMatchObject({ created: T1, modified: T1 });

		vi.setSystemTime(T0);
		const noUpdated = model("no_updated", shape, { timestamps: { updatedAt: false } });
		const a = await noUpdated.create({ name: "a" });
		expect(a).toEqual({ _id: a._id, name: "a", n: 0, createdAt: T0 });
		await noUpdated.updateOne({ name: "a" }, { $set: { n: 1 } });
		expect(await noUpdated.findById(a._id)).toEqual({ ...a, n: 1 });

		const noCreated = model("no_created_name", shape, { timestamps: { createdAt: false } });
		const b = await noCreated.create({ name: "b" });
		expect(b).toEqual({ _id: b._id, name: "b", n: 0, updatedAt: T0 });
		vi.setSystemTime(T2);
		const up2 = await noCreated.updateOne({ name: "up" }, { $set: { n: 1 } }, { upsert: true });
		expect(await noCreated.findById(up2.upsertedId!)).toEqual({ _id: up2.upsertedId, name: "up", n: 1, updatedAt: T2 });

		const none = model("none", shape, { timestamps: { createdAt: false, updatedAt: false } });
		expect(Object.keys(await none.create({ name: "n" })).sort()).toEqual(["_id", "n", "name"]);
	});

	it("works on a schema, and keeps its indexes", async () => {
		const s = schema({ name: t.string(), n: t.int() }).index({ name: 1, n: 1 }, { unique: true });
		const Stamped = model("from_schema", s, { timestamps: true });
		expect(Stamped.indexes()).toEqual([{ fields: ["name", "n"], unique: true }]);
		expect((await Stamped.create({ name: "a", n: 1 })).createdAt).toEqual(T0);
		expect(s.field("createdAt")).toBeUndefined();
	});

	it("keeps the option on another database", async () => {
		const Stamped = model("bound", shape, { timestamps: true });
		const doc = await Stamped.bind(client.db("other")).create({ name: "a" });
		expect(doc.createdAt).toEqual(T0);
	});

	it("refuses a shape that already has the field", () => {
		expect(() => model("clash", { ...shape, createdAt: t.date() }, { timestamps: true })).toThrow(TypeError);
		expect(() => model("clash", { ...shape, updatedAt: t.date() }, { timestamps: true })).toThrow(TypeError);
		expect(() => model("fine", { ...shape, createdAt: t.date() }, { timestamps: { createdAt: false } })).not.toThrow();
		expect(() => model("fine", { ...shape, mine: t.date() }, { timestamps: { createdAt: "mine" } })).toThrow(TypeError);
	});

	it("validates a replace and an update as before", async () => {
		const Stamped = model("checked", shape, { timestamps: true });
		await expect(Stamped.updateOne({}, { $set: { updatedAt: "now" } } as never)).rejects.toMatchObject({ issues: [{ path: "updatedAt" }] });
		await expect(Stamped.replaceOne({}, { n: 1 } as never)).rejects.toMatchObject({ issues: [{ path: "name" }] });
	});
});
