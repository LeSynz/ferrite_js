import { rejectUndefined } from "../client/codec.js";
import { ObjectId } from "../client/values.js";
import { ArrayField, type AnyField, type Leaf, type Paths, type PathValue } from "../schema/index.js";

export type { Leaf };

// Whether V can be a U. An `any` field (unknown) can be anything.
export type Has<V, U> = unknown extends V ? true : [Extract<V, U>] extends [never] ? false : true;
type Pick1<C, T> = C extends true ? T : unknown;
type Pick2<C, T> = C extends true ? T : never;

// A filter on an array field also tries each element, so operators are about the element
export type Element<V> = V extends readonly (infer E)[] ? E : V;
type Match<V> = V extends readonly (infer E)[] ? V | E : V;
type Is<V, U> = Has<Element<V>, U>;
type Orderable<V> = V extends number
	? number
	: V extends bigint
		? bigint
		: V extends string
			? string
			: V extends Date
				? Date
				: never;

export type TypeName =
	| "null"
	| "bool"
	| "int"
	| "long"
	| "double"
	| "decimal"
	| "number"
	| "string"
	| "objectId"
	| "date"
	| "array"
	| "object";

type RegexItem = { $regex: string; $options?: string };

type ArrayOps<V> = {
	$all?: readonly Element<V>[];
	$size?: number;
	$elemMatch?: ElemCondition<Element<V>>;
};

// Operators on the elements, or a filter on the elements that are documents
export type ElemCondition<E> = unknown extends E
	? Record<string, unknown>
	: [E] extends [Leaf]
		? FieldOps<E>
		: E extends Leaf
			? never
			: E extends readonly unknown[]
				? FieldOps<E>
				: Filter<E>;

export type FieldOps<V> = {
	$eq?: Match<V> | null;
	$ne?: Match<V> | null;
	$in?: readonly (Match<V> | null | Pick2<Is<V, string>, RegexItem>)[];
	$nin?: readonly (Match<V> | null | Pick2<Is<V, string>, RegexItem>)[];
	$exists?: boolean;
	$not?: FieldOps<V>;
	$type?: TypeName | readonly TypeName[];
} & Pick1<
	Is<V, number | bigint | string | Date>,
	{ $gt?: Orderable<Element<V>>; $gte?: Orderable<Element<V>>; $lt?: Orderable<Element<V>>; $lte?: Orderable<Element<V>> }
> &
	Pick1<Is<V, number | bigint>, { $mod?: readonly [divisor: number, remainder: number] }> &
	Pick1<Is<V, string>, { $regex?: string; $options?: string }> &
	Pick1<Has<V, readonly unknown[]>, ArrayOps<V>>;

// A value to equal (an array field also takes one of its elements), or operators
export type Condition<V> = Match<V> | null | FieldOps<V>;

// _id also takes the hex string of an ObjectId, which the encoder turns into one
type IdValue = ObjectId | string;
type IdOps = Omit<FieldOps<ObjectId>, "$eq" | "$ne" | "$in" | "$nin" | "$not"> & {
	$eq?: IdValue | null;
	$ne?: IdValue | null;
	$in?: readonly IdValue[];
	$nin?: readonly IdValue[];
	$not?: IdOps;
};
type IdCondition = IdValue | null | IdOps;

type PathCondition<D, P extends string> = P extends "_id"
	? [PathValue<D, P>] extends [ObjectId]
		? IdCondition
		: Condition<PathValue<D, P>>
	: Condition<PathValue<D, P>>;

export type Filter<D> = {
	[P in Paths<D>]?: PathCondition<D, P>;
} & {
	$and?: readonly Filter<D>[];
	$or?: readonly Filter<D>[];
	$nor?: readonly Filter<D>[];
};

// What the encoders need of a schema, so a Schema of any shape fits
export interface FieldLookup {
	field(path: string): AnyField | undefined;
}

