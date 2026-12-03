import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuthenticationError, connect, type Client } from "../src/index.js";
import { Proxy } from "./helpers/proxy.js";
import { TestServer, TOKEN } from "./helpers/server.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The server locks an address out after five wrong logins, and answers `limit` from then on. A client
// that keeps logging in with a password that was changed would do that to everyone behind its address.
describe("a reconnect that the server refuses", () => {
	let server: TestServer;
	let proxy: Proxy;
	let admin: Client;
	const clients: Client[] = [];

	beforeAll(async () => {
		server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN } });
		admin = await connect(server.uri(`/?token=${encodeURIComponent(TOKEN)}`));
		await admin.createUser({ user: "boss", password: "the boss password", role: "admin" });
		await admin.createUser({ user: "alice", password: "the first password", grants: [{ db: "shop", role: "readWrite" }] });
		proxy = await Proxy.start(server.port);
	});

	afterAll(async () => {
		await Promise.all([admin, ...clients].map((client) => client.close()));
		await proxy.stop();
		await server.stop();
	});

	const login = (password: string) => `ferrite://alice:${encodeURIComponent(password)}@127.0.0.1:${proxy.port}/shop?idleTimeout=100&poolSize=2`;

	// two clients are logged in as alice, then her password changes and their connections idle out
	async function stale(): Promise<Client[]> {
		const two = [await connect(login("the first password")), await connect(login("the first password"))];
		clients.push(...two);
		await Promise.all(two.map((client) => client.db().collection("c").count()));
		await admin.updateUser({ user: "alice", password: "the second password" });
		await sleep(400);
		return two;
	}

	test("is tried once, and later requests fail the same way without logging in again", async () => {
		const [client] = await stale();
		const before = proxy.logins;
		const results: unknown[] = [];
		for (let i = 0; i < 10; i++) {
			results.push(await client!.db().collection("c").count().catch((e) => e));
		}
		expect(results.every((r) => r instanceof AuthenticationError)).toBe(true);
		expect(new Set(results).size).toBe(1);
		expect(proxy.logins - before).toBeLessThanOrEqual(1);
	});

	test("is tried once for a burst of requests too", async () => {
		const client = clients.at(-1)!;
		const before = proxy.logins;
		const results = await Promise.all(Array.from({ length: 10 }, () => client.db().collection("c").count().catch((e) => e)));
		expect(results.every((r) => r instanceof AuthenticationError)).toBe(true);
		expect(proxy.logins - before).toBeLessThanOrEqual(1);
	});

	test("does not stop the next client, which has the right password", async () => {
		const fresh = await connect(`ferrite://alice:${encodeURIComponent("the second password")}@127.0.0.1:${proxy.port}/shop`);
		clients.push(fresh);
		expect(await fresh.db().collection("c").count()).toBeGreaterThanOrEqual(0);
	});
});
