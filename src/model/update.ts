import { rejectUndefined } from "../client/codec.js";
import { ValidationError, type AnyField, type Issue, type Shape } from "../schema/index.js";
import {
	elementOf,
	encodeCondition,
	encodeWith,
	isOperators,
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

// The paths the server makes a document from on an upsert: the equalities of the filter, at the top,
// in $and and in a $or of one (query/upsert.rs)
function seeded(filter: Record<string, unknown>, out: string[] = []): string[] {
	for (const [key, condition] of Object.entries(filter)) {
		if (key === "$and" || key === "$or") {
			const subs = Array.isArray(condition) ? condition : [];
			if (key === "$and" || subs.length === 1) {
				for (const sub of subs) if (isPlain(sub)) seeded(sub, out);
			}
		} else if (!key.startsWith("$") && (!isOperators(condition) || Object.hasOwn(condition, "$eq"))) {
			out.push(key);
		}
	}
	return out;
}

const MAKES = ["$set", "$setOnInsert", "$inc", "$mul", "$min", "$max", "$push", "$addToSet", "$currentDate", "$bit"];

// Makes the document an upsert inserts follow the schema: the default of each top level field that
// nothing writes goes in $setOnInsert, and a required field that nothing makes is an error. An update
// with $rename is left alone, since where its fields end up is not known here.
export function completeUpsert(shape: Shape, filter: Record<string, unknown>, update: Record<string, unknown>): Record<string, unknown> {
	if (Object.hasOwn(update, "$rename")) return update;
	const pinned = seeded(filter);
	const written = Object.values(update).flatMap((targets) => (isPlain(targets) ? Object.keys(targets) : []));
	const made = [...pinned, ...Object.entries(update).flatMap(([op, targets]) => (MAKES.includes(op) && isPlain(targets) ? Object.keys(targets) : []))];
	const under = (paths: string[], key: string) => paths.some((path) => path === key || path.startsWith(`${key}.`));
	const issues: Issue[] = [];
	const defaults: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(shape)) {
		if (field._required() && !under(made, key)) issues.push({ path: key, message: "required" });
		if (under([...pinned, ...written], key)) continue;
		const value = field._parse(undefined, key, [], true);
		if (value !== undefined) defaults[key] = value;
	}
	if (issues.length > 0) throw new ValidationError(issues);
	if (Object.keys(defaults).length === 0) return update;
	return { ...update, $setOnInsert: { ...defaults, ...(update.$setOnInsert as object) } };
}

function mayBeMissing(schema: FieldLookup, path: string): boolean {
	const parts = path.split(".");
	return parts.some((_, i) => schema.field(parts.slice(0, i + 1).join("."))?._optional());
}

// $inc only moves a value by its amount, and the stored one is known to the server alone. So an
// $inc that walks toward a min or max of the field goes in the filter as "far enough from the
// bound": stock >= 1 for -1 with min(0). A document that fails it just doesn't match. An upsert
// can't do that, since a non-match inserts a document, so it throws.
export function keepBounds(schema: FieldLookup, filter: Record<string, unknown>, update: Record<string, unknown>, upsert = false): Record<string, unknown> {
	if (!isPlain(update.$inc)) return filter;
	const issues: Issue[] = [];
	let out = filter;
	for (const [path, amount] of Object.entries(update.$inc)) {
		const field = schema.field(path);
		if (field === undefined || (typeof amount !== "number" && typeof amount !== "bigint")) continue;
		const { min, max } = field._bounds();
		const limit = amount < 0 ? min : amount > 0 ? max : undefined;
		if (limit === undefined || typeof limit !== typeof amount) continue;
		if (upsert || path.includes("$")) {
			issues.push({ path, message: `$inc towards the ${amount < 0 ? "min" : "max"} of the field can't be kept ${upsert ? "on an upsert" : "through a positional path"}` });
			continue;
		}
		const condition = { [path]: { [amount < 0 ? "$gte" : "$lte"]: field._encode((limit as number) - (amount as number)) } };
		// a missing field starts from the amount, so it passes when the amount itself is in range
		const fits = (min === undefined || amount >= min) && (max === undefined || amount <= max);
		if (fits && mayBeMissing(schema, path)) {
			out = { $and: [out, { $or: [{ [path]: { $exists: false } }, condition] }] };
		} else {
			out = Object.hasOwn(out, path) ? { $and: [out, condition] } : { ...out, ...condition };
		}
	}
	if (issues.length > 0) throw new ValidationError(issues);
	return out;
}
