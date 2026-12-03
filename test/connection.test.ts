import { createServer, type AddressInfo } from "node:net";
import type net from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connect, ConnectionError, ConnectionLostError, LimitError, ObjectId, TimeoutError, TlsError, type Client } from "../src/index.js";
import { FakeServer } from "./helpers/fake.js";
import { Proxy } from "./helpers/proxy.js";
import { TestServer } from "./helpers/server.js";

let server: TestServer;

beforeAll(async () => {
	server = await TestServer.start();
});

afterAll(async () => {
	await server.stop();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// the resources a close() should leave as it found them
function handles(): string[] {
	return process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap" || name === "TLSWRAP" || name === "Timeout");
}

describe("many requests at once", () => {
	test("200 concurrent requests each get their own reply", async () => {
		const client = await connect(server.uri("/many"));
		const things = client.db().collection("things");
		await things.insertMany(Array.from({ length: 200 }, (_, n) => ({ n })));
		const found = await Promise.all(Array.from({ length: 200 }, (_, n) => things.findOne({ n })));
		expect(found.map((doc) => doc!.n)).toEqual(Array.from({ length: 200 }, (_, n) => n));
		await client.close();
	});

	test.each([
		{ poolSize: 1, pipeline: 1 },
		{ poolSize: 1, pipeline: 64 },
		{ poolSize: 4, pipeline: 1 },
		{ poolSize: 4, pipeline: 16 },
		{ poolSize: 16, pipeline: 4 },
	])("200 concurrent inserts and reads with $poolSize connections and $pipeline in flight", async ({ poolSize, pipeline }) => {
		const client = await connect(server.uri(`/many?poolSize=${poolSize}&pipeline=${pipeline}`));
		const things = client.db().collection(`c${poolSize}_${pipeline}`);
		const ids = await Promise.all(Array.from({ length: 200 }, (_, n) => things.insertOne({ n, text: "x".repeat(n) }).then((r) => r.insertedId)));
		const docs = await Promise.all(ids.map((id) => things.get(id)));
		docs.forEach((doc, n) => {
			expect(doc!.n).toBe(n);
			expect(doc!.text).toBe("x".repeat(n));
		});
		expect(await things.count()).toBe(200);
		await client.close();
	});

	test("a big reply over many chunks, with multibyte text", async () => {
		const client = await connect(server.uri("/big"));
		const things = client.db().collection("things");
		const text = "héllo 😀 ".repeat(100);
		await things.insertMany(Array.from({ length: 3000 }, (_, n) => ({ n, text })));
		const docs = await things.find().sort({ n: 1 });
		expect(docs).toHaveLength(3000);
		expect(docs.every((doc, n) => doc.n === n && doc.text === text)).toBe(true);
		await client.close();
	});

	test("big whole numbers are not rounded on the way in or out", async () => {
		const client = await connect(server.uri("/ints"));
		const things = client.db().collection("things");
		const { insertedId } = await things.insertOne({ big: 9223372036854775807n, small: -9223372036854775808n, edge: 9007199254740993n });
		const doc = (await things.get(insertedId))!;
		expect(doc).toMatchObject({ big: 9223372036854775807n, small: -9223372036854775808n, edge: 9007199254740993n });
		await things.updateOne({ _id: insertedId }, { $inc: { edge: 1 } });
		expect((await things.get(insertedId))!.edge).toBe(9007199254740994n);
		await client.close();
	});
});

describe("the pool and the pipeline", () => {
	test("one connection serves requests that come one after another", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/pool`);
		for (let i = 0; i < 20; i++) {
			await client.db().collection("c").insertOne({ i });
		}
		expect(proxy.connections).toBe(1);
		await client.close();
		await proxy.stop();
	});

	test("poolSize caps the connections, and pipeline 1 puts one request at a time on each", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/pool?poolSize=3&pipeline=1`);
		const c = client.db().collection("c");
		await Promise.all(Array.from({ length: 60 }, (_, i) => c.insertOne({ i })));
		expect(proxy.connections).toBe(3);
		expect(proxy.maxOutstanding).toBe(1);
		await client.close();
		await proxy.stop();
	});

	test("pipeline puts that many on the wire at once, and no more", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/pool?poolSize=1&pipeline=5`);
		const c = client.db().collection("c");
		await Promise.all(Array.from({ length: 60 }, (_, i) => c.insertOne({ i })));
		expect(proxy.connections).toBe(1);
		expect(proxy.maxOutstanding).toBe(5);
		await client.close();
		await proxy.stop();
	});

	test("with room on both, a burst is spread over the pool and pipelined", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/pool?poolSize=4&pipeline=4`);
		const c = client.db().collection("c");
		await Promise.all(Array.from({ length: 200 }, (_, i) => c.insertOne({ i })));
		expect(proxy.connections).toBe(4);
		expect(proxy.maxOutstanding).toBeLessThanOrEqual(4);
		expect(proxy.maxOutstanding).toBeGreaterThan(1);
		await client.close();
		await proxy.stop();
	});

	test("an idle connection is closed, and the next request opens another without a fuss", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/pool?idleTimeout=100`);
		const c = client.db().collection("c");
		await c.insertOne({ a: 1 });
		expect(proxy.open).toBe(1);
		await sleep(400);
		expect(proxy.open).toBe(0);
		expect(client.closed).toBe(false);
		await c.insertOne({ a: 2 });
		expect(proxy.connections).toBe(2);
		expect(await c.count()).toBeGreaterThanOrEqual(2);
		await client.close();
		await proxy.stop();
	});
});

describe("a server that dies", () => {
	test("kill -9 mid-session fails what was in flight, retries nothing, and the next request reconnects", async () => {
		const own = await TestServer.start();
		try {
			const client = await connect(own.uri("/crash?poolSize=2&pipeline=4"));
			const c = client.db().collection("c");
			await c.insertOne({ i: -1 });

			// a stream of inserts, and the server is killed while they are in flight
			const attempts: Promise<unknown>[] = [];
			for (let i = 0; i < 300; i++) {
				attempts.push(c.insertOne({ i }).catch((e) => e));
				if (i === 150) {
					await own.kill();
				}
			}
			const results = await Promise.all(attempts);
			const failures = results.filter((r) => r instanceof Error);
			expect(failures.length).toBeGreaterThan(0);
			expect(failures.every((e) => e instanceof ConnectionError)).toBe(true);
			expect(failures.some((e) => e instanceof ConnectionLostError)).toBe(true);

			// nothing answers while it is down, and the error says so
			const down = await c.count().catch((e) => e);
			expect(down).toBeInstanceOf(ConnectionError);
			expect(down).not.toBeInstanceOf(ConnectionLostError);

			await own.restart();
			// the same client logs in and selects the database again by itself
			const docs = await c.find();
			expect(docs.length).toBeGreaterThan(0);
			// a request that failed may or may not have been written, but none ran twice
			const seen = docs.map((d) => d.i as number).sort((a, b) => a - b);
			expect(new Set(seen).size).toBe(seen.length);
			await c.insertOne({ i: 1000 });
			expect(await c.count({ i: 1000 })).toBe(1);
			await client.close();
		} finally {
			await own.stop();
		}
	});

	test("it gets back to work by itself when the server is restarted, with a small backoff", async () => {
		const own = await TestServer.start({ env: {} });
		try {
			const client = await connect(own.uri("/crash?poolSize=1"));
			const c = client.db().collection("c");
			await c.insertOne({ a: 1 });
			await own.kill();
			await expect(c.count()).rejects.toBeInstanceOf(ConnectionError);
			await own.restart();
			// the first attempt after a failure waits a moment, so a down server isn't hammered
			const started = Date.now();
			let count = -1;
			for (let tries = 0; tries < 30 && count < 0; tries++) {
				count = await c.count().catch(() => -1);
			}
			expect(count).toBe(1);
			expect(Date.now() - started).toBeLessThan(5000);
			await client.close();
		} finally {
			await own.stop();
		}
	});

	test("connect to a server that is not there is a ConnectionError", async () => {
		const own = await TestServer.start();
		await own.stop();
		const error = await connect(own.uri("/x")).catch((e) => e);
		expect(error).toBeInstanceOf(ConnectionError);
		expect(error.message).toMatch(/ECONNREFUSED|can't connect/);
	});
});

describe("a connection that fails before TLS", () => {
	test("is a ConnectionError with its cause, also when tls=true", async () => {
		const own = await TestServer.start();
		await own.stop();
		for (const tls of ["", "&tls=true"]) {
			const error = await connect(`ferrite://127.0.0.1:${own.port}/x?connectTimeout=2000${tls}`).catch((e) => e);
			expect(error).toBeInstanceOf(ConnectionError);
			expect(error).not.toBeInstanceOf(TlsError);
			expect(error.code).toBe("connection");
			expect(error.cause.code).toBe("ECONNREFUSED");
			expect(error.message).toMatch(/ECONNREFUSED/);
		}
	});

	test("a host that does not resolve is one too", async () => {
		for (const tls of ["", "&tls=true"]) {
			const error = await connect(`ferrite://no-such-host.invalid/x?connectTimeout=5000${tls}`).catch((e) => e);
			expect(error).toBeInstanceOf(ConnectionError);
			expect(error).not.toBeInstanceOf(TlsError);
			expect(error.cause.code).toMatch(/ENOTFOUND|EAI_AGAIN/);
		}
	});

	test("a reset on a plain connection is a ConnectionError, one in the handshake a TlsError", async () => {
		const refuse = createServer((socket) => socket.once("data", () => socket.resetAndDestroy()));
		await new Promise<void>((resolve) => refuse.listen(0, "127.0.0.1", resolve));
		const { port } = refuse.address() as AddressInfo;
		const plain = await connect(`ferrite://127.0.0.1:${port}/x`).catch((e) => e);
		expect(plain).toBeInstanceOf(ConnectionError);
		expect(plain).not.toBeInstanceOf(TlsError);
		expect(plain.cause.cause.code).toBe("ECONNRESET");
		const secure = await connect(`ferrite://127.0.0.1:${port}/x?tls=true`).catch((e) => e);
		expect(secure).toBeInstanceOf(TlsError);
		await new Promise((resolve) => refuse.close(resolve));
	});
});

