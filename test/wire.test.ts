import net from "node:net";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	ConnectionError,
	ConnectionLostError,
	connect,
	DuplicateKeyError,
	FerriteError,
	ProtocolError,
	TimeoutError,
	type Client,
} from "../src/index.js";
import { FakeServer } from "./helpers/fake.js";

let fake: FakeServer | undefined;
let client: Client | undefined;

afterEach(async () => {
	await client?.close();
	await fake?.stop();
	client = undefined;
	fake = undefined;
});

async function start(onLine: ConstructorParameters<typeof FakeServer>[0]): Promise<number> {
	fake = new FakeServer(onLine);
	return fake.start();
}

const ok = '{"ok":true,"count":1}\n';

describe("replies", () => {
	test("a server error gets its class, and an unknown code is a plain FerriteError with the code kept", async () => {
		const port = await start((line, socket, n) => {
			socket.write(
				[
					'{"ok":false,"code":"weird","error":"something new"}\n',
					'{"ok":false,"code":"duplicate_key","error":"the key is taken"}\n',
					'{"ok":false,"error":"no code"}\n',
				][n % 3]!,
			);
		});
		client = await connect({ port });
		const weird = await client.command({ cmd: "x" }).catch((e) => e);
		expect(weird.constructor).toBe(FerriteError);
		expect(weird.code).toBe("weird");
		expect(weird.message).toBe("something new");
		const dup = await client.command({ cmd: "x" }).catch((e) => e);
		expect(dup).toBeInstanceOf(DuplicateKeyError);
		expect(dup.message).toBe("the key is taken");
		expect((await client.command({ cmd: "x" }).catch((e) => e)).code).toBe("unknown");
	});

	test("a reply that arrives a byte at a time, with multibyte text split in the middle", async () => {
		const port = await start((line, socket) => {
			const bytes = Buffer.from('{"ok":true,"text":"héllo 😀 wörld"}\n');
			let i = 0;
			const timer = setInterval(() => {
				socket.write(bytes.subarray(i, ++i));
				if (i >= bytes.length) {
					clearInterval(timer);
				}
			}, 0);
		});
		client = await connect({ port });
		expect((await client.command({ cmd: "x" })).text).toBe("héllo 😀 wörld");
	});

	test("replies that come together are matched in order", async () => {
		const lines: string[] = [];
		const port = await start((line, socket) => {
			lines.push(line);
			if (lines.length === 3) {
				socket.write('{"ok":true,"n":0}\n{"ok":true,"n":1}\n{"ok":true,"n":2}\n{"ok');
				setTimeout(() => socket.write('":true,"n":3}\n'), 20);
			}
		});
		client = await connect({ port, pipeline: 8, poolSize: 1 });
		const all = await Promise.all([0, 1, 2, 3].map((i) => client!.command({ cmd: "x", i })));
		expect(all.map((r) => r.n)).toEqual([0, 1, 2, 3]);
		expect(lines).toHaveLength(4);
	});

	test("a reply that is not JSON is a protocol error and the connection goes", async () => {
		const port = await start((line, socket) => socket.write("this is not json\n"));
		client = await connect({ port });
		const error = await client.command({ cmd: "x" }).catch((e) => e);
		expect(error).toBeInstanceOf(ProtocolError);
		expect(error.code).toBe("protocol");
	});

	test("a reply with no ok is a protocol error", async () => {
		const port = await start((line, socket) => socket.write('{"hello":1}\n'));
		client = await connect({ port });
		await expect(client.command({ cmd: "x" })).rejects.toBeInstanceOf(ProtocolError);
	});

	test("a line longer than maxLine ends the connection with a protocol error", async () => {
		const port = await start((line, socket) => socket.write('{"ok":true,"pad":"' + "x".repeat(100_000) + '"}\n'));
		client = await connect({ port, maxLine: 10_000 });
		const error = await client.command({ cmd: "x" }).catch((e) => e);
		expect(error).toBeInstanceOf(ProtocolError);
		expect(error.message).toMatch(/maxLine/);
	});

	test("a line no longer than maxLine is fine", async () => {
		const port = await start((line, socket) => socket.write('{"ok":true,"pad":"' + "x".repeat(50_000) + '"}\n'));
		client = await connect({ port, maxLine: 60_000 });
		expect(((await client.command({ cmd: "x" })).pad as string).length).toBe(50_000);
	});

	test("a reply nobody asked for loses the connection", async () => {
		let socket: net.Socket | undefined;
		const port = await start((line, s) => {
			socket = s;
			s.write(ok);
		});
		client = await connect({ port, poolSize: 1 });
		await client.command({ cmd: "x" });
		socket!.write('{"ok":false,"code":"limit","error":"surprise"}\n');
		await new Promise((resolve) => setTimeout(resolve, 50));
		// the connection was dropped, and the next request opens a new one
		expect((await client.command({ cmd: "x" })).count).toBe(1);
		expect(fake!.sockets.size).toBeLessThanOrEqual(2);
	});
});

