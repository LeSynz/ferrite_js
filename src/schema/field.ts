import { ValidationError, type Issue } from "./errors.js";

export interface ParseOptions {
	// false strips fields the schema does not know, instead of reporting them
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

// The result of a parse: absent only if the field is optional and has no default
type Parsed<Out, Opt extends boolean, Def extends boolean> = Opt extends true
	? Def extends true
		? Out
		: Out | undefined
	: Out;

export function join(path: string, key: string | number): string {
	return path === "" ? String(key) : `${path}.${key}`;
}

// structuredClone would turn an ObjectId inside a default into a plain object, so the copy is by hand:
// plain objects, arrays and dates are copied, and anything else is immutable or not valid anyway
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

// What ref() takes: a model. D is what it reads, which populate() puts in place of the id.
export interface RefTarget<D = unknown> {
	readonly name: string;
	readonly "~out": D;
	find(filter: any): PromiseLike<unknown[]>;
}

export abstract class Field<
	Out,
	In = Out,
	Opt extends boolean = false,
	Def extends boolean = false,
	Ref = unknown,
> {
	declare readonly "~out": Out;
	declare readonly "~in": In;
	declare readonly "~opt": Opt;
	declare readonly "~def": Def;
	// the document a reference points at, unknown for a field that is not one
	declare readonly "~ref": Ref;

	abstract readonly kind: FieldKind;

	private isOptional = false;
	private isNullable = false;
	private isUnique = false;
	private isIndexed = false;
	private fallback: (() => unknown) | undefined = undefined;
	private rules: readonly Rule[] = [];

	optional(): Field<Out, In, true, Def, Ref> {
		return this.with({ isOptional: true }) as unknown as Field<Out, In, true, Def, Ref>;
	}

	nullable(): Field<Out | null, In | null, Opt, Def, Ref> {
		return this.with({ isNullable: true }) as unknown as Field<Out | null, In | null, Opt, Def, Ref>;
	}

	// A function is called for each parse. Any other value is copied for each parse, so a default is
	// never shared between documents.
	default(value: In | (() => In)): Field<Out, In, Opt, true, Ref> {
		const make = typeof value === "function" ? (value as () => unknown) : () => copy(value);
		return this.with({ fallback: make }) as unknown as Field<Out, In, Opt, true, Ref>;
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

	// Everything below is used by the schema and the other fields, not by callers.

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

	_indexes(path: string, found: Map<string, boolean>): void {
		if (path === "" || !(this.isUnique || this.isIndexed)) return;
		found.set(path, (found.get(path) ?? false) || this.isUnique);
	}

	// the model this field's ids point at, for populate()
	_ref(): RefTarget | undefined {
		return undefined;
	}

	// The field one path segment down, or undefined
	_child(_segment: string): Field<unknown, unknown, boolean, boolean> | undefined {
		return undefined;
	}

	// a document can't be without it: it is not optional and has no default to put there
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
