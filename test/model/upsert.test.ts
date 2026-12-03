import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, model, t, ValidationError, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

const shape = {
	name: t.string(),
	email: t.string(),
	score: t.float().default(5),
	tags: t.array(t.string()).default(() => ["new"]),
	address: t.object({ city: t.string().default("Oslo"), zip: t.string().optional() }).optional(),
	role: t.string().optional(),
	nick: t.string().optional().default("n"),
};

describe("upsert follows the schema", () => {
	let server: TestServer;
	let client: Client;
	const User = model("users", shape);
	const raw = () => client.db().collection("users");

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/upsert"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("fills the defaults on an insert, with every kind of upsert", async () => {
		const one = await User.updateOne({ email: "one@x.dev" }, { $set: { name: "One" } }, { upsert: true });
		expect(await User.findById(one.upsertedId!)).toMatchObject({ name: "One", email: "one@x.dev", score: 5, tags: ["new"] });
		await User.updateMany({ email: "many@x.dev" }, { $set: { name: "Many" } }, { upsert: true });
		expect(await User.findOne({ email: "many@x.dev" })).toMatchObject({ score: 5, tags: ["new"] });
		const found = await User.findOneAndUpdate({ email: "f@x.dev" }, { $set: { name: "F" } }, { upsert: true, returnDocument: "after" });
		expect(found).toMatchObject({ name: "F", score: 5, tags: ["new"] });
	});

	it("works with a projection on findOneAndUpdate", async () => {
		const made = await User.findOneAndUpdate({ email: "proj@x.dev" }, { $set: { name: "P" } }, { upsert: true, returnDocument: "after", projection: { score: 1, tags: 1, _id: 0 } });
		expect(made).toEqual({ score: 5, tags: ["new"] });
		expect(await User.findOneAndUpdate({ email: "proj2@x.dev" }, { $set: { name: "P" } }, { upsert: true, projection: { score: 1 } })).toBeNull();
		expect(await User.findOne({ email: "proj2@x.dev" })).toMatchObject({ score: 5 });
	});

	it("keeps a stored value on a match", async () => {
		const made = await User.create({ name: "Kept", email: "kept@x.dev", score: 9, tags: ["a"] });
		const result = await User.updateOne({ email: "kept@x.dev" }, { $set: { name: "Kept 2" } }, { upsert: true });
		expect(result.upsertedId).toBeUndefined();
		expect(await User.findById(made._id)).toMatchObject({ name: "Kept 2", score: 9, tags: ["a"] });
		await User.updateOne({ email: "kept@x.dev" }, { $set: { name: "Kept 3" }, $unset: { role: true } }, { upsert: true });
		expect(await User.findById(made._id)).toMatchObject({ score: 9, tags: ["a"] });
	});

	it("leaves out what the update or the filter already writes", async () => {
		const set = await User.updateOne({ email: "set@x.dev" }, { $set: { name: "S", score: 1 }, $setOnInsert: { tags: [] } }, { upsert: true });
		expect(await User.findById(set.upsertedId!)).toMatchObject({ score: 1, tags: [] });
		const inc = await User.updateOne({ email: "inc@x.dev" }, { $set: { name: "I" }, $inc: { score: 2 }, $push: { tags: "p" } }, { upsert: true });
		expect(await User.findById(inc.upsertedId!)).toMatchObject({ score: 2, tags: ["p"] });
		const pinned = await User.updateOne({ email: "pin@x.dev", score: 3, $and: [{ tags: ["t"] }] }, { $set: { name: "P" } }, { upsert: true });
		expect(await User.findById(pinned.upsertedId!)).toMatchObject({ score: 3, tags: ["t"] });
		const eq = await User.updateOne({ email: "eq@x.dev", score: { $eq: 4 } }, { $set: { name: "E" } }, { upsert: true });
		expect(await User.findById(eq.upsertedId!)).toMatchObject({ score: 4 });
		const range = await User.updateOne({ email: "range@x.dev", score: { $gt: 1 } }, { $set: { name: "R" } }, { upsert: true });
		expect(await User.findById(range.upsertedId!)).toMatchObject({ score: 5 });
	});

	it("does not clash with a dotted path or an operator on a default field", async () => {
		const dotted = await User.updateOne({ email: "dot@x.dev" }, { $set: { name: "D", "address.city": "Rome" } }, { upsert: true });
		expect(await User.findById(dotted.upsertedId!)).toMatchObject({ address: { city: "Rome" } });
		const unset = await User.updateOne({ email: "un@x.dev" }, { $set: { name: "U" }, $unset: { nick: true } as never }, { upsert: true });
		expect(await User.findById(unset.upsertedId!)).not.toHaveProperty("nick");
	});

	it("only defaults the top level fields", async () => {
		const made = await User.updateOne({ email: "top@x.dev" }, { $set: { name: "T" } }, { upsert: true });
		expect(await User.findById(made.upsertedId!)).not.toHaveProperty("address");
	});

	it("throws before sending when a required field has no source", async () => {
		await expect(User.updateOne({ email: "no@x.dev" }, { $set: { score: 1 } }, { upsert: true })).rejects.toMatchObject({
			name: "ValidationError",
			issues: [{ path: "name", message: "required" }],
		});
		expect(await User.count({ email: "no@x.dev" })).toBe(0);
		await expect(User.updateMany({}, { $set: { score: 1 } }, { upsert: true })).rejects.toBeInstanceOf(ValidationError);
		await expect(User.findOneAndUpdate({ score: 1 }, { $set: { score: 2 } }, { upsert: true })).rejects.toMatchObject({
			issues: [{ path: "name" }, { path: "email" }],
		});
	});

	it("takes a required field from the filter, $set, $setOnInsert, $push or a dotted path", async () => {
		const Doc = model("sources", { a: t.string(), b: t.string(), c: t.string(), list: t.array(t.string()), obj: t.object({ x: t.string() }) });
		const made = await Doc.updateOne({ a: "1" }, { $set: { b: "2", "obj.x": "x" }, $setOnInsert: { c: "3" }, $push: { list: "l" } }, { upsert: true });
		expect(await Doc.findById(made.upsertedId!)).toMatchObject({ a: "1", b: "2", c: "3", list: ["l"], obj: { x: "x" } });
	});

	it("does not check without an upsert, and reports an invalid value as before", async () => {
		await expect(User.updateOne({ email: "nobody@x.dev" }, { $set: { score: 1 } })).resolves.toEqual({ count: 0 });
		await expect(User.updateOne({ email: "x@x.dev" }, { $set: { name: 5 as never } }, { upsert: true })).rejects.toMatchObject({ issues: [{ path: "name" }] });
	});

	it("skips the check when $rename makes the outcome unknowable", async () => {
		await raw().insertOne({ email: "ren@x.dev", old: "N" });
		const done = await User.updateOne({ email: "ren@x.dev" }, { $rename: { old: "name" } as never }, { upsert: true });
		expect(done.upsertedId).toBeUndefined();
		expect(await raw().findOne({ email: "ren@x.dev" })).toMatchObject({ name: "N" });
		await expect(User.updateOne({ email: "ren2@x.dev" }, { $rename: { old: "name" } as never }, { upsert: true })).resolves.toMatchObject({ count: 1 });
	});

	it("applies to the hook's update, and the hook runs first", async () => {
		const Hooked = model("hooked", { name: t.string(), n: t.int().default(7) }, {
			hooks: { beforeUpdate: (_filter, update) => ({ ...update, $set: { ...update.$set, name: "from hook" } }) },
		});
		const made = await Hooked.updateOne({ n: 1 }, {}, { upsert: true });
		expect(await Hooked.findById(made.upsertedId!)).toMatchObject({ name: "from hook", n: 1 });
		const other = await Hooked.updateOne({ name: "zzz" }, {}, { upsert: true });
		expect(await Hooked.findById(other.upsertedId!)).toMatchObject({ name: "from hook", n: 7 });
	});

	it("an empty update inserts the defaults", async () => {
		const Plain = model("empty", { name: t.string(), n: t.int().default(3) });
		const made = await Plain.updateOne({ name: "e" }, {}, { upsert: true });
		expect(await Plain.findById(made.upsertedId!)).toMatchObject({ name: "e", n: 3 });
	});

	it("goes with timestamps", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
		const Stamped = model("stamped", { name: t.string(), n: t.int().default(0) }, { timestamps: true });
		const made = await Stamped.updateOne({ name: "s" }, { $set: { n: 1 } }, { upsert: true });
		const empty = await Stamped.updateOne({ name: "e" }, {}, { upsert: true });
		vi.useRealTimers();
		const when = new Date("2026-01-01T00:00:00.000Z");
		expect(await Stamped.findById(made.upsertedId!)).toMatchObject({ n: 1, createdAt: when, updatedAt: when });
		expect(await Stamped.findById(empty.upsertedId!)).toMatchObject({ n: 0, createdAt: when, updatedAt: when });
	});

	it("replaceOne with upsert is validated like create", async () => {
		const made = await User.replaceOne({ email: "rep@x.dev" }, { name: "Rep", email: "rep@x.dev", tags: [] }, { upsert: true });
		expect(await User.findById(made.upsertedId!)).toMatchObject({ score: 5 });
		await expect(User.replaceOne({ email: "rep2@x.dev" }, { email: "rep2@x.dev" } as never, { upsert: true })).rejects.toBeInstanceOf(ValidationError);
	});
});