describe("a request that times out", () => {
	test("fails alone: the request in front of it and the connection survive", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/slow?poolSize=1`);
		const c = client.db().collection("c");
		await c.insertMany(Array.from({ length: 4000 }, (_, n) => ({ n, text: "x".repeat(1000) })));
		const find = c.find().sort({ text: -1, n: 1 }).toArray();
		const count = client.command({ cmd: "count", db: "slow", collection: "c" }, { timeout: 1 });
		const [found, counted] = await Promise.allSettled([find, count]);
		expect(found.status).toBe("fulfilled");
		expect(counted.status).toBe("rejected");
		expect((counted as PromiseRejectedResult).reason).toBeInstanceOf(TimeoutError);
		expect(proxy.connections).toBe(1);
		// the late reply was read and thrown away, so the next request gets its own
		expect(await c.count({ n: 5 })).toBe(1);
		expect(await c.count()).toBe(4000);
		expect(proxy.connections).toBe(1);
		await client.close();
		await proxy.stop();
	});

	test("a late reply is matched to its own request, in order", async () => {
		let last = 0;
		const fake = new FakeServer((line, socket, count) => {
			const wanted = JSON.parse(line).n as number;
			// the first reply is late, and the others follow it in order
			last = Math.max(Date.now() + (count === 0 ? 150 : 0), last);
			setTimeout(() => socket.write(`{"ok":true,"n":${wanted}}\n`), last - Date.now());
		});
		const port = await fake.start();
		const client = await connect(`ferrite://127.0.0.1:${port}?poolSize=1`);
		const slow = client.command({ cmd: "x", n: 0 }, { timeout: 30 });
		const patient = client.command({ cmd: "x", n: 1 });
		await expect(slow).rejects.toBeInstanceOf(TimeoutError);
		expect((await patient).n).toBe(1);
		expect((await client.command({ cmd: "x", n: 2 })).n).toBe(2);
		expect(fake.sockets.size).toBe(1);
		await client.close();
		await fake.stop();
	});

	test("a closing client does not wait for a reply that never comes", async () => {
		const fake = new FakeServer(() => undefined);
		const port = await fake.start();
		const client = await connect(`ferrite://127.0.0.1:${port}?poolSize=1`);
		await expect(client.command({ cmd: "x" }, { timeout: 10 })).rejects.toBeInstanceOf(TimeoutError);
		await client.close();
		await fake.stop();
	});

	test("a connection with only timed out requests left does not hold the process open", async () => {
		const fake = new FakeServer((line, socket) => {
			if (JSON.parse(line).answer) socket.write('{"ok":true}\n');
		});
		const port = await fake.start();
		const client = await connect(`ferrite://127.0.0.1:${port}?poolSize=1`);
		await client.command({ cmd: "x", answer: true });
		await sleep(20);
		const idle = process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap").length;
		await expect(client.command({ cmd: "x" }, { timeout: 10 })).rejects.toBeInstanceOf(TimeoutError);
		expect(process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap").length).toBe(idle);
		await client.close();
		await fake.stop();
	});

	test("a connection that only has timed out requests is dropped once idle, and replaced", async () => {
		const fake = new FakeServer((line, socket) => {
			if (JSON.parse(line).answer) socket.write('{"ok":true}\n');
		});
		const port = await fake.start();
		const client = await connect(`ferrite://127.0.0.1:${port}?poolSize=1&idleTimeout=40`);
		await expect(client.command({ cmd: "x" }, { timeout: 10 })).rejects.toBeInstanceOf(TimeoutError);
		await sleep(120);
		expect((client as any).pool.connections.size).toBe(0);
		await client.command({ cmd: "x", answer: true });
		await client.close();
		await fake.stop();
	});

	test("it keeps its slot until the late reply, so pipeline still holds", async () => {
		const sockets: net.Socket[] = [];
		const fake = new FakeServer((line, socket) => sockets.push(socket));
		const port = await fake.start();
		const client = await connect(`ferrite://127.0.0.1:${port}?poolSize=1&pipeline=1`);
		await expect(client.command({ cmd: "x" }, { timeout: 10 })).rejects.toBeInstanceOf(TimeoutError);
		const next = client.command({ cmd: "y" });
		await sleep(50);
		expect(sockets).toHaveLength(1);
		sockets[0]!.write('{"ok":true,"n":0}\n');
		await sleep(20);
		expect(sockets).toHaveLength(2);
		sockets[1]!.write('{"ok":true,"n":1}\n');
		expect((await next).n).toBe(1);
		await client.close();
		await fake.stop();
	});
});