export function isPlain(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

export function isOperators(value: unknown): value is Record<string, unknown> {
	if (!isPlain(value)) return false;
	const keys = Object.keys(value);
	return keys.length > 0 && keys.every((key) => key.startsWith("$"));
}

export function elementOf(field: AnyField | undefined): AnyField | undefined {
	return field instanceof ArrayField ? (field.element as AnyField) : undefined;
}

function descend(root: AnyField | undefined, path: string): AnyField | undefined {
	let field = root;
	for (const part of path.split(".")) {
		field = field?._child(part);
	}
	return field;
}

// Compared with an array field, a value is the whole array or one element of it
function encodeValue(field: AnyField | undefined, value: unknown): unknown {
	if (field === undefined) return value;
	const element = elementOf(field);
	return element !== undefined && !Array.isArray(value) ? element._encode(value) : field._encode(value);
}

function encodeList(field: AnyField | undefined, list: unknown): unknown {
	if (!Array.isArray(list)) return list;
	// {$regex} in a list is a pattern, which the field would take for a document
	return list.map((item) => (isPlain(item) && "$regex" in item ? item : encodeValue(field, item)));
}

function encodeElemMatch(field: AnyField | undefined, condition: unknown): unknown {
	const element = elementOf(field);
	if (element === undefined || !isPlain(condition)) return condition;
	const logical = Object.keys(condition).some((key) => key === "$and" || key === "$or" || key === "$nor");
	if (isOperators(condition) && !logical) return encodeOperators(element, condition);
	return encodeWith((path) => descend(element, path), condition);
}

export function encodeOperators(field: AnyField | undefined, ops: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [op, arg] of Object.entries(ops)) {
		switch (op) {
			case "$eq":
			case "$ne":
			case "$gt":
			case "$gte":
			case "$lt":
			case "$lte":
				out[op] = encodeValue(field, arg);
				break;
			case "$in":
			case "$nin":
			case "$all":
				out[op] = encodeList(field, arg);
				break;
			case "$not":
				out[op] = isPlain(arg) ? encodeOperators(field, arg) : arg;
				break;
			case "$elemMatch":
				out[op] = encodeElemMatch(field, arg);
				break;
			default:
				out[op] = arg;
		}
	}
	return out;
}

// What a field is compared with: operators, or a value
export function encodeCondition(field: AnyField | undefined, condition: unknown): unknown {
	return isOperators(condition) ? encodeOperators(field, condition) : encodeValue(field, condition);
}

export function encodeWith(resolve: (path: string) => AnyField | undefined, filter: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(filter)) {
		if (key === "$and" || key === "$or" || key === "$nor") {
			out[key] = Array.isArray(value) ? value.map((sub) => (isPlain(sub) ? encodeWith(resolve, sub) : sub)) : value;
		} else if (key.startsWith("$")) {
			out[key] = value;
		} else {
			out[key] = encodeCondition(resolve(key), value);
		}
	}
	return out;
}

// A filter as the wire takes it: a float field's values become Float, also inside $in and the
// comparisons. Paths the schema doesn't know are left as they are. Throws a BadRequestError for an undefined.
export function encodeFilter(schema: FieldLookup, filter: Record<string, unknown>): Record<string, unknown> {
	rejectUndefined(filter, "filter");
	return encodeWith((path) => schema.field(path), castIds(filter));
}

function toId(value: unknown): unknown {
	return typeof value === "string" ? new ObjectId(value) : value;
}

// The _id of the filter given as a hex string, also under $and, $or and $nor and in the operators
function castIds(filter: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(filter)) {
		if ((key === "$and" || key === "$or" || key === "$nor") && Array.isArray(value)) {
			out[key] = value.map((sub) => (isPlain(sub) ? castIds(sub) : sub));
		} else if (key === "_id") {
			out[key] = castIdCondition(value);
		} else {
			out[key] = value;
		}
	}
	return out;
}

function castIdCondition(condition: unknown): unknown {
	if (!isOperators(condition)) return toId(condition);
	const out: Record<string, unknown> = {};
	for (const [op, arg] of Object.entries(condition)) {
		if (op === "$in" || op === "$nin") {
			out[op] = Array.isArray(arg) ? arg.map(toId) : arg;
		} else if (op === "$not") {
			out[op] = castIdCondition(arg);
		} else {
			out[op] = op === "$eq" || op === "$ne" ? toId(arg) : arg;
		}
	}
	return out;
}
