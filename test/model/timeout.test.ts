import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, ConfigError, model, t, TimeoutError, type Client } from "../../src/index.js";
import { FakeServer } from "../helpers/fake.js";
import { TestServer } from "../helpers/server.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a timeout on a model", () => {
	let fake: FakeServer;
	let port: number;
	let client: Client;
	// the server never answers, so only the timeout ends a request
	const Note = model("timeout_notes", { text: t.string() });
	let quiet: typeof Note;

	beforeAll(async () => {
		fake = new FakeServer(() => undefined);
		port = await fake.start();
		client = await connect(`ferrite://127.0.0.1:${port}?poolSize=1&timeout=5000`, { setDefault: false });
		quiet = Note.bind(client.db("x"));
	});

	afterAll(async () => {
		await fake.stop();
		await client.close();
	});

	const id = "0123456789abcdef01234567";
	const calls: [string, (m: typeof Note) => PromiseLike<unknown>][] = [
		["create", (m) => m.create({ text: "a" })],
		["create many", (m) => m.create([{ text: "a" }])],
		["insertMany", (m) => m.insertMany([{ text: "a" }])],
		["find", (m) => m.find()],
		["find().first()", (m) => m.find().first()],
		["find().count()", (m) => m.find().count()],
		["findOne", (m) => m.findOne()],
		["findById", (m) => m.findById(id)],
		["count", (m) => m.count()],
		["exists", (m) => m.exists()],
		["updateOne", (m) => m.updateOne({}, { $set: { text: "b" } })],
		["updateMany", (m) => m.updateMany({}, { $set: { text: "b" } })],
		["replaceOne", (m) => m.replaceOne({}, { text: "b" })],
		["deleteOne", (m) => m.deleteOne({})],
		["deleteMany", (m) => m.deleteMany({})],
		["findOneAndUpdate", (m) => m.findOneAndUpdate({}, { $set: { text: "b" } })],
		["findOneAndDelete", (m) => m.findOneAndDelete({})],
		["distinct", (m) => m.distinct("text")],
		["aggregate", (m) => m.aggregate([])],
		["syncIndexes", (m) => m.syncIndexes()],
		["drop", (m) => m.drop()],
		["collection", (m) => m.collection.count()],
	];

	it.each(calls)("applies to %s, instead of the timeout of the client", async (_name, call) => {
		const started = Date.now();
		await expect(Promise.resolve(call(quiet.withTimeout(20)))).rejects.toBeInstanceOf(TimeoutError);
		expect(Date.now() - started).toBeLessThan(2000);
	});

	it("can be a default of the model", async () => {
		const Quick = model("timeout_quick", { text: t.string() }, { db: client.db("x"), timeout: 20 });
		await expect(Quick.count()).rejects.toBeInstanceOf(TimeoutError);
		await expect(Quick.find()).rejects.toBeInstanceOf(TimeoutError);
		await expect(Quick.withTimeout(40).count()).rejects.toBeInstanceOf(TimeoutError);
	});

	it("does not change the model it was called on, and keeps its hooks and computed fields", async () => {
		const seen: string[] = [];
		const Hooked = model("timeout_hooked", { text: t.string() }, { db: client.db("x"), hooks: { beforeDelete: () => void seen.push("before") }, computed: { loud: (d) => d.text.toUpperCase() } });
		const quick = Hooked.withTimeout(20);
		expect(quick).not.toBe(Hooked);
		expect(quick.name).toBe("timeout_hooked");
		await expect(quick.deleteOne({})).rejects.toBeInstanceOf(TimeoutError);
		expect(seen).toEqual(["before"]);
		// the model itself still has the 5000 ms of the client
		const slow = Hooked.count();
		slow.catch(() => undefined);
		await expect(Promise.race([slow, sleep(100).then(() => "waiting")])).resolves.toBe("waiting");
	});

	it("is on the untyped collection too", async () => {
		const c = client.db("x").collection("raw");
		await expect(c.withTimeout(20).count()).rejects.toBeInstanceOf(TimeoutError);
		await expect(c.withTimeout(20).find().toArray()).rejects.toBeInstanceOf(TimeoutError);
		expect(c.withTimeout(20).name).toBe("raw");
	});

	it("0 means no limit, even when the client has one", async () => {
		const other = new FakeServer(() => undefined);
		const short = await connect(`ferrite://127.0.0.1:${await other.start()}?poolSize=1&timeout=30`, { setDefault: false });
		const M = Note.bind(short.db("x"));
		await expect(M.count()).rejects.toBeInstanceOf(TimeoutError);
		const pending = M.withTimeout(0).count();
		const outcome = await Promise.race([pending.then(() => "answered", () => "failed"), sleep(200).then(() => "waiting")]);
		expect(outcome).toBe("waiting");
		await other.stop();
		await expect(pending).rejects.toThrow();
		await short.close();
	});

	it.each([-1, 1.5, Number.NaN, Infinity, "5" as never])("refuses %s", async (value) => {
		expect(() => client.db("x").collection("c").withTimeout(value)).toThrow(ConfigError);
		await expect(quiet.withTimeout(value).count()).rejects.toBeInstanceOf(ConfigError);
		await expect(model("timeout_bad", { text: t.string() }, { db: client.db("x"), timeout: value }).count()).rejects.toBeInstanceOf(ConfigError);
	});
});

describe("a timeout on a model, with the real server", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/timeouts"), { setDefault: false });
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("leaves a request that is answered in time alone", async () => {
		const Item = model("timeout_items", { name: t.string(), n: t.int().default(0) }, { db: client.db(), timestamps: true });
		const quick = Item.withTimeout(5000);
		await quick.drop();
		const [a, b] = await quick.create([{ name: "a" }, { name: "b" }]);
		await quick.insertMany([{ name: "c" }]);
		expect(await quick.count()).toBe(3);
		expect((await quick.find().sort({ name: 1 }).limit(2)).map((i) => i.name)).toEqual(["a", "b"]);
		expect((await quick.findById(a!._id))!.name).toBe("a");
		expect(await quick.exists({ name: "z" })).toBe(false);
		expect(await quick.updateOne({ name: "a" }, { $inc: { n: 1 } })).toEqual({ count: 1 });
		expect((await quick.findOneAndUpdate({ name: "a" }, { $inc: { n: 1 } }, { returnDocument: "after" }))!.n).toBe(2);
		expect((await quick.findOneAndDelete({ name: "b" }))!._id).toEqual(b!._id);
		expect(await quick.distinct("name")).toEqual(["a", "c"]);
		expect(await quick.aggregate([{ $count: "total" }])).toEqual([{ total: 2 }]);
		expect(await quick.deleteMany({})).toEqual({ deleted: 2 });
		await quick.syncIndexes();
		await quick.drop();
	});

	it("is not used by the lookups of populate, which use the client's", async () => {
		const Owner = model("timeout_owners", { name: t.string() }, { db: client.db() });
		const Pet = model("timeout_pets", { name: t.string(), owner: t.objectId().ref(Owner) }, { db: client.db() });
		const owner = await Owner.create({ name: "Ada" });
		await Pet.create({ name: "Rex", owner: owner._id });
		const [pet] = await Pet.withTimeout(5000).find().populate("owner");
		expect(pet!.owner).toEqual(owner);
	});
});
