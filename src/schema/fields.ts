import { Float, isFloat, isObjectId, type ObjectId } from "../client/values.js";
import type { Issue } from "./errors.js";
import { Field, expected, join, type RefTarget } from "./field.js";
import type { AnyField, ObjectIn, ObjectOut, Shape } from "./types.js";

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;
const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER);

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

export class StringField extends Field<string> {
	readonly kind = "string";
	private minLength: number | undefined = undefined;
	private maxLength: number | undefined = undefined;
	private exactLength: number | undefined = undefined;
	private patterns: readonly { regex: RegExp; message: string }[] = [];
	private doTrim = false;
	private letterCase: "lower" | "upper" | undefined = undefined;

	min(length: number): this {
		return this.with({ minLength: length });
	}

	max(length: number): this {
		return this.with({ maxLength: length });
	}

	length(length: number): this {
		return this.with({ exactLength: length });
	}

	regex(pattern: RegExp, message?: string): this {
		// g and y make test() remember where it stopped, so a second parse could fail
		const regex = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ""));
		const entry = { regex, message: message ?? `must match ${regex}` };
		return this.with({ patterns: [...this.patterns, entry] });
	}

	trim(): this {
		return this.with({ doTrim: true });
	}

	lowercase(): this {
		return this.with({ letterCase: "lower" });
	}

	uppercase(): this {
		return this.with({ letterCase: "upper" });
	}

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (typeof value !== "string") {
			issues.push({ path, message: expected("string", value) });
			return value;
		}
		let text = value;
		if (this.doTrim) text = text.trim();
		if (this.letterCase === "lower") text = text.toLowerCase();
		if (this.letterCase === "upper") text = text.toUpperCase();

		const fail = (message: string) => issues.push({ path, message });
		if (this.minLength !== undefined && text.length < this.minLength) {
			fail(`must be at least ${plural(this.minLength, "character")}`);
		}
		if (this.maxLength !== undefined && text.length > this.maxLength) {
			fail(`must be at most ${plural(this.maxLength, "character")}`);
		}
		if (this.exactLength !== undefined && text.length !== this.exactLength) {
			fail(`must be exactly ${plural(this.exactLength, "character")}`);
		}
		for (const pattern of this.patterns) {
			if (!pattern.regex.test(text)) fail(pattern.message);
		}
		return text;
	}
}

abstract class NumberField extends Field<number> {
	private lowest: number | undefined = undefined;
	private highest: number | undefined = undefined;

	min(limit: number): this {
		return this.with({ lowest: limit });
	}

	max(limit: number): this {
		return this.with({ highest: limit });
	}

	protected abstract _type(value: unknown): string | undefined;

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		const problem = this._type(value);
		if (problem !== undefined) {
			issues.push({ path, message: problem });
			return value;
		}
		const number = value as number;
		if (this.lowest !== undefined && number < this.lowest) {
			issues.push({ path, message: `must be at least ${this.lowest}` });
		}
		if (this.highest !== undefined && number > this.highest) {
			issues.push({ path, message: `must be at most ${this.highest}` });
		}
		return value;
	}
}

export class IntField extends NumberField {
	readonly kind = "int";

	protected _type(value: unknown): string | undefined {
		if (typeof value !== "number") return expected("an integer", value);
		if (Number.isSafeInteger(value)) return undefined;
		if (Number.isInteger(value)) return "must be a safe integer, use t.bigint() beyond 2^53";
		return expected("an integer", value);
	}

	// -0 is a whole number to JS but the wire would take it for a float, so an int is never -0
	protected override _check(value: unknown, path: string, issues: Issue[]): unknown {
		const checked = super._check(value, path, issues);
		return checked === 0 ? 0 : checked;
	}

	protected override _read(wire: unknown): unknown {
		const safe = typeof wire === "bigint" && wire >= -SAFE_MAX && wire <= SAFE_MAX;
		return safe ? Number(wire) : wire;
	}
}

export class FloatField extends NumberField {
	readonly kind = "float";

	protected _type(value: unknown): string | undefined {
		if (typeof value !== "number") return expected("a number", value);
		return Number.isFinite(value) ? undefined : "must be a finite number";
	}

	protected override _write(value: unknown): unknown {
		return typeof value === "number" ? new Float(value) : value;
	}

	protected override _read(wire: unknown): unknown {
		return isFloat(wire) ? wire.value : wire;
	}
}

export class BigIntField extends Field<bigint> {
	readonly kind = "bigint";
	private lowest: bigint | undefined = undefined;
	private highest: bigint | undefined = undefined;

	min(limit: bigint): this {
		return this.with({ lowest: limit });
	}