describe("a request that is too big", () => {
	test("is refused here with a LimitError, and the connection and its neighbours are untouched", async () => {
		const proxy = await Proxy.start(server.port);
		const client = await connect(`ferrite://127.0.0.1:${proxy.port}/big?poolSize=1`);
		const c = client.db().collection("c");
		const big = "x".repeat(16 * 1024 * 1024);
		const [before, refused, after] = await Promise.allSettled([c.count(), c.insertOne({ big }), c.count()]);
		expect(before.status).toBe("fulfilled");
		expect(after.status).toBe("fulfilled");
		expect(refused.status).toBe("rejected");
		expect((refused as PromiseRejectedResult).reason).toBeInstanceOf(LimitError);
		expect((refused as PromiseRejectedResult).reason.message).toMatch(/16 MiB/);
		expect(proxy.connections).toBe(1);
		expect(proxy.received).toBeLessThan(1024 * 1024);
		expect(await c.count()).toBe(0);
		await client.close();
		await proxy.stop();
	});

	test("a request just under the limit goes through", async () => {
		const client = await connect(server.uri("/big"));
		const c = client.db().collection("fits");
		// the line is the request with its quotes, field names and newline around the text
		const { insertedId } = await c.insertOne({ big: "x".repeat(16 * 1024 * 1024 - 200) });
		expect(await c.count({ _id: insertedId })).toBe(1);
		await client.close();
	});
});

