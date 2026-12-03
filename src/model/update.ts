import { rejectUndefined } from "../client/codec.js";
import { ValidationError, type AnyField, type Issue } from "../schema/index.js";
import {
	elementOf,
	encodeCondition,
	encodeWith,
	isPlain,
	type ElemCondition,
	type Element,
	type FieldLookup,
	type Has,
	type Leaf,
} from "./filter.js";
import type { Direction, ObjectPaths } from "./sort.js";

// $ (the element the filter matched), $[] (all) or $[name] (those an array filter lets through). A
// position (items.0) is only checked at the end of a path, since a pattern for each costs too much.
type Position<Id extends string> = "$" | "$[]" | (string extends Id ? never : `$[${Id}]`);
type AnyPosition = `${number}` | "$" | `$[${string}]`;

type Below<V, Id extends string, N extends unknown[]> = V extends Leaf
	? never
	: V extends readonly (infer E)[]
		? Position<Id> | `${number}` | `${Position<Id>}.${Below<E, Id, N>}`
		: WritePaths<V, Id, N>;

// Paths an update can write: through documents, and through an array only by a position or a
// positional operator, since a field name doesn't go through an array there
export type WritePaths<T, Id extends string = string, N extends unknown[] = []> = N["length"] extends 6
	? never
	: {
			[K in keyof T & string]: K | `${K}.${Below<T[K], Id, [...N, 0]>}`;
		}[keyof T & string];

// The type at a write path, with undefined where the key is optional
type WriteRaw<T, P extends string> = T extends Leaf
	? never
	: T extends readonly (infer E)[]
		? P extends `${infer H}.${infer R}`
			? H extends AnyPosition
				? WriteRaw<E, R>
				: never
			: P extends AnyPosition
				? E
				: never
		: P extends `${infer H}.${infer R}`
			? H extends keyof T
				? WriteRaw<T[H], R>
				: never
			: P extends keyof T
				? T[P]
				: never;

export type WriteValue<T, P extends string> = Exclude<WriteRaw<T, P>, undefined>;

type ElementOf<V> = unknown extends V ? unknown : V extends readonly (infer E)[] ? E : never;
type Amount<V> = (Has<V, number> extends true ? number : never) | (Has<V, bigint> extends true ? bigint : never);
type Whole = number | bigint;

type PushValue<E> =
	| E
	| {
			$each: readonly E[];
			$position?: number;
			$slice?: number;
			$sort?: Direction | SortBy<E>;
	  };

// One field of the elements, since a document has no order of its fields to say which comes first
type SortBy<E> = E extends Leaf
	? never
	: {
			[K in ObjectPaths<E>]: { [Q in K]: Direction } & { [R in Exclude<ObjectPaths<E>, K>]?: never };
		}[ObjectPaths<E>];

type Bit =
	| { and: Whole; or?: never; xor?: never }
	| { or: Whole; and?: never; xor?: never }
	| { xor: Whole; and?: never; or?: never };

type Key<C, P> = C extends true ? P : never;

// The letters are written out and not an alias, which the declaration bundler drops from a template literal.
// Not worked out, to keep the number of paths down: a position inside a longer path (items.0.sku),
// and, without the names of the array filters, a path through $[name]. Checking those by pattern
// would match too much, since ${string} runs over the dots of a longer path.
type Loose<Id extends string> = { [path: `${string}.${number}.${string}`]: unknown } & (string extends Id
	? { [path: `${string}$[${"a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m" | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z"}${string}`]: unknown }
	: unknown);

type Body<T, Id extends string> = {
	$set?: { [P in WritePaths<T, Id>]?: WriteValue<T, P> } & Loose<Id>;
	$setOnInsert?: { [P in WritePaths<T, Id>]?: WriteValue<T, P> } & Loose<Id>;
	$min?: { [P in WritePaths<T, Id>]?: WriteValue<T, P> } & Loose<Id>;
	$max?: { [P in WritePaths<T, Id>]?: WriteValue<T, P> } & Loose<Id>;
	// Only what can be missing, since taking away a required field would break the schema
	$unset?: { [P in WritePaths<T, Id> as undefined extends WriteRaw<T, P> ? P : never]?: true | 1 | "" } & Loose<Id>;
	$inc?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, Whole>, P>]?: Amount<WriteValue<T, P>> } & Loose<Id>;
	$mul?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, Whole>, P>]?: Amount<WriteValue<T, P>> } & Loose<Id>;
	$rename?: { [P in ObjectPaths<T>]?: ObjectPaths<T> };
	$currentDate?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, Date>, P>]?: true | { $type: "date" } } & Loose<Id>;
	$bit?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, Whole>, P>]?: Bit } & Loose<Id>;
	$push?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, readonly unknown[]>, P>]?: PushValue<ElementOf<WriteValue<T, P>>> } & Loose<Id>;
	$addToSet?: {
		[P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, readonly unknown[]>, P>]?:
			| ElementOf<WriteValue<T, P>>
			| { $each: readonly ElementOf<WriteValue<T, P>>[] };
	} & Loose<Id>;
	$pull?: {
		[P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, readonly unknown[]>, P>]?:
			| ElementOf<WriteValue<T, P>>
			| ElemCondition<Element<WriteValue<T, P>>>;
	} & Loose<Id>;
	$pullAll?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, readonly unknown[]>, P>]?: readonly ElementOf<WriteValue<T, P>>[] } & Loose<Id>;
	$pop?: { [P in WritePaths<T, Id> as Key<Has<WriteValue<T, P>, readonly unknown[]>, P>]?: Direction } & Loose<Id>;
};

