import { BadRequestError, ProtocolError } from "./errors.js";
import { Float, isFloat, isObjectId, ObjectId } from "./values.js";

const MAX_DEPTH = 200;

// JS has no Int and Float, so a number is an Int when it is whole and fits an i64, and a Float
// otherwise. A Float instance is always a Float, and a bigint always an Int.
export function serialize(value: unknown): string {
	return write(value, 0);
}

function write(value: unknown, depth: number): string {
	switch (typeof value) {
		case "string":
			return JSON.stringify(value);
		case "number":
			return number(value);
		case "boolean":
			return value ? "true" : "false";
		case "bigint":
			if (value > 9223372036854775807n || value < -9223372036854775808n) {
				throw new RangeError(`${value} does not fit in an Int (i64)`);
			}
			return value.toString();
		case "undefined":
			return "null";
		case "object":
			break;
		default:
			throw new TypeError(`a ${typeof value} can't be sent`);
	}

	if (value === null) {
		return "null";
	}
	if (depth > MAX_DEPTH) {
		throw new RangeError("the value is nested too deep, or has a cycle");
	}
	if (Array.isArray(value)) {
		let out = "[";
		for (let i = 0; i < value.length; i++) {
			out += (i > 0 ? "," : "") + write(value[i], depth + 1);
		}
		return out + "]";
	}
	if (isObjectId(value)) {
		return `{"$oid":"${value.hex}"}`;
	}
	if (value instanceof Date) {
		const ms = value.getTime();
		if (Number.isNaN(ms)) {
			throw new RangeError("an invalid Date can't be sent");
		}
		return `{"$date":${ms}}`;
	}
	if (isFloat(value)) {
		return float(value.value);
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		throw new TypeError(`a ${value.constructor?.name ?? "non-plain object"} can't be sent, use a plain object`);
	}

	let out = "{";
	let first = true;
	for (const key in value) {
		const field = (value as Record<string, unknown>)[key];
		if (field === undefined) {
			continue;
		}
		out += (first ? "" : ",") + JSON.stringify(key) + ":" + write(field, depth + 1);
		first = false;
	}
	return out + "}";
}

// An undefined is left out when a value is sent, which is right for the fields of a document but
// changes what a filter or an update says: { n: undefined } would match every document. So they are
// refused, with the path of the first one.
export function rejectUndefined(value: unknown, path: string, depth = 0): void {
	if (value === undefined && depth > 0) {
		throw new BadRequestError("bad_request", `${path} is undefined, which is not sent and would change the request (use null, or leave the key out)`);
	}
	if (value === null || typeof value !== "object" || depth > MAX_DEPTH) {
		return;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			rejectUndefined(value[i], `${path}.${i}`, depth + 1);
		}
		return;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto === Object.prototype || proto === null) {
		for (const key in value) {
			rejectUndefined((value as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
		}
	}
}

function number(n: number): string {
	if (!Number.isFinite(n)) {
		throw new RangeError(`${n} can't be sent, ferrite has no NaN or infinity`);
	}
	if (Number.isInteger(n) && Math.abs(n) < 2 ** 63 && !Object.is(n, -0)) {
		// String() would round a big one to its shortest digits, 2^62 as ...388000 and not ...387904
		return Math.abs(n) > Number.MAX_SAFE_INTEGER ? BigInt(n).toString() : String(n);
	}
	return float(n);
}

function float(n: number): string {
	if (!Number.isFinite(n)) {
		throw new RangeError(`${n} can't be sent, ferrite has no NaN or infinity`);
	}
	if (Object.is(n, -0)) {
		return "-0.0";
	}
	const text = String(n);
	return /[.e]/.test(text) ? text : text + ".0";
}

// A number from the server is an Int unless it has a `.` or an exponent. Ints beyond 2^53 are
// bigint, and nothing is rounded. `{"$oid"}` and `{"$date"}` become ObjectId and Date.
export function parse(text: string, tagFloats = false): unknown {
	const marked = text.includes('"$oid"') || text.includes('"$date"');
	if (tagFloats || bigInt(text) || (marked && dateFloat.test(text))) {
		return new Scanner(text, tagFloats).document();
	}
	let value: unknown;
	try {
		// every number is exact here, since a whole number of 16 digits or more would have matched
		value = JSON.parse(text);
	} catch (error) {
		throw new ProtocolError("the reply is not JSON", { cause: error });
	}
	return marked ? revive(value) : value;
}

// An Int with 16 digits or more, which may not fit a double. It is a cheap test that can say yes
// to a long float or a string of digits, never no to a big Int.
const longDigits = /\d{16}/;
const bigInts = /(?<=[:,[\s-])\d{16,}(?=[,\]}\s]|$)/;

