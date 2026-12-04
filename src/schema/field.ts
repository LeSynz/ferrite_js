import { ValidationError, type Issue } from "./errors.js";
import type { AnyField } from "./types.js";

export interface ParseOptions {
	// false strips unknown fields instead of reporting them
	strict?: boolean;
}

export type FieldKind =
	| "string"
	| "int"
	| "float"
	| "bigint"
	| "boolean"
	| "date"
	| "objectId"
	| "array"
	| "object"
	| "enum"
	| "literal"
	| "union"
	| "any";

interface Rule {
	test: (value: unknown) => boolean;
	message: string;
}

// absent only for an optional field with no default
type Parsed<Out, Opt extends boolean, Def extends boolean> = Opt extends true
	? Def extends true
		? Out
		: Out | undefined
	: Out;

export function join(path: string, key: string | number): string {
	return path === "" ? String(key) : `${path}.${key}`;
}

// structuredClone would turn an ObjectId in a default into a plain object, so copy by hand
function copy(value: unknown): unknown {
	if (value instanceof Date) return new Date(value.getTime());
	if (Array.isArray(value)) return value.map(copy);
	if (typeof value !== "object" || value === null) return value;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return value;
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
}

export function describe(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (typeof value === "object") {
		const name = Object.getPrototypeOf(value)?.constructor?.name;
		return name === undefined || name === "Object" ? "object" : name;
	}
	return typeof value;
}

export function expected(what: string, value: unknown): string {
	return `expected ${what}, got ${describe(value)}`;
}

// what a reference points at: the doc populate() puts in place of the id, and the references of that doc
export interface Link<D = unknown, Rf = {}> {
	readonly "~doc": D;
	readonly "~refs": Rf;
}

interface Lookup extends PromiseLike<unknown[]> {
	select(projection: any): Lookup;
	populate(...args: any[]): Lookup;
}

export interface RefTarget<D = unknown, Rf = {}> {
	readonly name: string;
	readonly "~out": D;
	readonly "~refs": Rf;
	find(filter: any): Lookup;
	// checks the paths below a reference before anything is sent
	_targets(paths: readonly { path: string; select?: any }[], prefix: string): unknown;
}

export abstract class Field<
	Out,
	In = Out,
	Opt extends boolean = false,
	Def extends boolean = false,
	Ref = unknown,
	Hid extends boolean = boolean,
> {
	declare readonly "~out": Out;
	declare readonly "~in": In;
	declare readonly "~opt": Opt;
	declare readonly "~def": Def;
	// the doc a ref points at, unknown for non-ref fields
	declare readonly "~ref": Ref;
	// left out of what a model reads
	declare readonly "~hidden": Hid;

	abstract readonly kind: FieldKind;

	private isOptional = false;
	private isNullable = false;
	private isUnique = false;
	private isIndexed = false;
	private isHidden = false;
	private fallback: (() => unknown) | undefined = undefined;
	private rules: readonly Rule[] = [];

	optional(): Field<Out, In, true, Def, Ref, Hid> {
		return this.with({ isOptional: true }) as unknown as Field<Out, In, true, Def, Ref, Hid>;
	}

	nullable(): Field<Out | null, In | null, Opt, Def, Ref, Hid> {
		return this.with({ isNullable: true }) as unknown as Field<Out | null, In | null, Opt, Def, Ref, Hid>;
	}

	// a plain value is copied per parse, so docs never share it
	default(value: In | (() => In)): Field<Out, In, Opt, true, Ref, Hid> {
		const make = typeof value === "function" ? (value as () => unknown) : () => copy(value);
		return this.with({ fallback: make }) as unknown as Field<Out, In, Opt, true, Ref, Hid>;
	}

	// a top-level field of a model: reads leave it out unless select() asks for it
	hidden(): Field<Out, In, Opt, Def, Ref, true> {
		return this.with({ isHidden: true }) as unknown as Field<Out, In, Opt, Def, Ref, true>;
	}

	unique(): this {
		return this.with({ isUnique: true });
	}

	index(): this {
		return this.with({ isIndexed: true });
	}

	validate(test: (value: Out) => boolean, message: string): this {
		const rule = { test: test as (value: unknown) => boolean, message };
		return this.with({ rules: [...this.rules, rule] });
	}

	parse(value: unknown, options: ParseOptions = {}): Parsed<Out, Opt, Def> {
		const issues: Issue[] = [];
		const result = this._parse(value, "", issues, options.strict ?? true);
		if (issues.length > 0) throw new ValidationError(issues);
		return result as Parsed<Out, Opt, Def>;
	}

	encode(value: Out): unknown {
		return this._encode(value);
	}

	decode(wire: unknown): Out {
		return this._decode(wire) as Out;
	}


	_parse(value: unknown, path: string, issues: Issue[], strict: boolean): unknown {
		if (value === undefined) {
			if (this.fallback === undefined) {
				if (!this.isOptional) issues.push({ path, message: "required" });
				return undefined;
			}
			value = this.fallback();
		}
		if (value === null && this.isNullable) return null;
		const before = issues.length;
		const result = this._check(value, path, issues, strict);
		if (issues.length === before) {
			for (const rule of this.rules) {
				if (!rule.test(result)) issues.push({ path, message: rule.message });
			}
		}
		return result;
	}

	_encode(value: unknown): unknown {
		return value === null || value === undefined ? value : this._write(value);
	}

	_decode(wire: unknown): unknown {
		return wire === null || wire === undefined ? wire : this._read(wire);
	}

	_hidden(): boolean {
		return this.isHidden;
	}

	_indexes(path: string, found: Map<string, boolean>): void {
		if (path === "" || !(this.isUnique || this.isIndexed)) return;
		found.set(path, (found.get(path) ?? false) || this.isUnique);
	}

	_ref(): RefTarget | undefined {
		return undefined;
	}

	_child(_segment: string): AnyField | undefined {
		return undefined;
	}

	// min and max of a number, for $inc
	_bounds(): { min: number | bigint | undefined; max: number | bigint | undefined } {
		return { min: undefined, max: undefined };
	}

	// the key can be missing from a doc: marked optional
	_optional(): boolean {
		return this.isOptional;
	}

	// a doc can't be written without it: not optional, no default
	_required(): boolean {
		return !this.isOptional && this.fallback === undefined;
	}

	_label(): string {
		return this.kind;
	}

	protected abstract _check(
		value: unknown,
		path: string,
		issues: Issue[],
		strict: boolean,
	): unknown;

	protected _write(value: unknown): unknown {
		return value;
	}

	protected _read(wire: unknown): unknown {
		return wire;
	}

	protected with(patch: object): this {
		const copy = Object.create(Object.getPrototypeOf(this)) as this;
		return Object.assign(copy, this, patch);
	}
}
