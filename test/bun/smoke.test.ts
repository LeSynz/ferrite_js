// Run with `bun test test/bun`. The client has to work on Bun's own net, tls and crypto.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	AuthenticationError,
	BadRequestError,
	connect,
	ConnectionLostError,
	DuplicateKeyError,
	Float,
	LimitError,
	ObjectId,
	TimeoutError,
	TlsError,
	type Client,
} from "../../src/index.js";
import { hasOpenssl, Pki } from "../helpers/pki.js";
import { TestServer, TOKEN } from "../helpers/server.js";

const token = `token=${encodeURIComponent(TOKEN)}`;

describe("on bun", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN } });
		client = await connect(server.uri(`/shop?${token}`));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	test("insert and find, with the types of the wire", async () => {
		const things = client.db().collection("things");
		const at = new Date(1700000000000);
		const { insertedId } = await things.insertOne({ n: 1, f: new Float(1), big: 9007199254740993n, at, nested: { list: [1, 2.5] } });
		expect(insertedId).toBeInstanceOf(ObjectId);
		const docs = await things.find({ n: 1 });
		expect(docs).toHaveLength(1);
		expect(docs[0]).toMatchObject({ n: 1, f: 1, big: 9007199254740993n, at, nested: { list: [1, 2.5] } });
		expect(docs[0]!._id.equals(insertedId)).toBe(true);
		await things.createIndex("n", { unique: true });
		await expect(things.insertOne({ n: 1 })).rejects.toBeInstanceOf(DuplicateKeyError);
		expect(await things.updateOne({ n: 1 }, { $inc: { n: 1 } })).toEqual({ count: 1 });
		expect(await things.aggregate([{ $group: { _id: null, total: { $sum: "$n" } } }])).toEqual([{ _id: null, total: 2 }]);
	});

	test("200 concurrent requests", async () => {
		const things = client.db().collection("many");
		await things.insertMany(Array.from({ length: 200 }, (_, n) => ({ n })));
		const found = await Promise.all(Array.from({ length: 200 }, (_, n) => things.findOne({ n })));
		expect(found.map((doc) => doc!.n)).toEqual(Array.from({ length: 200 }, (_, n) => n));
	});

	test("tagFloats keeps Int and Float apart", async () => {
		const tagged = await connect(server.uri(`/shop?tagFloats=true&${token}`));
		const doc = (await tagged.db().collection("things").findOne({ n: 2 }))!;
		expect(doc.f).toBeInstanceOf(Float);
		expect(doc.big).toBe(9007199254740993n);
		await tagged.close();
	});

	test("the binary wire gives the same documents as JSON", async () => {
		const binary = await connect(server.uri(`/shop?format=binary&${token}`), { setDefault: false });
		const things = binary.db().collection("things");
		const { insertedId } = await things.insertOne({ n: 50, f: new Float(1), big: 9007199254740993n, at: new Date(1700000000000), list: [1, 2.5, null] });
		const viaBinary = await things.get(insertedId);
		const viaJson = await client.db().collection("things").get(insertedId);
		expect(viaBinary).toStrictEqual(viaJson);
		expect(viaBinary).toMatchObject({ n: 50, big: 9007199254740993n, at: new Date(1700000000000), list: [1, 2.5, null] });
		await expect(things.deleteMany({ n: undefined })).rejects.toBeInstanceOf(BadRequestError);
		await binary.close();
	});

	test("an undefined in a filter is refused and deletes nothing", async () => {
		const things = client.db().collection("things");
		const before = await things.count();
		await expect(things.deleteMany({ n: undefined })).rejects.toBeInstanceOf(BadRequestError);
		expect(await things.count()).toBe(before);
	});

	test("a timeout and a request that is too big fail alone", async () => {
		const own = await connect(server.uri(`/slow?poolSize=1&${token}`));
		const c = own.db().collection("c");
		await c.insertMany(Array.from({ length: 3000 }, (_, n) => ({ n, text: "x".repeat(1000) })));
		const find = c.find().sort({ text: -1, n: 1 }).toArray();
		const count = own.command({ cmd: "count", db: "slow", collection: "c" }, { timeout: 1 });
		const big = c.insertOne({ text: "x".repeat(16 * 1024 * 1024) });
		const [found, counted, refused] = await Promise.allSettled([find, count, big]);
		expect(found.status).toBe("fulfilled");
		expect((counted as PromiseRejectedResult).reason).toBeInstanceOf(TimeoutError);
		expect((refused as PromiseRejectedResult).reason).toBeInstanceOf(LimitError);
		expect(await c.count()).toBe(3000);
		await own.close();
	});

	test("a wrong token is an AuthenticationError", async () => {
		await expect(connect(server.uri("/shop?token=the%20wrong%20token%20here"))).rejects.toBeInstanceOf(AuthenticationError);
	});

	test("SCRAM login with a user and a grant", async () => {
		await client.createUser({ user: "boss", password: "a long password", role: "admin" });
		await client.createUser({ user: "shopper", password: "a long password", grants: [{ db: "shop", role: "readWrite" }] });
		const shopper = await connect(server.uri("/shop"), { user: "shopper", password: "a long password" });
		await shopper.db().collection("goods").insertOne({ a: 1 });
		expect(await shopper.listDatabases()).toEqual(["shop"]);
		await expect(shopper.db("other").collection("goods").insertOne({ a: 1 })).rejects.toMatchObject({ code: "unauthorized" });
		await shopper.close();
		await expect(connect(server.uri("/shop"), { user: "shopper", password: "not it" })).rejects.toBeInstanceOf(AuthenticationError);
	});

	test("kill -9 and reconnect", async () => {
		const own = await TestServer.start();
		try {
			const mine = await connect(own.uri("/crash?poolSize=1"));
			await mine.db().collection("c").insertOne({ a: 1 });
			await own.kill();
			await expect(mine.db().collection("c").count()).rejects.toBeInstanceOf(Error);
			await own.restart();
			let count = -1;
			for (let tries = 0; tries < 30 && count < 0; tries++) {
				count = await mine.db().collection("c").count().catch(() => -1);
			}
			expect(count).toBe(1);
			await mine.close();
		} finally {
			await own.stop();
		}
		expect(ConnectionLostError).toBeDefined();
	});
});

