import { put } from "./codec.js";
import { BadRequestError, ProtocolError } from "./errors.js";
import { Float, isFloat, isObjectId, ObjectId } from "./values.js";

// the four bytes a connection starts with to speak binary
export const MAGIC = Buffer.from([0xfe, 0x66, 0x72, 0x31]);

const MAX_DEPTH = 200;
const NULL = 0;
const FALSE = 1;
const TRUE = 2;
const INT = 3;
const FLOAT = 4;
const STRING = 5;
const ID = 6;
const ARRAY = 7;
const DOCUMENT = 8;
const DATE = 9;

const TWO_32 = 4294967296;
const SCRATCH = 1 << 16;

// Little endian, as the server's log. A message is the length of the document as a u32, and the document.
// Numbers are written as in serialize(): a whole number that fits an i64 is an Int, any other a Float,
// and a Float instance is always a Float.
let buf = Buffer.allocUnsafe(SCRATCH);
let pos = 0;

export function encode(message: unknown): Buffer {
	pos = 4;
	try {
		if (typeof message !== "object" || message === null || Array.isArray(message)) {
			throw new TypeError("a request has to be an object");
		}
		putDocument(message, 0);
		buf.writeUInt32LE(pos - 4, 0);
		return Buffer.from(buf.subarray(0, pos));
	} finally {
		// a big request doesn't keep its buffer
		if (buf.length > 4 << 20) {
			buf = Buffer.allocUnsafe(SCRATCH);
		}
	}
}

function room(n: number): void {
	if (pos + n > buf.length) {
		const bigger = Buffer.allocUnsafe(Math.max(buf.length * 2, pos + n));
		buf.copy(bigger, 0, 0, pos);
		buf = bigger;
	}
}

// a lone surrogate would be sent as U+FFFD, where the JSON path has the server refuse it
function wellFormed(text: string): void {
	if (!(text as string & { isWellFormed(): boolean }).isWellFormed()) {
		throw new BadRequestError("bad_request", "a string has a lone surrogate, which can't be sent");
	}
}

function putName(text: string): void {
	wellFormed(text);
	const length = Buffer.byteLength(text);
	room(4 + length);
	buf.writeUInt32LE(length, pos);
	pos += 4;
	pos += buf.write(text, pos, "utf8");
}

// a whole number below 2^63 in magnitude, as two halves so that it is not rounded
function putInt(n: number): void {
	const high = Math.floor(n / TWO_32);
	buf.writeUInt32LE(n - high * TWO_32, pos);
	buf.writeInt32LE(high, pos + 4);
	pos += 8;
}

function putDouble(n: number): void {
	if (!Number.isFinite(n)) {
		throw new RangeError(`${n} can't be sent, ferrite has no NaN or infinity`);
	}
	room(9);
	buf[pos++] = FLOAT;
	buf.writeDoubleLE(n, pos);
	pos += 8;
}

function putDocument(value: object, depth: number): void {
	if (depth > MAX_DEPTH) {
		throw new RangeError("the value is nested too deep, or has a cycle");
	}
	room(4);
	const countAt = pos;
	pos += 4;
	let count = 0;
	for (const key in value) {
		const field = (value as Record<string, unknown>)[key];
		if (field === undefined) {
			continue;
		}
		putName(key);
		putValue(field, depth + 1);
		count++;
	}
	buf.writeUInt32LE(count, countAt);
}

function putValue(value: unknown, depth: number): void {
	switch (typeof value) {
		case "string": {
			wellFormed(value);
			const length = Buffer.byteLength(value);
			room(5 + length);
			buf[pos] = STRING;
			buf.writeUInt32LE(length, pos + 1);
			pos += 5;
			pos += buf.write(value, pos, "utf8");
			return;
		}
		case "number":
			if (Number.isInteger(value) && Math.abs(value) < 2 ** 63 && !Object.is(value, -0)) {
				room(9);
				buf[pos++] = INT;
				putInt(value);
			} else {
				putDouble(value);
			}
			return;
		case "boolean":
			room(1);
			buf[pos++] = value ? TRUE : FALSE;
			return;
		case "bigint":
			if (value > 9223372036854775807n || value < -9223372036854775808n) {
				throw new RangeError(`${value} does not fit in an Int (i64)`);
			}
			room(9);
			buf[pos++] = INT;
			buf.writeBigInt64LE(value, pos);
			pos += 8;
			return;
		case "undefined":
			room(1);
			buf[pos++] = NULL;
			return;
		case "object":
			break;
		default:
			throw new TypeError(`a ${typeof value} can't be sent`);
	}

	if (value === null) {
		room(1);
		buf[pos++] = NULL;
		return;
	}
	if (depth > MAX_DEPTH) {
		throw new RangeError("the value is nested too deep, or has a cycle");
	}
	if (Array.isArray(value)) {
		room(5);
		buf[pos] = ARRAY;
		buf.writeUInt32LE(value.length, pos + 1);
		pos += 5;
		for (let i = 0; i < value.length; i++) {
			putValue(value[i], depth + 1);
		}
		return;
	}
	if (isObjectId(value)) {
		room(13);
		buf[pos++] = ID;
		pos += buf.write(value.hex, pos, "hex");
		return;
	}
	if (value instanceof Date) {
		const ms = value.getTime();
		if (Number.isNaN(ms)) {
			throw new RangeError("an invalid Date can't be sent");
		}
		room(9);
		buf[pos++] = DATE;
		putInt(ms);
		return;
	}
	if (isFloat(value)) {
		putDouble(value.value);
		return;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		throw new TypeError(`a ${value.constructor?.name ?? "non-plain object"} can't be sent, use a plain object`);
	}
	room(1);
	buf[pos++] = DOCUMENT;
	putDocument(value, depth);
}