describe("close", () => {
	test("it lets what is in flight finish, refuses what waits, and leaves no handles", async () => {
		const before = handles().length;
		const client = await connect(server.uri("/closing?poolSize=2&pipeline=2"));
		const c = client.db().collection("c");
		const results = Array.from({ length: 50 }, (_, i) => c.insertOne({ i }).then(() => "done" as const, (e: Error) => e));
		const closing = client.close();
		const settled = await Promise.all(results);
		await closing;
		const refused = settled.filter((r) => r !== "done");
		expect(settled.filter((r) => r === "done").length).toBeGreaterThan(0);
		expect(refused.every((e) => e instanceof ConnectionError && !(e instanceof ConnectionLostError))).toBe(true);
		expect(client.closed).toBe(true);
		await sleep(20);
		expect(handles().length).toBeLessThanOrEqual(before);

		const probe = await connect(server.uri("/closing"));
		expect(await probe.db().collection("c").count()).toBe(settled.filter((r) => r === "done").length);
		await probe.close();
	});

	test("a closed client refuses requests, and close() twice is fine", async () => {
		const client = await connect(server.uri("/closing"));
		await client.close();
		await client.close();
		expect(client.closed).toBe(true);
		await expect(client.db().collection("c").count()).rejects.toThrow(/closed/);
	});

	test("close() called twice with a request in flight resolves for both callers", async () => {
		const client = await connect(server.uri("/closing"));
		const request = client.db().collection("c").count();
		const first = client.close();
		const second = client.close();
		const hung = Symbol("hung");
		const wait = new Promise((resolve) => setTimeout(resolve, 2000, hung));
		expect(await Promise.race([Promise.all([first, second]), wait])).not.toBe(hung);
		await request;
	});

	test("many open and close leave nothing behind", async () => {
		const before = handles().length;
		for (let i = 0; i < 20; i++) {
			const client = await connect(server.uri("/closing?poolSize=4"));
			await Promise.all(Array.from({ length: 8 }, () => client.db().collection("c").count()));
			await client.close();
		}
		await sleep(20);
		expect(handles().length).toBeLessThanOrEqual(before);
	});

	test("a failed connect leaves nothing behind", async () => {
		const before = handles().length;
		await connect("ferrite://127.0.0.1:1/x").catch(() => undefined);
		await sleep(20);
		expect(handles().length).toBeLessThanOrEqual(before);
	});

	test("a client that is idle does not hold the process", async () => {
		const client = await connect(server.uri("/closing"));
		await client.db().collection("c").count();
		await sleep(20);
		// the sockets are unref'd while nothing is in flight, so only the test's own timers are left
		expect(process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap")).toEqual([]);
		await client.close();
	});
});

describe("ids", () => {
	test("ObjectId survives the round trip as a class", async () => {
		const client = await connect(server.uri("/ids"));
		const { insertedId } = await client.db().collection("c").insertOne({ a: 1 });
		expect(insertedId).toBeInstanceOf(ObjectId);
		expect(insertedId.hex).toMatch(/^[0-9a-f]{24}$/);
		await client.close();
	});
});

export type { Client };