	max(limit: bigint): this {
		return this.with({ highest: limit });
	}

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (typeof value !== "bigint") {
			issues.push({ path, message: expected("a bigint", value) });
			return value;
		}
		if (value < I64_MIN || value > I64_MAX) {
			issues.push({ path, message: "must fit in a 64-bit integer" });
		}
		if (this.lowest !== undefined && value < this.lowest) {
			issues.push({ path, message: `must be at least ${this.lowest}` });
		}
		if (this.highest !== undefined && value > this.highest) {
			issues.push({ path, message: `must be at most ${this.highest}` });
		}
		return value;
	}

	protected override _read(wire: unknown): unknown {
		return typeof wire === "number" && Number.isInteger(wire) ? BigInt(wire) : wire;
	}
}

export class BooleanField extends Field<boolean> {
	readonly kind = "boolean";

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (typeof value !== "boolean") issues.push({ path, message: expected("a boolean", value) });
		return value;
	}
}

export class DateField extends Field<Date> {
	readonly kind = "date";
	private earliest: Date | undefined = undefined;
	private latest: Date | undefined = undefined;

	min(limit: Date): this {
		return this.with({ earliest: limit });
	}

	max(limit: Date): this {
		return this.with({ latest: limit });
	}

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (!(value instanceof Date)) {
			issues.push({ path, message: expected("a date", value) });
			return value;
		}
		const time = value.getTime();
		if (Number.isNaN(time)) {
			issues.push({ path, message: "must be a valid date" });
			return value;
		}
		if (this.earliest !== undefined && time < this.earliest.getTime()) {
			issues.push({ path, message: `must be on or after ${this.earliest.toISOString()}` });
		}
		if (this.latest !== undefined && time > this.latest.getTime()) {
			issues.push({ path, message: `must be on or before ${this.latest.toISOString()}` });
		}
		return value;
	}
}

export class ObjectIdField extends Field<ObjectId> {
	readonly kind = "objectId";
	private target: RefTarget | undefined = undefined;

	// The id of a document of that model, for populate(). Call it before optional(), nullable() and default().
	ref<D>(target: RefTarget<D>): Field<ObjectId, ObjectId, false, false, D> {
		if (typeof target?.find !== "function") throw new TypeError("ref() needs a model, is it defined before this schema?");
		return this.with({ target }) as unknown as Field<ObjectId, ObjectId, false, false, D>;
	}

	override _ref(): RefTarget | undefined {
		return this.target;
	}

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (!isObjectId(value)) issues.push({ path, message: expected("an ObjectId", value) });
		return value;
	}
}

export class EnumField<V extends string | number> extends Field<V> {
	readonly kind = "enum";

	constructor(private readonly values: readonly V[]) {
		super();
	}

	override _label(): string {
		return this.values.map((value) => JSON.stringify(value)).join(" | ");
	}

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (!(this.values as readonly unknown[]).includes(value)) {
			issues.push({ path, message: expected(this._label(), value) });
		}
		return value;
	}
}

export class LiteralField<V extends string | number | boolean | bigint> extends Field<V> {
	readonly kind = "literal";

	constructor(private readonly literal: V) {
		super();
	}

	override _label(): string {
		return typeof this.literal === "bigint" ? `${this.literal}n` : JSON.stringify(this.literal);
	}

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (value !== this.literal) issues.push({ path, message: expected(this._label(), value) });
		return value;
	}
}

export class AnyValueField extends Field<unknown> {
	readonly kind = "any";

	protected _check(value: unknown, path: string, issues: Issue[]): unknown {
		if (typeof value === "function" || typeof value === "symbol") {
			issues.push({ path, message: expected("a plain value", value) });
		}
		return value;
	}
}

export class ArrayField<El extends Field<unknown, unknown, false, boolean>> extends Field<
	El["~out"][],
	El["~in"][],
	false,
	false,
	El["~ref"]
> {
	readonly kind = "array";
	private shortest: number | undefined = undefined;
	private longest: number | undefined = undefined;

	constructor(readonly element: El) {
		super();
	}

	min(length: number): this {
		return this.with({ shortest: length });
	}

	max(length: number): this {
		return this.with({ longest: length });
	}

	override _ref(): RefTarget | undefined {
		return this.element._ref();
	}

	override _child(segment: string): AnyField | undefined {
		// A position, or the positional operators of an update ($, $[], $[name])
		if (/^(?:\d+|\$(?:\[[a-z][A-Za-z0-9]*\]|\[\])?)$/.test(segment)) return this.element;
		return this.element._child(segment);
	}

	override _indexes(path: string, found: Map<string, boolean>): void {
		super._indexes(path, found);
		this.element._indexes(path, found);
	}

	protected _check(value: unknown, path: string, issues: Issue[], strict: boolean): unknown {
		if (!Array.isArray(value)) {
			issues.push({ path, message: expected("an array", value) });
			return value;
		}
		if (this.shortest !== undefined && value.length < this.shortest) {
			issues.push({ path, message: `must have at least ${plural(this.shortest, "item")}` });
		}
		if (this.longest !== undefined && value.length > this.longest) {
			issues.push({ path, message: `must have at most ${plural(this.longest, "item")}` });
		}
		const out: unknown[] = [];
		for (let i = 0; i < value.length; i++) {
			out.push(this.element._parse(value[i], join(path, i), issues, strict));
		}
		return out;
	}

	protected override _write(value: unknown): unknown {
		return Array.isArray(value) ? value.map((item) => this.element._encode(item)) : value;
	}

	protected override _read(wire: unknown): unknown {
		return Array.isArray(wire) ? wire.map((item) => this.element._decode(item)) : wire;
	}
}

