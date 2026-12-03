// Run with `bun test test/bun`. The models have to work on Bun as well.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	connect,
	DuplicateKeyError,
	getDefaultClient,
	model,
	NotConnectedError,
	ObjectId,
	schema,
	t,
	ValidationError,
	type Client,
} from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

describe("models on bun", () => {
	let server: TestServer;
	let client: Client;
	const User = model(
		"users",
		schema({
			name: t.string().trim(),
			email: t.string().lowercase(),
			age: t.int().optional(),
			score: t.float().default(0),
			tags: t.array(t.string()),
			big: t.bigint().optional(),
			born: t.date().optional(),
		}).index({ name: 1, email: 1 }, { unique: true }),
	);

	beforeAll(async () => {
		await expect(User.count()).rejects.toBeInstanceOf(NotConnectedError);
		server = await TestServer.start();
		client = await connect(server.uri("/shop"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	test("the first client is the default", () => {
		expect(getDefaultClient()).toBe(client);
	});

	test("create, find, update, delete", async () => {
		const ada = await User.create({ name: " Ada ", email: "ADA@x.dev", tags: ["a"], big: 2n ** 60n, born: new Date(5) });
		expect(ada).toMatchObject({ name: "Ada", email: "ada@x.dev", score: 0 });
		expect(ada._id).toBeInstanceOf(ObjectId);
		await User.create({ name: "Bob", email: "bob@x.dev", age: 30, tags: [] });
		const found = await User.find({ age: { $gte: 0 } }).sort({ name: -1 }).select({ name: 1 });
		expect(found.map((u) => u.name)).toEqual(["Bob"]);
		expect(await User.findById(ada._id.hex)).toEqual(ada);
		expect(await User.updateOne({ email: "ada@x.dev" }, { $inc: { score: 1 } })).toEqual({ count: 1 });
		expect((await User.findOne({ email: "ada@x.dev" }))!.score).toBe(1);
		expect(await User.distinct("name")).toEqual(expect.arrayContaining(["Ada", "Bob"]));
		expect(await User.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }])).toEqual([{ _id: null, n: 2 }]);
		expect(await User.deleteOne({ name: "Bob" })).toEqual({ deleted: 1 });
	});

	test("validation errors come before anything is sent", async () => {
		await expect(User.create({ name: 1, tags: "x" } as never)).rejects.toBeInstanceOf(ValidationError);
		expect(await User.count()).toBe(1);
	});

	test("syncIndexes and a unique compound index", async () => {
		const plan = await User.syncIndexes({ dryRun: true });
		expect(plan.created).toEqual([{ fields: ["name", "email"], unique: true }]);
		await User.syncIndexes();
		expect((await User.syncIndexes()).unchanged).toHaveLength(1);
		await expect(User.create({ name: "Ada", email: "ada@x.dev", tags: [] })).rejects.toBeInstanceOf(DuplicateKeyError);
	});

	test("two databases with bind", async () => {
		const Other = User.bind(client.db("other"));
		await Other.create({ name: "Zed", email: "z@x.dev", tags: [] });
		expect(await Other.count()).toBe(1);
		expect(await User.count()).toBe(1);
	});
});
