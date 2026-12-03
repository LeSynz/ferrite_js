import { BadRequestError } from "./errors.js";

// Value classes shared by the client and the models. JS has one number type and ferrite has Int (i64)
// and Float (f64), so a whole-number float needs a marker or it would be written as an Int.
//
// The ESM and the CommonJS build can both be loaded, and then there are two classes of each. A brand
// on the prototype, found by a global symbol, is what tells a value of either copy, not instanceof.
const OBJECT_ID = Symbol.for("ferrite-db.ObjectId");
const FLOAT = Symbol.for("ferrite-db.Float");

function branded(value: unknown, brand: symbol): boolean {
	return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[brand] === true;
}

export function isObjectId(value: unknown): value is ObjectId {
	return branded(value, OBJECT_ID);
}

export function isFloat(value: unknown): value is Float {
	return branded(value, FLOAT);
}

export class ObjectId {
	readonly hex: string;

	constructor(hex: string) {
		if (!/^[0-9a-f]{24}$/i.test(hex)) {
			throw new BadRequestError("bad_request", `not an ObjectId: ${typeof hex === "string" ? JSON.stringify(hex) : String(hex)}, expected 24 hex characters`);
		}
		this.hex = hex.toLowerCase();
	}

	toString(): string {
		return this.hex;
	}

	// for JSON.stringify and the HTTP layers on top of it: the wire form is written by the codec
	toJSON(): string {
		return this.hex;
	}

	equals(other: unknown): boolean {
		return isObjectId(other) && other.hex === this.hex;
	}
}

export class Float {
	constructor(readonly value: number) {}

	valueOf(): number {
		return this.value;
	}
}

Object.defineProperty(ObjectId.prototype, OBJECT_ID, { value: true });
Object.defineProperty(Float.prototype, FLOAT, { value: true });

export function float(value: number): Float {
	return new Float(value);
}