// One message, without its length. Anything that does not fit what the server writes is a ProtocolError.
export function decode(bytes: Buffer, tagFloats = false): unknown {
	return new Reader(bytes, tagFloats).message();
}

class Reader {
	private at = 0;

	constructor(
		private readonly bytes: Buffer,
		private readonly tagFloats: boolean,
	) {}

	message(): unknown {
		const value = this.document(1);
		if (this.at !== this.bytes.length) {
			this.fail("there are bytes after the end of the document");
		}
		return value;
	}

	private fail(why: string): never {
		throw new ProtocolError(`the reply is not a ferrite message: ${why}`);
	}

	private need(n: number): void {
		if (this.at + n > this.bytes.length) {
			this.fail("it ends too soon");
		}
	}

	private u32(): number {
		this.need(4);
		const n = this.bytes.readUInt32LE(this.at);
		this.at += 4;
		return n;
	}

	// a count is checked against what is left, so a bad one can't make a huge list
	private count(least: number): number {
		const n = this.u32();
		if (n > (this.bytes.length - this.at) / least) {
			this.fail("a count is bigger than the message");
		}
		return n;
	}

	private string(): string {
		const length = this.u32();
		this.need(length);
		const start = this.at;
		this.at += length;
		// short ASCII strings, which most names and values are, are quicker built by hand
		if (length <= 16) {
			const bytes = this.bytes;
			let text = "";
			for (let i = start; i < this.at; i++) {
				const c = bytes[i]!;
				if (c > 127) {
					return bytes.toString("utf8", start, this.at);
				}
				text += String.fromCharCode(c);
			}
			return text;
		}
		return this.bytes.toString("utf8", start, this.at);
	}

	// a whole number is a number unless it is beyond 2^53, like a number of the JSON path
	private int(): number | bigint {
		this.need(8);
		const low = this.bytes.readUInt32LE(this.at);
		const high = this.bytes.readInt32LE(this.at + 4);
		if (high >= -0x200000 && high < 0x200000) {
			const n = high * TWO_32 + low;
			if (Number.isSafeInteger(n)) {
				this.at += 8;
				return n;
			}
		}
		const n = this.bytes.readBigInt64LE(this.at);
		this.at += 8;
		return n;
	}

	private document(depth: number): Record<string, unknown> {
		if (depth > MAX_DEPTH) {
			this.fail("nested too deep");
		}
		// a name is 4 bytes of length and a value is at least 1
		const count = this.count(5);
		const object: Record<string, unknown> = {};
		for (let i = 0; i < count; i++) {
			const key = this.string();
			put(object, key, this.value(depth));
		}
		return object;
	}

	private value(depth: number): unknown {
		this.need(1);
		switch (this.bytes[this.at++]) {
			case NULL:
				return null;
			case FALSE:
				return false;
			case TRUE:
				return true;
			case INT:
				return this.int();
			case FLOAT: {
				this.need(8);
				const n = this.bytes.readDoubleLE(this.at);
				this.at += 8;
				return this.tagFloats ? new Float(n) : n;
			}
			case STRING:
				return this.string();
			case ID: {
				this.need(12);
				const id = new ObjectId(this.bytes.toString("hex", this.at, this.at + 12));
				this.at += 12;
				return id;
			}
			case DATE: {
				const ms = this.int();
				// a date that JS can't hold stays the document it is in JSON
				return typeof ms === "number" && Math.abs(ms) <= 8.64e15 ? new Date(ms) : { $date: ms };
			}
			case ARRAY: {
				if (depth + 1 > MAX_DEPTH) {
					this.fail("nested too deep");
				}
				const count = this.count(1);
				const list: unknown[] = new Array(count);
				for (let i = 0; i < count; i++) {
					list[i] = this.value(depth + 1);
				}
				return list;
			}
			case DOCUMENT:
				return this.document(depth + 1);
			default:
				return this.fail(`unknown value type ${this.bytes[this.at - 1]}`);
		}
	}
}