// _id can't be changed. Id is the names given to the array filters ($[name]): with them the
// paths through $[name] are checked like the others, without them they are not.
export type UpdateOps<D, Id extends string = string> = Body<Omit<D, "_id">, Id>;

// One document for each name used as $[name]: conditions on `name` (the element) or `name.field`.
// The names are the caller's, so there is no telling the element type here.
export type ArrayFilter = {
	[condition: string]: unknown;
	$and?: readonly ArrayFilter[];
	$or?: readonly ArrayFilter[];
};
export type ArrayFilters = readonly ArrayFilter[];

function encodeTarget(op: string, path: string, field: AnyField | undefined, value: unknown, issues: Issue[]): unknown {
	switch (op) {
		case "$set":
		case "$setOnInsert":
		case "$min":
		case "$max":
			return field?._encode(value) ?? value;
		case "$inc":
		case "$mul":
			// an int field that gets 0.5 would turn into a float on the server
			if (field?.kind === "int" && typeof value === "number" && !Number.isInteger(value)) {
				issues.push({ path, message: `${op} on an int field needs a whole number` });
			}
			return field?._encode(value) ?? value;
		case "$push":
		case "$addToSet": {
			const element = elementOf(field);
			if (element === undefined) return value;
			if (isPlain(value) && Array.isArray(value.$each)) {
				return { ...value, $each: value.$each.map((item) => element._encode(item)) };
			}
			return element._encode(value);
		}
		case "$pull": {
			const element = elementOf(field);
			if (isPlain(value) && element?.kind === "object" && !Object.keys(value).every((key) => key.startsWith("$"))) {
				return encodeWith((sub) => sub.split(".").reduce<AnyField | undefined>((f, part) => f?._child(part), element), value);
			}
			return encodeCondition(element, value);
		}
		case "$pullAll": {
			const element = elementOf(field);
			return element !== undefined && Array.isArray(value) ? value.map((item) => element._encode(item)) : value;
		}
		default:
			return value;
	}
}

// An update as the wire takes it: values written to float fields become Float, so a whole one
// stays a float. Throws a ValidationError for $inc or $mul of a fraction on an int field. Paths
// the schema doesn't know are left as they are.
export function encodeUpdate(schema: FieldLookup, update: Record<string, unknown>): Record<string, unknown> {
	rejectUndefined(update, "update");
	const issues: Issue[] = [];
	const out: Record<string, unknown> = {};
	for (const [op, targets] of Object.entries(update)) {
		if (!isPlain(targets)) {
			out[op] = targets;
			continue;
		}
		const encoded: Record<string, unknown> = {};
		for (const [path, value] of Object.entries(targets)) {
			encoded[path] = encodeTarget(op, path, schema.field(path), value, issues);
		}
		out[op] = encoded;
	}
	if (issues.length > 0) throw new ValidationError(issues);
	return out;
}

export interface UpdateSchema extends FieldLookup {
	parsePartial(update: Record<string, unknown>): Record<string, unknown>;
}

// Checks what an update writes against the schema, and returns it with the values parsed (trimmed,
// lowercased). Every issue is reported at once. Operators that take no value of a field are left alone.
export function validateUpdate(schema: UpdateSchema, update: Record<string, unknown>): Record<string, unknown> {
	rejectUndefined(update, "update");
	const issues: Issue[] = [];
	const out: Record<string, unknown> = {};
	for (const [op, targets] of Object.entries(update)) {
		if (!isPlain(targets)) {
			out[op] = targets;
			continue;
		}
		switch (op) {
			case "$set":
			case "$setOnInsert":
			case "$min":
			case "$max":
				try {
					out[op] = schema.parsePartial(targets);
				} catch (error) {
					if (!(error instanceof ValidationError)) throw error;
					issues.push(...error.issues);
				}
				break;
			case "$push":
			case "$addToSet":
				out[op] = parseAdded(schema, op, targets, issues);
				break;
			case "$inc":
			case "$mul":
				for (const path of Object.keys(targets)) {
					if (schema.field(path) === undefined) issues.push({ path, message: "unknown field" });
				}
				out[op] = targets;
				break;
			case "$unset":
				for (const path of Object.keys(targets)) {
					if (schema.field(path)?._required()) issues.push({ path, message: "is required, it can't be unset" });
				}
				out[op] = targets;
				break;
			case "$rename":
				for (const to of Object.values(targets)) {
					if (typeof to === "string" && schema.field(to) === undefined) issues.push({ path: to, message: "$rename to a path that is not in the schema" });
				}
				out[op] = targets;
				break;
			default:
				out[op] = targets;
		}
	}
	if (issues.length > 0) throw new ValidationError(issues);
	return out;
}

function parseAdded(schema: FieldLookup, op: string, targets: Record<string, unknown>, issues: Issue[]): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [path, value] of Object.entries(targets)) {
		const field = schema.field(path);
		const element = elementOf(field);
		if (field === undefined) {
			issues.push({ path, message: "unknown field" });
		} else if (element === undefined) {
			issues.push({ path, message: `${op} needs an array field` });
		} else if (isPlain(value) && Array.isArray(value.$each)) {
			out[path] = { ...value, $each: value.$each.map((item) => element._parse(item, path, issues, true)) };
		} else {
			out[path] = element._parse(value, path, issues, true);
		}
	}
	return out;
}