// a date field that holds a float is an ordinary document, and the native parser can't tell 1.0 from 1
const dateFloat = /"\$date":\s*-?\d+(?:[.eE])/;

function bigInt(text: string): boolean {
	return longDigits.test(text) && bigInts.test(text);
}

export function put(object: Record<string, unknown>, key: string, value: unknown): void {
	if (key === "__proto__") {
		Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
	} else {
		object[key] = value;
	}
}

function special(object: Record<string, unknown>, value: unknown, float: boolean): unknown {
	if (typeof value === "string" && "$oid" in object && /^[0-9a-f]{24}$/i.test(value)) {
		return new ObjectId(value);
	}
	if (typeof value === "number" && !float && "$date" in object && Math.abs(value) <= 8.64e15) {
		return new Date(value);
	}
	return object;
}

// the one-key documents of the server's two special types, found and replaced in place
function revive(value: unknown): unknown {
	if (value === null || typeof value !== "object") {
		return value;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const item = value[i];
			if (item !== null && typeof item === "object") {
				value[i] = revive(item);
			}
		}
		return value;
	}

	const object = value as Record<string, unknown>;
	const oid = object.$oid;
	const date = object.$date;
	if (typeof oid === "string" || typeof date === "number") {
		let keys = 0;
		for (const _ in object) {
			keys++;
		}
		if (keys === 1) {
			const found = special(object, oid ?? date, false);
			if (found !== object) {
				return found;
			}
		}
	}
	for (const key in object) {
		const item = object[key];
		if (item !== null && typeof item === "object") {
			put(object, key, revive(item));
		}
	}
	return object;
}

// A JSON reader for the replies that the native parser can't be trusted with: big Ints, and
// floats that have to stay apart from Ints.
class Scanner {
	private pos = 0;
	// whether the last number was a float, which a plain number can't say
	private floated = false;

	constructor(
		private readonly text: string,
		private readonly tagFloats: boolean,
	) {}

	document(): unknown {
		const value = this.value(0);
		this.space();
		if (this.pos !== this.text.length) {
			this.fail("text after the value");
		}
		return value;
	}

	private fail(why: string): never {
		throw new ProtocolError(`the reply is not JSON: ${why} at ${this.pos}`);
	}

	private space(): void {
		const text = this.text;
		let c = text.charCodeAt(this.pos);
		while (c === 32 || c === 10 || c === 13 || c === 9) {
			c = text.charCodeAt(++this.pos);
		}
	}

	private value(depth: number): unknown {
		if (depth > MAX_DEPTH) {
			this.fail("nested too deep");
		}
		this.space();
		const c = this.text.charCodeAt(this.pos);
		switch (c) {
			case 123:
				return this.object(depth);
			case 91:
				return this.array(depth);
			case 34:
				return this.string();
			case 116:
				return this.word("true", true);
			case 102:
				return this.word("false", false);
			case 110:
				return this.word("null", null);
			default:
				return this.number();
		}
	}

