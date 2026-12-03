import net from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { decode, encode, MAGIC } from "../src/client/binary.js";
import { BadRequestError, connect, ConnectionLostError, Float, LimitError, ObjectId, ProtocolError, type Client } from "../src/index.js";

const hex = "507f1f77bcf86cd799439011";

// what decode takes: the message without its length
const body = (value: unknown) => encode(value).subarray(4);
const roundTrip = (value: unknown, tagFloats = false) => decode(body(value), tagFloats);

describe("encode", () => {
	test("a message is its length and then the document", () => {
		const bytes = encode({ a: 1 });
		expect([...bytes]).toEqual([18, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0x61, 3, 1, 0, 0, 0, 0, 0, 0, 0]);
		expect(bytes.readUInt32LE(0)).toBe(bytes.length - 4);
	});

	test("whole numbers are Ints and the others Floats", () => {
		const tagged = roundTrip({ a: [1, -7, 0, 1.5, -0.25, 1e-7, 1e21, -0, 2 ** 62, 2 ** 63] }, true) as { a: unknown[] };
		expect(tagged.a).toEqual([1, -7, 0, new Float(1.5), new Float(-0.25), new Float(1e-7), new Float(1e21), new Float(-0), 4611686018427387904n, new Float(2 ** 63)]);
		expect(Object.is((tagged.a[7] as Float).value, -0)).toBe(true);
	});

	test("a Float instance is a Float even when whole", () => {
		expect(roundTrip({ a: new Float(1), b: 1 }, true)).toEqual({ a: new Float(1), b: 1 });
		expect(() => encode({ a: new Float(Infinity) })).toThrow(RangeError);
	});

	test("a bigint is an Int and must fit an i64", () => {
		const edges = [9223372036854775807n, -9223372036854775808n, 9007199254740993n, -9007199254740993n, 9007199254740991n, -9007199254740991n, 0n];
		const back = roundTrip({ edges }) as { edges: unknown[] };
		// like the JSON path: a number while it is safe, a bigint beyond
		expect(back.edges).toEqual([9223372036854775807n, -9223372036854775808n, 9007199254740993n, -9007199254740993n, 9007199254740991, -9007199254740991, 0]);
		expect(() => encode({ a: 9223372036854775808n })).toThrow(RangeError);
		expect(() => encode({ a: -9223372036854775809n })).toThrow(RangeError);
	});

	test("dates and ids", () => {
		const doc = { at: new Date(1700000000000), before: new Date(-62135596800000), id: new ObjectId(hex), list: [new ObjectId(hex)] };
		const back = roundTrip(doc) as typeof doc;
		expect(back).toEqual(doc);
		expect(back.id).toBeInstanceOf(ObjectId);
		expect(back.at).toBeInstanceOf(Date);
		expect(() => encode({ a: new Date(Number.NaN) })).toThrow(RangeError);
	});

	test("a date that Date can't hold stays a document, as in JSON", () => {
		const raw = Buffer.from(encode({ a: new Date(0) }));
		raw.writeBigInt64LE(9000000000000000n, raw.length - 8);
		expect(decode(raw.subarray(4))).toEqual({ a: { $date: 9000000000000000 } });
	});

	test("undefined is left out of a document and null in an array", () => {
		expect(roundTrip({ a: undefined, b: null, c: [undefined], d: { e: undefined } })).toEqual({ b: null, c: [null], d: {} });
	});

	test("every other kind of value", () => {
		const doc = { s: "héllo 日本 😀 \"q\" \t \n \0", empty: "", t: true, f: false, list: [[], {}, [1, [2, [3]]]], deep: { a: { b: { c: null } } } };
		expect(roundTrip(doc)).toEqual(doc);
	});

	test("a lone surrogate is an error and not a replacement character", () => {
		expect(() => encode({ a: "a\ud800b" })).toThrow(BadRequestError);
		expect(() => encode({ ["k\udc00"]: 1 })).toThrow(BadRequestError);
		expect(roundTrip({ a: "😀" })).toEqual({ a: "😀" });
	});

	test("a key called __proto__ is kept as a key", () => {
		const back = roundTrip(JSON.parse('{"__proto__":{"a":1}}')) as object;
		expect(Object.keys(back)).toEqual(["__proto__"]);
		expect(Object.getPrototypeOf(back)).toBe(Object.prototype);
	});

	test("a big message grows the buffer, and the next one is fine", () => {
		const big = { text: "x".repeat(3 << 20), list: Array.from({ length: 100_000 }, (_, n) => n) };
		expect(roundTrip(big)).toEqual(big);
		expect(roundTrip({ a: 1 })).toEqual({ a: 1 });
	});

	test("things with no form are errors", () => {
		expect(() => encode({ a: Number.NaN })).toThrow(RangeError);
		expect(() => encode({ a: [Infinity] })).toThrow(RangeError);
		expect(() => encode({ a: () => 1 })).toThrow(TypeError);
		expect(() => encode({ a: Symbol("x") })).toThrow(TypeError);
		expect(() => encode({ a: new Map() })).toThrow(TypeError);
		expect(() => encode([1])).toThrow(TypeError);
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		expect(() => encode(loop)).toThrow(RangeError);
		// a failed encode leaves nothing behind
		expect(roundTrip({ a: 1 })).toEqual({ a: 1 });
	});
});

