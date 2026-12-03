import type { Float, ObjectId } from "../client/values.js";
import type { Field } from "./field.js";

export type AnyField = Field<unknown, unknown, boolean, boolean, unknown, boolean>;
export type Shape = { readonly [key: string]: AnyField };

export type Flatten<T> = { [K in keyof T]: T[K] } & {};

// absent on read: optional, with no default to fill it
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

export type Doc<S extends Shape> = Flatten<{ _id: ObjectId } & ObjectOut<S>>;
export type HiddenKeys<S extends Shape> = { [K in keyof S]: S[K]["~hidden"] extends true ? K : never }[keyof S];
// what a model reads: the doc without its hidden fields
export type Visible<S extends Shape> = Flatten<Omit<Doc<S>, HiddenKeys<S>>>;
export type DocInput<S extends Shape> = Flatten<{ _id?: ObjectId } & ObjectIn<S>>;
// parse output: validated, defaults applied, _id only if one was passed
export type Draft<S extends Shape> = Flatten<{ _id?: ObjectId } & ObjectOut<S>>;

export type Infer<S extends { readonly "~out": unknown }> = S["~out"];
export type Input<S extends { readonly "~in": unknown }> = S["~in"];
export type FieldType<B extends AnyField> = B["~out"];

// no paths go below these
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

// through an array the name follows directly or after a position, like Mongo
export type Paths<T> = ObjectPaths<T, []>;

type Through<V> = V extends readonly (infer E)[] ? E | V : V | V[];

// through an array a name can match the element or the array, so both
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
