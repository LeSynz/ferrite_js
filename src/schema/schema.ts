import type { Issue } from "./errors.js";
import { ValidationError } from "./errors.js";
import type { ParseOptions } from "./field.js";
import { ObjectField, ObjectIdField } from "./fields.js";
import type { AnyField, Doc, DocInput, Draft, Paths, Shape } from "./types.js";

export interface IndexSpec {
	fields: Record<string, 1>;
	unique: boolean;
}

export interface IndexOptions {
	unique?: boolean;
}

export class Schema<S extends Shape> {
	declare readonly "~out": Doc<S>;
	declare readonly "~in": DocInput<S>;

	readonly shape: S;
	private readonly root: ObjectField<Shape>;

	private readonly compound: readonly IndexSpec[];

	constructor(shape: S, compound: readonly IndexSpec[] = []) {
		if (Object.hasOwn(shape, "_id")) throw new TypeError("_id is added by the schema, leave it out");
		this.shape = shape;
		this.compound = compound;
		this.root = new ObjectField({ _id: new ObjectIdField().optional(), ...shape });
	}

	// The same schema with more fields, and the same compound indexes
	extend<E extends Shape>(fields: E): Schema<S & E> {
		return new Schema({ ...this.shape, ...fields }, this.compound);
	}

	// Checks the input, trims and lowercases, fills in defaults. Throws a ValidationError with every issue.
	parse(input: unknown, options: ParseOptions = {}): Draft<S> {
		const issues: Issue[] = [];
		const result = this.root._parse(input, "", issues, options.strict ?? true);
		if (issues.length > 0) throw new ValidationError(issues);
		return result as Draft<S>;
	}

	// For the paths of an update ($set): each value is checked against the field at its path.
	// Nothing is required and no defaults are filled in.
	parsePartial(update: Record<string, unknown>, options: ParseOptions = {}): Record<string, unknown> {
		const strict = options.strict ?? true;
		const issues: Issue[] = [];
		const out: Record<string, unknown> = {};
		for (const [path, value] of Object.entries(update)) {
			if (value === undefined) continue;
			const field = this.field(path);
			if (field === undefined) {
				if (strict) issues.push({ path, message: "unknown field" });
				continue;
			}
			out[path] = field._parse(value, path, issues, strict);
		}
		if (issues.length > 0) throw new ValidationError(issues);
		return out;
	}

	// The value as the client sends it: floats become Float so a whole one stays a float
	encode(value: Draft<S>): Record<string, unknown> {
		return this.root._encode(value) as Record<string, unknown>;
	}

	encodePartial(update: Record<string, unknown>): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const [path, value] of Object.entries(update)) {
			out[path] = this.field(path)?._encode(value) ?? value;
		}
		return out;
	}

	// What the client returns, as the types say. Not validated, fields the schema doesn't know are kept.
	decode(wire: unknown): Doc<S> {
		return this.root._decode(wire) as Doc<S>;
	}

	// The field at a dotted path (address.city, items.0.name, items.$[].name), or undefined
	field(path: string): AnyField | undefined {
		let current: AnyField | undefined = this.root;
		for (const part of path.split(".")) {
			current = current._child(part);
			if (current === undefined) return undefined;
		}
		return current;
	}

	// An index over several paths. The value is always 1: the server has no index directions. Gives a
	// new schema, so declarations chain.
	index(fields: { [P in Paths<Doc<S>>]?: 1 }, options: IndexOptions = {}): Schema<S> {
		const paths = Object.keys(fields);
		if (paths.length === 0) throw new TypeError("an index needs at least one path");
		for (const path of paths) {
			if (this.field(path) === undefined) throw new TypeError(`no field at ${path} to index`);
			if ((fields as Record<string, unknown>)[path] !== 1) {
				throw new TypeError(`index ${path}: the server has no index directions, use 1`);
			}
		}
		const spec = { fields: { ...fields } as Record<string, 1>, unique: options.unique ?? false };
		return new Schema(this.shape, [...this.compound, spec]);
	}

	// The indexes of the fields, then the ones declared with index(). The same paths are listed once.
	indexes(): IndexSpec[] {
		const found = new Map<string, boolean>();
		this.root._indexes("", found);
		const all = [...found].map(([path, unique]): IndexSpec => ({ fields: { [path]: 1 }, unique }));
		for (const spec of this.compound) {
			const same = all.find((other) => Object.keys(other.fields).join("\0") === Object.keys(spec.fields).join("\0"));
			if (same === undefined) {
				all.push({ fields: { ...spec.fields }, unique: spec.unique });
			} else {
				same.unique ||= spec.unique;
			}
		}
		return all;
	}
}

export function schema<S extends Shape>(shape: S & { _id?: never }): Schema<S>;
export function schema<S extends Shape>(object: ObjectField<S>): Schema<S>;
export function schema(shape: Shape | ObjectField<Shape>): Schema<Shape> {
	return new Schema(shape instanceof ObjectField ? shape.shape : shape);
}
