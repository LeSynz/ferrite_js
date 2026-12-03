import { describe, expect, test } from "vitest";
import {
	AuthenticationError,
	BadRequestError,
	ConnectionError,
	ConnectionLostError,
	DuplicateKeyError,
	FerriteError,
	InvalidError,
	isFerriteError,
	LimitError,
	serverError,
	StorageError,
	TimeoutError,
	TlsError,
	UnauthorizedError,
} from "../src/client/errors.js";
import { serialize } from "../src/client/codec.js";
import { Float, isFloat, isObjectId, ObjectId } from "../src/client/values.js";
import { ValidationError } from "../src/schema/index.js";

describe("the server's codes", () => {
	test.each([
		["bad_request", BadRequestError],
		["invalid", InvalidError],
		["duplicate", DuplicateKeyError],
		["duplicate_key", DuplicateKeyError],
		["unauthorized", UnauthorizedError],
		["limit", LimitError],
		["storage", StorageError],
	])("%s", (code, kind) => {
		const error = serverError(code, "the server's text");
		expect(error).toBeInstanceOf(kind);
		expect(error).toBeInstanceOf(FerriteError);
		expect(error).toBeInstanceOf(Error);
		expect(error.code).toBe(code);
		expect(error.message).toBe("the server's text");
		expect(error.name).toBe(kind.name);
	});

	test("an unknown code is a plain FerriteError and keeps its code", () => {
		const error = serverError("something_new", "text");
		expect(error.constructor).toBe(FerriteError);
		expect(error.code).toBe("something_new");
	});
});

describe("the client's own", () => {
	test("they have their codes and keep the cause", () => {
		const cause = new Error("root");
		const lost = new ConnectionLostError("gone", { cause });
		expect(lost).toBeInstanceOf(ConnectionError);
		expect(lost.code).toBe("connection_lost");
		expect(lost.cause).toBe(cause);
		expect(new ConnectionError("x").code).toBe("connection");
		expect(new TlsError("x")).toBeInstanceOf(ConnectionError);
		expect(new TlsError("x").code).toBe("tls");
		expect(new TimeoutError("x").code).toBe("timeout");
		expect(new AuthenticationError("unauthorized", "x")).toBeInstanceOf(UnauthorizedError);
	});
});

describe("the brand that works across two copies of the package", () => {
	test("isFerriteError is true for every kind of error of the package, and for nothing else", () => {
		for (const error of [new FerriteError("x", "y"), new TimeoutError("x"), new TlsError("x"), serverError("limit", "x"), new ValidationError([])]) {
			expect(isFerriteError(error)).toBe(true);
		}
		for (const other of [new Error("x"), { code: "timeout" }, null, undefined, "timeout", 3]) {
			expect(isFerriteError(other)).toBe(false);
		}
	});

	test("an error of another copy is known by its brand, not by its class", () => {
		class Other extends Error {
			readonly code = "timeout";
		}
		Object.defineProperty(Other.prototype, Symbol.for("ferrite-db.error"), { value: true });
		const foreign = new Other("from the other copy");
		expect(foreign).not.toBeInstanceOf(FerriteError);
		expect(isFerriteError(foreign)).toBe(true);
	});

	test("the brand is on the prototype, so it is not printed and not enumerated", () => {
		const error = new TimeoutError("x");
		expect(Object.keys(error)).not.toContain("Symbol(ferrite-db.error)");
		expect(Object.getOwnPropertySymbols(error)).toEqual([]);
	});
});

describe("the brand of ObjectId and Float", () => {
	test("isObjectId and isFloat see through a class of another copy", () => {
		const id = new ObjectId("0123456789abcdef01234567");
		expect(isObjectId(id)).toBe(true);
		expect(isFloat(new Float(1))).toBe(true);
		expect(isObjectId(new Float(1))).toBe(false);
		expect(isFloat(id)).toBe(false);
		for (const other of [null, undefined, "0123456789abcdef01234567", { hex: "0123456789abcdef01234567" }, 1, {}]) {
			expect(isObjectId(other)).toBe(false);
			expect(isFloat(other)).toBe(false);
		}
		const lookalike = Object.create(null, { hex: { value: id.hex }, [Symbol.for("ferrite-db.ObjectId")]: { value: true } });
		expect(isObjectId(lookalike)).toBe(true);
		expect(serialize({ _id: lookalike })).toBe(`{"_id":{"$oid":"${id.hex}"}}`);
		const lookfloat = Object.create(null, { value: { value: 2 }, [Symbol.for("ferrite-db.Float")]: { value: true } });
		expect(serialize({ f: lookfloat })).toBe('{"f":2.0}');
	});
});

describe("a bad id", () => {
	test("is a BadRequestError that names the value and what was expected", () => {
		const error = (() => {
			try {
				return new ObjectId("zzz");
			} catch (e) {
				return e;
			}
		})() as BadRequestError;
		expect(error).toBeInstanceOf(BadRequestError);
		expect(error.code).toBe("bad_request");
		expect(isFerriteError(error)).toBe(true);
		expect(error.message).toBe('not an ObjectId: "zzz", expected 24 hex characters');
		expect(() => new ObjectId("0123456789abcdef0123456")).toThrow(BadRequestError);
		expect(() => new ObjectId(5 as unknown as string)).toThrow(/not an ObjectId: 5/);
	});
});

describe("ObjectId in JSON", () => {
	const id = new ObjectId("0123456789ABCDEF01234567");

	test("JSON.stringify gives the hex string, and Date is as it was", () => {
		const at = new Date(1700000000000);
		expect(JSON.stringify({ _id: id, ids: [id], at })).toBe('{"_id":"0123456789abcdef01234567","ids":["0123456789abcdef01234567"],"at":"2023-11-14T22:13:20.000Z"}');
		expect(id.toJSON()).toBe("0123456789abcdef01234567");
	});

	test("the wire still has the $oid form, and a value of another copy is still known", () => {
		expect(serialize({ _id: id })).toBe('{"_id":{"$oid":"0123456789abcdef01234567"}}');
		expect(serialize({ at: new Date(5) })).toBe('{"at":{"$date":5}}');
		const lookalike = Object.create(null, { hex: { value: id.hex }, [Symbol.for("ferrite-db.ObjectId")]: { value: true } });
		expect(serialize({ _id: lookalike })).toBe('{"_id":{"$oid":"0123456789abcdef01234567"}}');
	});
});
