import type { Float, ObjectId } from "../client/values.js";
import type { Field } from "./field.js";

export type AnyField = Field<unknown, unknown, boolean, boolean, unknown>;
export type Shape = { readonly [key: string]: AnyField };

export type Flatten<T> = { [K in keyof T]: T[K] } & {};

// A key is optional when read if it can be absent and has no default to fill it
type OptionalOut<S extends Shape> = {
	[K in keyof S]: S[K]["~opt"] extends true ? (S[K]["~def"] extends true ? never : K) : never;
}[keyof S];

type OptionalIn<S extends Shape> = {
	[K in keyof S]: S[K]["~opt"] extends true ? K : S[K]["~def"] extends true ? K : never;
}[keyof S];

export type ObjectOut<S extends Shape> = Flatten<
	{ -readonly [K in Exclude<keyof S, OptionalOut<S>>]: S[K]["~out"] } & {
		-readonly [K in OptionalOut<S>]?: S[K]["~out"];
	}
>;

export type ObjectIn<S extends Shape> = Flatten<
	{ -readonly [K in Exclude<keyof S, OptionalIn<S>>]: S[K]["~in"] } & {
		-readonly [K in OptionalIn<S>]?: S[K]["~in"];
	}
>;

// What comes back from the server
export type Doc<S extends Shape> = Flatten<{ _id: ObjectId } & ObjectOut<S>>;
// What create accepts
export type DocInput<S extends Shape> = Flatten<{ _id?: ObjectId } & ObjectIn<S>>;
// What parse gives: validated, defaults applied, and no _id yet unless one was passed
export type Draft<S extends Shape> = Flatten<{ _id?: ObjectId } & ObjectOut<S>>;

export type Infer<S extends { readonly "~out": unknown }> = S["~out"];
export type Input<S extends { readonly "~in": unknown }> = S["~in"];
export type FieldType<B extends AnyField> = B["~out"];

// Values with no fields of their own, so no paths go below them
export type Leaf = Date | ObjectId | Float | bigint | string | number | boolean | null | undefined;
type Position = `${number}`;

type SubPaths<T, D extends unknown[]> = D["length"] extends 6
	? never
	: T extends Leaf
		? never
		: T extends readonly (infer E)[]
			? Position | `${Position}.${SubPaths<E, D>}` | SubPaths<E, D>
			: ObjectPaths<T, D>;

type ObjectPaths<T, D extends unknown[]> = {
	[K in keyof T & string]: K | `${K}.${SubPaths<T[K], [...D, 0]>}`;
}[keyof T & string];

// Dotted paths into a document type. Through an array of objects the field name
// follows directly (items.name) or after a position (items.0.name), as in Mongo.
export type Paths<T> = ObjectPaths<T, []>;

type Through<V> = V extends readonly (infer E)[] ? E | V : V | V[];

// The type at a path. A field name taken through an array can match the value
// in an element or the array of them, so those paths give both.
export type PathValue<T, P extends string> = T extends Leaf
	? never
	: T extends readonly (infer E)[]
		? P extends `${infer H}.${infer R}`
			? H extends Position
				? PathValue<E, R>
				: Through<PathValue<E, P>>
			: P extends Position
				? E
				: Through<PathValue<E, P>>
		: P extends `${infer H}.${infer R}`
			? H extends keyof T
				? PathValue<T[H], R>
				: never
			: P extends keyof T
				? Exclude<T[P], undefined>
				: never;