describe("decode", () => {
	const whole = body({ a: "日本語", b: [1, 2.5, null], c: { d: new ObjectId(hex), e: new Date(5) } });

	test("a message cut at any byte is a ProtocolError", () => {
		expect(decode(whole)).toBeTruthy();
		for (let cut = 0; cut < whole.length; cut++) {
			expect(() => decode(whole.subarray(0, cut)), `cut at ${cut}`).toThrow(ProtocolError);
		}
	});

	test("bytes after the document are a ProtocolError", () => {
		expect(() => decode(Buffer.concat([whole, Buffer.from([0])]))).toThrow(/after the end/);
	});

	test("an unknown type is a ProtocolError", () => {
		const bytes = Buffer.from(body({ a: 1 }));
		bytes[bytes.length - 9] = 99;
		expect(() => decode(bytes)).toThrow(/unknown value type 99/);
		bytes[bytes.length - 9] = 10;
		expect(() => decode(bytes)).toThrow(ProtocolError);
	});

	test("a count that is bigger than the message is a ProtocolError, not a big list", () => {
		const fields = Buffer.from(body({ a: 1 }));
		fields.writeUInt32LE(0xffffffff, 0);
		expect(() => decode(fields)).toThrow(/count/);
		const list = Buffer.from(body({ a: [1] }));
		list.writeUInt32LE(0x7fffffff, list.length - 13);
		expect(() => decode(list)).toThrow(/count/);
	});

	test("a string longer than the message is a ProtocolError", () => {
		const bytes = Buffer.from(body({ a: "xy" }));
		bytes.writeUInt32LE(0xffffffff, bytes.length - 6);
		expect(() => decode(bytes)).toThrow(/ends too soon/);
	});

	test("nesting that is too deep is a ProtocolError", () => {
		let value: unknown = 1;
		for (let i = 0; i < 150; i++) {
			value = [value];
		}
		// it is made by hand, since encode refuses what is too deep, at 200
		const list = Buffer.concat([Buffer.from([1, 0, 0, 0, 1, 0, 0, 0, 0x61]), ...Array.from({ length: 300 }, () => Buffer.from([7, 1, 0, 0, 0])), Buffer.from([0])]);
		expect(() => decode(list)).toThrow(/too deep/);
		expect(decode(body({ a: value }))).toBeTruthy();
		expect(() => encode({ a: Array.from({ length: 300 }).reduce((inner: unknown) => [inner], 1) })).toThrow(RangeError);
	});

	test("an empty message is a ProtocolError", () => {
		expect(() => decode(Buffer.alloc(0))).toThrow(ProtocolError);
	});
});

