import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, ConnectionError, FerriteError, getDefaultClient, model, NotConnectedError, t } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";
import { shape } from "./fixtures.js";

describe("connections of models", () => {
	let server: TestServer;
	const User = model("users", shape);

	beforeAll(async () => {
		server = await TestServer.start();
	});

	afterAll(async () => {
		await server.stop();
	});

	it("is an error that says so, at once, before connect()", async () => {
		const started = Date.now();
		const calls = [
			User.find().toArray(),
			User.create({ name: "a", email: "a@x.dev", tags: [] }),
			User.count(),
			User.findById("0123456789abcdef01234567"),
			User.updateOne({}, { $set: { age: 1 } }),
			User.syncIndexes(),
			User.drop(),
			User.aggregate([]),
		];
		for (const call of calls) {
			const error = await call.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(NotConnectedError);
			expect(error).toBeInstanceOf(FerriteError);
			expect((error as NotConnectedError).message).toMatch(/connect\(\).*db/);
			expect((error as NotConnectedError).code).toBe("not_connected");
		}
		expect(() => User.collection).toThrow(NotConnectedError);
		expect(Date.now() - started).toBeLessThan(1000);
		expect(getDefaultClient()).toBeUndefined();
	});

	it("does not take a client made with setDefault: false", async () => {
		const quiet = await connect(server.uri("/quiet"), { setDefault: false });
		expect(getDefaultClient()).toBeUndefined();
		await expect(User.count()).rejects.toBeInstanceOf(NotConnectedError);
		const Bound = model("users", shape, { db: quiet });
		expect(await Bound.count()).toBe(0);
		await quiet.close();
	});

	it("uses the first client of connect() as the default, until it is closed", async () => {
		const first = await connect(server.uri("/first"));
		const second = await connect(server.uri("/second"));
		expect(getDefaultClient()).toBe(first);
		await User.create({ name: "a", email: "a@x.dev", tags: [] });
		expect(await first.db().collection("users").count()).toBe(1);
		expect(await second.db().collection("users").count()).toBe(0);

		await first.close();
		expect(getDefaultClient()).toBeUndefined();
		await expect(User.count()).rejects.toBeInstanceOf(NotConnectedError);
		const third = await connect(server.uri("/third"));
		expect(getDefaultClient()).toBe(third);
		expect(await User.count()).toBe(0);
		await second.close();
		await third.close();
	});

	it("is bound to a client or a database, and one model serves two databases", async () => {
		const client = await connect(server.uri("/one"), { setDefault: false });
		const Own = model("users", shape, { db: client });
		const Two = Own.bind(client.db("two"));
		const Three = User.bind(client);
		await Own.create({ name: "a", email: "a@x.dev", tags: [] });
		await Two.create({ name: "b", email: "b@x.dev", tags: [] });
		await Two.create({ name: "c", email: "c@x.dev", tags: [] });
		expect(await Own.count()).toBe(1);
		expect(await Two.count()).toBe(2);
		expect(await Three.count()).toBe(1);
		expect((await Two.find().sort({ name: 1 })).map((u) => u.name)).toEqual(["b", "c"]);
		expect(await client.db("one").collection("users").count()).toBe(1);
		expect(Two.name).toBe(Own.name);
		expect(Two.schema).toBe(Own.schema);
		await expect(User.count()).rejects.toBeInstanceOf(NotConnectedError);
		await client.close();
	});

	it("takes a collection name of its own", async () => {
		const client = await connect(server.uri("/names"), { setDefault: false });
		const People = model("People", shape, { db: client, collection: "humans" });
		await People.create({ name: "a", email: "a@x.dev", tags: [] });
		expect(await client.db().listCollections()).toEqual(["humans"]);
		expect(People.name).toBe("People");
		await client.close();
	});

	it("gives the error of the client when the connection is lost, and works again after a restart", async () => {
		const own = await TestServer.start();
		try {
			const client = await connect(own.uri("/crash?poolSize=1"), { setDefault: false });
			const Doc = model("docs", { n: t.int() }, { db: client });
			await Doc.create({ n: 1 });
			await own.kill();
			const error = await Doc.find().toArray().catch((e: unknown) => e);
			expect(error).toBeInstanceOf(ConnectionError);
			await expect(Doc.create({ n: 2 })).rejects.toBeInstanceOf(ConnectionError);
			await own.restart();
			let count = -1;
			for (let tries = 0; tries < 30 && count < 0; tries++) {
				count = await Doc.count().catch(() => -1);
			}
			expect(count).toBe(1);
			await client.close();
		} finally {
			await own.stop();
		}
	});
});