describe.skipIf(!hasOpenssl)("tls on bun", () => {
	let pki: Pki;
	let server: TestServer;

	beforeAll(async () => {
		pki = new Pki();
		const { cert, key } = pki.issue("server");
		server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN, FERRITE_TLS_CERT: cert, FERRITE_TLS_KEY: key } });
	});

	afterAll(async () => {
		await server.stop();
		pki.cleanup();
	});

	test("insert and find over TLS, by address and by name", async () => {
		for (const host of ["127.0.0.1", "localhost"]) {
			const client = await connect(`ferrite://${host}:${server.port}/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`);
			const { insertedId } = await client.db().collection("c").insertOne({ host });
			expect((await client.db().collection("c").get(insertedId))!.host).toBe(host);
			await client.close();
		}
	});

	test("SCRAM over TLS", async () => {
		const admin = await connect(server.uri(`/?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`));
		await admin.createUser({ user: "boss", password: "a long password", role: "admin" });
		await admin.close();
		const client = await connect(server.uri("/shop?tls=true&tlsInsecure=true"), { user: "boss", password: "a long password" });
		await client.db().collection("c").insertOne({ a: 1 });
		await client.close();
	});

	test("an authority that does not vouch for the server is refused", async () => {
		const error = await connect(server.uri(`/shop?tls=true&${token}`)).catch((e) => e);
		expect(error).toBeInstanceOf(TlsError);
	});

	test("a plain client against the TLS server gets an error", async () => {
		const error = await connect(server.uri(`/shop?${token}`)).catch((e) => e);
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toMatch(/tls=true|TLS/);
	});
});