// A server that speaks the binary wire as the test says: it gets each request as a document.
describe("frames on the connection", () => {
	let server: net.Server | undefined;
	let client: Client | undefined;
	let sockets: net.Socket[] = [];

	afterEach(async () => {
		await client?.close().catch(() => undefined);
		for (const socket of sockets) {
			socket.destroy();
		}
		sockets = [];
		await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
		client = undefined;
		server = undefined;
	});

	async function start(onRequest: (request: Record<string, unknown>, socket: net.Socket, count: number) => void): Promise<{ port: number; received: Buffer[] }> {
		const received: Buffer[] = [];
		let count = 0;
		server = net.createServer((socket) => {
			sockets.push(socket);
			socket.on("error", () => undefined);
			let pending = Buffer.alloc(0);
			let greeted = false;
			socket.on("data", (chunk: Buffer) => {
				pending = Buffer.concat([pending, chunk]);
				if (!greeted && pending.length >= 4) {
					received.push(pending.subarray(0, 4));
					pending = pending.subarray(4);
					greeted = true;
				}
				while (greeted && pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE(0)) {
					const length = pending.readUInt32LE(0);
					const request = decode(pending.subarray(4, 4 + length)) as Record<string, unknown>;
					pending = pending.subarray(4 + length);
					onRequest(request, socket, count++);
				}
			});
		});
		await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
		return { port: (server.address() as net.AddressInfo).port, received };
	}

	const ok = (fields: Record<string, unknown> = {}) => encode({ ok: true, ...fields });

	test("the first thing sent is the magic, then the requests", async () => {
		const { port, received } = await start((request, socket) => socket.write(ok({ echo: request.cmd })));
		client = await connect({ port, format: "binary" });
		expect((await client.command({ cmd: "hello" })).echo).toBe("hello");
		expect(received[0]).toEqual(MAGIC);
		expect([...MAGIC]).toEqual([0xfe, 0x66, 0x72, 0x31]);
	});

	test("a reply in pieces of one byte is put together", async () => {
		const { port } = await start((request, socket) => {
			const bytes = ok({ text: "héllo 😀 wörld", n: 2 ** 40 });
			let i = 0;
			const timer = setInterval(() => {
				socket.write(bytes.subarray(i, ++i));
				if (i >= bytes.length) {
					clearInterval(timer);
				}
			}, 0);
		});
		client = await connect({ port, format: "binary" });
		expect(await client.command({ cmd: "x" })).toEqual({ ok: true, text: "héllo 😀 wörld", n: 2 ** 40 });
	});

	test("replies that come together are matched in order, and a frame can end a chunk early", async () => {
		const requests: unknown[] = [];
		const { port } = await start((request, socket) => {
			requests.push(request);
			if (requests.length === 3) {
				const all = Buffer.concat([0, 1, 2, 3].map((n) => ok({ n })));
				const cut = all.length - 3;
				socket.write(all.subarray(0, cut));
				setTimeout(() => socket.write(all.subarray(cut)), 20);
			}
		});
		client = await connect({ port, format: "binary", pipeline: 8, poolSize: 1 });
		const all = await Promise.all([0, 1, 2, 3].map((i) => client!.command({ cmd: "x", i })));
		expect(all.map((reply) => reply.n)).toEqual([0, 1, 2, 3]);
	});

	test("a big reply over many chunks", async () => {
		const docs = Array.from({ length: 20_000 }, (_, n) => ({ n, text: "héllo ".repeat(10) }));
		const { port } = await start((request, socket) => {
			const bytes = ok({ docs });
			for (let i = 0; i < bytes.length; i += 1000) {
				socket.write(bytes.subarray(i, i + 1000));
			}
		});
		client = await connect({ port, format: "binary" });
		expect((await client.command({ cmd: "x" })).docs).toEqual(docs);
	});

	test("an error reply gets its class", async () => {
		const { port } = await start((request, socket) => socket.write(encode({ ok: false, code: "limit", error: "too much" })));
		client = await connect({ port, format: "binary" });
		const error = await client.command({ cmd: "x" }).catch((e) => e);
		expect(error).toBeInstanceOf(LimitError);
		expect(error.message).toBe("too much");
	});

	test("a length over maxLine is a protocol error and the connection goes", async () => {
		const { port } = await start((request, socket) => {
			const header = Buffer.alloc(4);
			header.writeUInt32LE(0xfffffff0);
			socket.write(header);
		});
		client = await connect({ port, format: "binary", maxLine: 10_000 });
		const error = await client.command({ cmd: "x" }).catch((e) => e);
		expect(error).toBeInstanceOf(ProtocolError);
		expect(error.message).toMatch(/maxLine/);
	});

	test("a frame that is bad inside is a protocol error and the connection goes", async () => {
		const { port } = await start((request, socket, count) => {
			if (count === 0) {
				const bad = Buffer.from(ok({ a: 1 }));
				bad[bad.length - 9] = 99;
				socket.write(bad);
			} else {
				socket.write(ok());
			}
		});
		client = await connect({ port, format: "binary", poolSize: 1 });
		const error = await client.command({ cmd: "x" }).catch((e) => e);
		expect(error).toBeInstanceOf(ProtocolError);
		expect(error.message).toMatch(/unknown value type/);
		// the next request opens a new connection
		expect((await client.command({ cmd: "y" })).ok).toBe(true);
	});

	test("a frame with no ok is a protocol error", async () => {
		const { port } = await start((request, socket) => socket.write(encode({ hello: 1 })));
		client = await connect({ port, format: "binary" });
		await expect(client.command({ cmd: "x" })).rejects.toBeInstanceOf(ProtocolError);
	});

	test("a connection that ends in the middle of a frame is a lost connection", async () => {
		const { port } = await start((request, socket) => {
			const bytes = ok({ text: "x".repeat(100) });
			socket.end(bytes.subarray(0, 50));
		});
		client = await connect({ port, format: "binary" });
		await expect(client.command({ cmd: "x" })).rejects.toBeInstanceOf(ConnectionLostError);
	});

	test("a request over what the server takes is a LimitError, and nothing is sent", async () => {
		const { port } = await start((request, socket) => socket.write(ok()));
		client = await connect({ port, format: "binary" });
		const error = await client.command({ cmd: "x", text: "x".repeat(17 << 20) }).catch((e) => e);
		expect(error).toBeInstanceOf(LimitError);
		expect((await client.command({ cmd: "y" })).ok).toBe(true);
	});
});
