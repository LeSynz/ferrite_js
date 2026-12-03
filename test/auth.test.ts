import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	AuthenticationError,
	connect,
	UnauthorizedError,
	type Client,
} from "../src/index.js";
import { TestServer, TOKEN } from "./helpers/server.js";

const password = "p@ss:word/1 x";
const encoded = encodeURIComponent(password);

// The server locks an address out for a minute after five wrong logins, so the tests that get
// one wrong are spread over a few servers.
let server: TestServer;
let admin: Client;

async function setup(): Promise<void> {
	server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN } });
	admin = await connect(server.uri(`/?token=${encodeURIComponent(TOKEN)}`));
	await admin.createUser({ user: "boss", password, role: "admin" });
	await admin.createUser({ user: "shopper", password, grants: [{ db: "shop", role: "readWrite" }] });
	await admin.createUser({ user: "reader", password, grants: [{ db: "shop", role: "read" }, { db: "logs", role: "read" }] });
	await admin.db("logs").collection("x").insertOne({ a: 1 });
	await admin.db("shop").collection("x").insertOne({ a: 1 });
}

async function teardown(): Promise<void> {
	await admin.close();
	await server.stop();
}

describe("token", () => {
	beforeAll(setup);
	afterAll(teardown);

	test("logs in, and the connection works", async () => {
		const client = await connect(server.uri(`/shop?token=${encodeURIComponent(TOKEN)}`));
		await client.db().collection("c").insertOne({ a: 1 });
		expect(await client.db().collection("c").count()).toBe(1);
		await client.close();
	});

	test("a wrong token is an AuthenticationError", async () => {
		const error = await connect(server.uri("/shop?token=the%20wrong%20token%20here")).catch((e) => e);
		expect(error).toBeInstanceOf(AuthenticationError);
		expect(error).toBeInstanceOf(UnauthorizedError);
		expect(error.code).toBe("unauthorized");
		expect(error.message).toMatch(/authentication failed/);
	});

	test("no login at all is refused at the first request, naming the problem", async () => {
		const error = await connect(server.uri("/shop")).catch((e) => e);
		expect(error).toBeInstanceOf(UnauthorizedError);
		expect(error.message).toMatch(/authentication required/);
	});

	test("the options object takes a token too", async () => {
		const client = await connect({ host: "127.0.0.1", port: server.port, token: TOKEN, database: "shop" });
		expect(await client.db().listCollections()).toBeInstanceOf(Array);
		await client.close();
	});
});

describe("scram", () => {
	beforeAll(setup);
	afterAll(teardown);

	test("a user logs in with a password that needs encoding", async () => {
		const client = await connect(server.uri(`/shop`).replace("//", `//shopper:${encoded}@`));
		await client.db().collection("c").insertOne({ a: 1 });
		await client.close();
	});

	test("options object and extra options", async () => {
		const client = await connect(server.uri("/shop"), { user: "shopper", password });
		expect(await client.db().collection("c").count()).toBeGreaterThan(0);
		await client.close();
	});

	test("a wrong password and an unknown user are the same error", async () => {
		const wrong = await connect(server.uri("/shop"), { user: "shopper", password: "not the password" }).catch((e) => e);
		const unknown = await connect(server.uri("/shop"), { user: "nobody", password: "not the password" }).catch((e) => e);
		for (const error of [wrong, unknown]) {
			expect(error).toBeInstanceOf(AuthenticationError);
			expect(error.message).toMatch(/authentication failed/);
		}
		expect(wrong.message).toBe(unknown.message);
	});

	test("a user with a grant on one database only", async () => {
		const shopper = await connect(server.uri("/shop"), { user: "shopper", password });
		await shopper.db("shop").collection("goods").insertOne({ a: 1 });
		const denied = await shopper.db("logs").collection("goods").insertOne({ a: 1 }).catch((e) => e);
		expect(denied).toBeInstanceOf(UnauthorizedError);
		expect(denied).not.toBeInstanceOf(AuthenticationError);
		// the connection is still good
		expect(await shopper.db("shop").collection("goods").count()).toBe(1);
		expect(await shopper.listDatabases()).toEqual(["shop"]);
		// a user is not an admin: no users, no dropping
		await expect(shopper.users()).rejects.toBeInstanceOf(UnauthorizedError);
		await expect(shopper.db("shop").compact()).rejects.toBeInstanceOf(UnauthorizedError);
		await shopper.close();
	});

	test("use on a database with no grant fails the connect", async () => {
		const error = await connect(server.uri("/logs"), { user: "shopper", password }).catch((e) => e);
		expect(error).toBeInstanceOf(UnauthorizedError);
		expect(error).not.toBeInstanceOf(AuthenticationError);
	});

	test("a reader can read two databases and not write", async () => {
		const reader = await connect(server.uri("/shop"), { user: "reader", password });
		expect(await reader.db("logs").collection("x").count()).toBe(1);
		await expect(reader.db("shop").collection("x").insertOne({ a: 1 })).rejects.toBeInstanceOf(UnauthorizedError);
		expect((await reader.listDatabases()).sort()).toEqual(["logs", "shop"]);
		await reader.close();
	});

	test("an admin of everything", async () => {
		const boss = await connect(server.uri("/"), { user: "boss", password });
		expect((await boss.users()).map((u) => u.name).sort()).toEqual(["boss", "reader", "shopper"]);
		await boss.close();
	});
});

describe("user management", () => {
	beforeAll(setup);
	afterAll(teardown);

	test("create, update, list and drop", async () => {
		await admin.createUser({ user: "temp", password: "first password", grants: [{ db: "shop", role: "read" }] });
		expect((await admin.users()).find((u) => u.name === "temp")).toMatchObject({ grants: [{ db: "shop", role: "read" }] });
		const first = await connect(server.uri("/shop"), { user: "temp", password: "first password" });
		await first.close();

		await admin.updateUser({ user: "temp", password: "second password", role: "readWrite" });
		const temp = (await admin.users()).find((u) => u.name === "temp");
		expect(temp).toMatchObject({ role: "readWrite", grants: [{ db: "*", role: "readWrite" }] });
		expect(temp!.role).toBe("readWrite");
		await expect(connect(server.uri("/shop"), { user: "temp", password: "first password" })).rejects.toBeInstanceOf(AuthenticationError);
		const second = await connect(server.uri("/shop"), { user: "temp", password: "second password" });
		await second.db().collection("t").insertOne({ a: 1 });
		await second.close();

		await admin.dropUser("temp");
		expect((await admin.users()).map((u) => u.name)).not.toContain("temp");
		await expect(connect(server.uri("/shop"), { user: "temp", password: "second password" })).rejects.toBeInstanceOf(AuthenticationError);
	});

	test("a short password and a missing grant are refused", async () => {
		await expect(admin.createUser({ user: "weak", password: "short", role: "read" })).rejects.toMatchObject({ code: expect.stringMatching(/bad_request|invalid/) });
		await expect(admin.createUser({ user: "nogrant", password: "long enough password" })).rejects.toMatchObject({ code: "bad_request" });
	});
});