export class ObjectField<S extends Shape> extends Field<ObjectOut<S>, ObjectIn<S>> {
	readonly kind = "object";

	constructor(readonly shape: S) {
		super();
		for (const key of Object.keys(shape)) {
			if (key === "" || key.includes(".") || key.startsWith("$") || key === "__proto__") {
				throw new TypeError(`bad field name "${key}": it can't be empty, hold a "." or start with "$"`);
			}
		}
	}

	override _child(segment: string): AnyField | undefined {
		return Object.hasOwn(this.shape, segment) ? this.shape[segment] : undefined;
	}

	override _indexes(path: string, found: Map<string, boolean>): void {
		super._indexes(path, found);
		for (const [key, field] of Object.entries(this.shape)) field._indexes(join(path, key), found);
	}

	protected _check(value: unknown, path: string, issues: Issue[], strict: boolean): unknown {
		if (!isPlainObject(value)) {
			issues.push({ path, message: expected("an object", value) });
			return value;
		}
		const out: Record<string, unknown> = {};
		for (const [key, field] of Object.entries(this.shape)) {
			const own = Object.hasOwn(value, key) ? value[key] : undefined;
			const result = field._parse(own, join(path, key), issues, strict);
			if (result !== undefined) out[key] = result;
		}
		if (strict) {
			for (const key of Object.keys(value)) {
				if (!Object.hasOwn(this.shape, key)) issues.push({ path: join(path, key), message: "unknown field" });
			}
		}
		return out;
	}

	// Keys the schema doesn't know are kept: parse has already rejected or stripped them in a document
	// that is written, and in a filter dropping one would match more than it says
	protected override _write(value: unknown): unknown {
		if (!isPlainObject(value)) return value;
		const out: Record<string, unknown> = { ...value };
		for (const [key, field] of Object.entries(this.shape)) {
			if (Object.hasOwn(value, key) && value[key] !== undefined) out[key] = field._encode(value[key]);
		}
		return out;
	}

	// Reads are not validated, so fields the schema doesn't know are kept
	protected override _read(wire: unknown): unknown {
		if (!isPlainObject(wire)) return wire;
		const out: Record<string, unknown> = { ...wire };
		for (const [key, field] of Object.entries(this.shape)) {
			if (Object.hasOwn(wire, key)) out[key] = field._decode(wire[key]);
		}
		return out;
	}
}

export class UnionField<M extends readonly AnyField[]> extends Field<M[number]["~out"], M[number]["~in"]> {
	readonly kind = "union";

	constructor(private readonly members: M) {
		super();
	}

	override _label(): string {
		return this.members.map((member) => member._label()).join(" or ");
	}

	override _child(segment: string): AnyField | undefined {
		for (const member of this.members) {
			const child = member._child(segment);
			if (child !== undefined) return child;
		}
		return undefined;
	}

	override _indexes(path: string, found: Map<string, boolean>): void {
		super._indexes(path, found);
		for (const member of this.members) member._indexes(path, found);
	}

	protected _check(value: unknown, path: string, issues: Issue[], strict: boolean): unknown {
		for (const member of this.members) {
			const own: Issue[] = [];
			const result = member._parse(value, path, own, strict);
			if (own.length === 0) return result;
		}
		issues.push({ path, message: expected(this._label(), value) });
		return value;
	}

	protected override _write(value: unknown): unknown {
		const member = this.members.find((member) => this.accepts(member, value, true));
		return member === undefined ? value : member._encode(value);
	}

	// A number from the server could belong to an int member or a bigint one, so each
	// member decodes it and the first whose result it accepts wins
	protected override _read(wire: unknown): unknown {
		for (const member of this.members) {
			const candidate = member._decode(wire);
			if (this.accepts(member, candidate, false)) return candidate;
		}
		return wire;
	}

	private accepts(member: AnyField, value: unknown, strict: boolean): boolean {
		const own: Issue[] = [];
		member._parse(value, "", own, strict);
		return own.length === 0;
	}
}