describe("the defaults for a peer that goes quiet", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	test("a request with no reply fails with a TimeoutError after 30 s", async () => {
		const port = await start(() => undefined);
		client = await connect({ port, poolSize: 1 });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const pending = client.command({ cmd: "x" }).catch((e) => e);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(fake!.sockets.size).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		const error = await pending;
		expect(error).toBeInstanceOf(TimeoutError);
		expect(error.message).toMatch(/30000 ms/);
	});

	test("timeout: 0 still waits", async () => {
		const port = await start(() => undefined);
		client = await connect({ port, poolSize: 1, timeout: 0 });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const state = { done: false };
		client.command({ cmd: "x" }).catch(() => undefined).finally(() => (state.done = true));
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(state.done).toBe(false);
		vi.useRealTimers();
		await fake!.stop();
		fake = undefined;
	});

	test("keepalive is on for every socket, and keepAlive: 0 leaves it off", async () => {
		const spy = vi.spyOn(net.Socket.prototype, "setKeepAlive");
		const port = await start(() => undefined);
		const on = await connect({ port });
		expect(spy).toHaveBeenCalledWith(true, 10_000);
		await on.close();
		spy.mockClear();
		client = await connect({ port, keepAlive: 0 });
		expect(spy).not.toHaveBeenCalled();
	});
});

describe("timeouts", () => {
	test("a request with no reply times out, and the connection and what else is on it stay", async () => {
		const sockets: net.Socket[] = [];
		const port = await start((line, socket) => sockets.push(socket));
		client = await connect({ port, timeout: 100, pipeline: 4, poolSize: 1 });
		const started = Date.now();
		const first = client.command({ cmd: "x" }).catch((e) => e);
		const second = client.command({ cmd: "y" }, { timeout: 5000 });
		expect(await first).toBeInstanceOf(TimeoutError);
		expect((await first).code).toBe("timeout");
		expect(Date.now() - started).toBeLessThan(1500);
		// the late reply to the first is thrown away, and the second gets its own
		sockets[0]!.write('{"ok":true,"n":0}\n{"ok":true,"n":1}\n');
		expect((await second).n).toBe(1);
		expect(fake!.sockets.size).toBe(1);
	});

	test("a request that waits in the queue times out without costing the connection", async () => {
		const answers: net.Socket[] = [];
		const port = await start((line, socket) => answers.push(socket));
		client = await connect({ port, poolSize: 1, pipeline: 1 });
		const slow = client.command({ cmd: "slow" });
		const waiting = client.command({ cmd: "waiting" }, { timeout: 50 }).catch((e) => e);
		expect(await waiting).toBeInstanceOf(TimeoutError);
		answers[0]!.write(ok);
		expect((await slow).count).toBe(1);
		// still the same connection, and nothing was sent for the one that gave up
		expect(fake!.sockets.size).toBe(1);
		expect(answers).toHaveLength(1);
	});

	test("connectTimeout covers a server that never answers the use", async () => {
		const port = await start(() => undefined);
		const started = Date.now();
		const error = await connect({ port, database: "x", connectTimeout: 150 }).catch((e) => e);
		expect(error).toBeInstanceOf(ConnectionError);
		expect(error.message).toMatch(/within 150 ms/);
		expect(Date.now() - started).toBeLessThan(1500);
		expect(fake!.sockets.size).toBeLessThanOrEqual(1);
	});

	test("a server that closes the connection mid-request loses it", async () => {
		const port = await start((line, socket) => socket.destroy());
		client = await connect({ port });
		await expect(client.command({ cmd: "x" })).rejects.toBeInstanceOf(ConnectionLostError);
	});
});
