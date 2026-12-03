import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, DuplicateKeyError, model, schema, t, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

describe("indexes", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/shop"), { setDefault: false });
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	const listed = (name: string) => client.db().collection(name).listIndexes();

	it("builds nothing on connect or when the model is made", async () => {
		const Acct = model("accts", { email: t.string().unique(), city: t.string().index() }, { db: client });
		expect(await listed("accts")).toEqual([]);
		expect(Acct.indexes()).toEqual([
			{ fields: ["email"], unique: true },
			{ fields: ["city"], unique: false },
		]);
		await Acct.create({ email: "a@x.dev", city: "X" });
		expect(await listed("accts")).toEqual([]);
	});

	it("a dry run reports and changes nothing, and applying is idempotent", async () => {
		const Acct = model("accts2", { email: t.string().unique(), city: t.string().index() }, { db: client });
		const plan = await Acct.syncIndexes({ dryRun: true });
		expect(plan).toEqual({
			created: [
				{ fields: ["email"], unique: true },
				{ fields: ["city"], unique: false },
			],
			dropped: [],
			unchanged: [],
			extra: [],
			conflicts: [],
		});
		expect(await listed("accts2")).toEqual([]);

		expect(await Acct.syncIndexes()).toEqual(plan);
		expect(await listed("accts2")).toEqual(expect.arrayContaining(plan.created));
		const second = await Acct.syncIndexes();
		expect(second).toEqual({ created: [], dropped: [], unchanged: plan.created, extra: [], conflicts: [] });
		expect(await Acct.syncIndexes({ dryRun: true })).toEqual(second);
	});

	it("enforces a unique index", async () => {
		const Acct = model("accts2", { email: t.string().unique(), city: t.string().index() }, { db: client });
		await Acct.create({ email: "a@x.dev", city: "X" });
		await expect(Acct.create({ email: "a@x.dev", city: "Y" })).rejects.toBeInstanceOf(DuplicateKeyError);
		await expect(Acct.create([{ email: "b@x.dev", city: "Y" }, { email: "a@x.dev", city: "Y" }])).rejects.toBeInstanceOf(DuplicateKeyError);
		expect(await Acct.count()).toBe(1);
	});

	it("declares compound and nested-path indexes", async () => {
		const Event = model(
			"events",
			schema({
				kind: t.string(),
				at: t.date(),
				place: t.object({ city: t.string(), zip: t.string().index() }),
				tags: t.array(t.string()),
			})
				.index({ kind: 1, at: 1 })
				.index({ "place.city": 1, kind: 1 }, { unique: true }),
			{ db: client },
		);
		expect(Event.indexes()).toEqual([
			{ fields: ["place.zip"], unique: false },
			{ fields: ["kind", "at"], unique: false },
			{ fields: ["place.city", "kind"], unique: true },
		]);
		await Event.syncIndexes();
		expect(await listed("events")).toEqual(
			expect.arrayContaining([
				{ fields: ["place.zip"], unique: false },
				{ fields: ["kind", "at"], unique: false },
				{ fields: ["place.city", "kind"], unique: true },
			]),
		);
		const when = new Date(1);
		await Event.create({ kind: "k", at: when, place: { city: "C", zip: "1" }, tags: [] });
		await expect(Event.create({ kind: "k", at: when, place: { city: "C", zip: "2" }, tags: [] })).rejects.toBeInstanceOf(DuplicateKeyError);
		await Event.create({ kind: "j", at: when, place: { city: "C", zip: "2" }, tags: [] });
		expect((await Event.syncIndexes()).created).toEqual([]);
	});

	it("never drops anything unless asked", async () => {
		const books = client.db().collection("books");
		await books.createIndex("old");
		await books.createIndex(["a", "b"]);
		const Book = model("books", schema({ a: t.string(), b: t.string(), title: t.string().unique() }).index({ a: 1, b: 1 }, { unique: true }), { db: client });

		const plan = await Book.syncIndexes();
		expect(plan.extra).toEqual([{ fields: ["old"], unique: false }]);
		expect(plan.conflicts).toEqual([{ fields: ["a", "b"], unique: true }]);
		expect(plan.created).toEqual([{ fields: ["title"], unique: true }]);
		expect(plan.dropped).toEqual([]);
		expect(await listed("books")).toHaveLength(3);

		const dry = await Book.syncIndexes({ dryRun: true, drop: true });
		expect(dry.dropped).toEqual([
			{ fields: ["a", "b"], unique: false },
			{ fields: ["old"], unique: false },
		]);
		expect(dry.created).toEqual([{ fields: ["a", "b"], unique: true }]);
		expect(dry.extra).toEqual([]);
		expect(await listed("books")).toHaveLength(3);

		await Book.syncIndexes({ drop: true });
		expect(await listed("books")).toEqual(
			expect.arrayContaining([
				{ fields: ["title"], unique: true },
				{ fields: ["a", "b"], unique: true },
			]),
		);
		expect(await listed("books")).toHaveLength(2);
		const after = await Book.syncIndexes({ drop: true });
		expect(after).toMatchObject({ created: [], dropped: [], extra: [], conflicts: [] });
		expect(after.unchanged).toHaveLength(2);
	});

	it("builds nothing when a unique index would be over duplicate data", async () => {
		const Dup = model("dups", { n: t.int().unique() }, { db: client });
		await client.db().collection("dups").insertMany([{ n: 1 }, { n: 1 }]);
		await expect(Dup.syncIndexes()).rejects.toBeInstanceOf(DuplicateKeyError);
		expect(await listed("dups")).toEqual([]);
	});
});