	private word(word: string, value: boolean | null): boolean | null {
		if (!this.text.startsWith(word, this.pos)) {
			this.fail("unexpected text");
		}
		this.pos += word.length;
		return value;
	}

	private object(depth: number): unknown {
		const object: Record<string, unknown> = {};
		let fields = 0;
		let only: unknown;
		let onlyFloat = false;
		this.pos++;
		this.space();
		if (this.text.charCodeAt(this.pos) === 125) {
			this.pos++;
			return object;
		}
		for (;;) {
			this.space();
			if (this.text.charCodeAt(this.pos) !== 34) {
				this.fail("a field name is expected");
			}
			const key = this.string();
			this.space();
			if (this.text.charCodeAt(this.pos++) !== 58) {
				this.fail("a : is expected");
			}
			const value = this.value(depth + 1);
			put(object, key, value);
			fields++;
			only = value;
			onlyFloat = this.floated;
			this.space();
			const c = this.text.charCodeAt(this.pos++);
			if (c === 125) {
				return fields === 1 ? special(object, only, onlyFloat) : object;
			}
			if (c !== 44) {
				this.fail("a , or } is expected");
			}
		}
	}

	private array(depth: number): unknown[] {
		const list: unknown[] = [];
		this.pos++;
		this.space();
		if (this.text.charCodeAt(this.pos) === 93) {
			this.pos++;
			return list;
		}
		for (;;) {
			list.push(this.value(depth + 1));
			this.space();
			const c = this.text.charCodeAt(this.pos++);
			if (c === 93) {
				return list;
			}
			if (c !== 44) {
				this.fail("a , or ] is expected");
			}
		}
	}

	private string(): string {
		const text = this.text;
		const start = this.pos;
		let escaped = false;
		let i = start + 1;
		for (;;) {
			const c = text.charCodeAt(i);
			if (c === 34) {
				break;
			}
			if (c === 92) {
				escaped = true;
				i++;
			} else if (Number.isNaN(c)) {
				this.fail("a string has no end");
			}
			i++;
		}
		this.pos = i + 1;
		if (!escaped) {
			return text.slice(start + 1, i);
		}
		try {
			return JSON.parse(text.slice(start, i + 1)) as string;
		} catch (error) {
			throw new ProtocolError("the reply has a bad string", { cause: error });
		}
	}

	private number(): number | bigint | Float {
		const text = this.text;
		const start = this.pos;
		let i = start;
		let negative = false;
		if (text.charCodeAt(i) === 45) {
			negative = true;
			i++;
		}
		const digitsStart = i;
		let n = 0;
		let c = text.charCodeAt(i);
		while (c >= 48 && c <= 57) {
			n = n * 10 + (c - 48);
			c = text.charCodeAt(++i);
		}
		const digits = i - digitsStart;
		if (digits === 0) {
			this.fail("a value is expected");
		}

		this.floated = c === 46 || c === 101 || c === 69;
		if (!this.floated) {
			this.pos = i;
			if (digits <= 15) {
				return negative ? -n : n;
			}
			const big = BigInt(text.slice(start, i));
			return big >= -9007199254740991n && big <= 9007199254740991n ? Number(big) : big;
		}

		if (c === 46) {
			c = text.charCodeAt(++i);
			const fraction = i;
			while (c >= 48 && c <= 57) {
				c = text.charCodeAt(++i);
			}
			if (i === fraction) {
				this.fail("a digit is expected after the .");
			}
		}
		if (c === 101 || c === 69) {
			c = text.charCodeAt(++i);
			if (c === 43 || c === 45) {
				c = text.charCodeAt(++i);
			}
			const exponent = i;
			while (c >= 48 && c <= 57) {
				c = text.charCodeAt(++i);
			}
			if (i === exponent) {
				this.fail("a digit is expected in the exponent");
			}
		}
		this.pos = i;
		const x = Number(text.slice(start, i));
		return this.tagFloats ? new Float(x) : x;
	}
}
