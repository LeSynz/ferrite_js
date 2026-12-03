import type { PathValue } from "../schema/index.js";
import type { Has, Leaf } from "./filter.js";

type Below<V, N extends unknown[]> = V extends Leaf
	? never
	: V extends readonly (infer E)[]
		? Below<E, N>
		: ProjectionPaths<V, N>;

// Paths for a projection go into documents, and into the documents of an array one by one
export type ProjectionPaths<T, N extends unknown[] = []> = N["length"] extends 6
	? never
	: {
			[K in keyof T & string]: K | `${K}.${Below<T[K], [...N, 0]>}`;
		}[keyof T & string];

export type Slice = { $slice: number | readonly [skip: number, count: number] };

type Kept = 1 | true;
type Dropped = 0 | false;
type SliceIf<V> = Has<V, readonly unknown[]> extends true ? Slice : never;

// Either fields to leave in or fields to leave out. Only _id can be left out of the first.
export type Projection<D> =
	| ({ [P in Exclude<ProjectionPaths<D>, "_id">]?: Kept | SliceIf<PathValue<D, P>> } & {
			_id?: Kept | Dropped;
	  })
	| { [P in ProjectionPaths<D>]?: Dropped | SliceIf<PathValue<D, P>> };

type KeysWith<P, V> = { [K in keyof P]-?: [P[K]] extends [V] ? K : never }[keyof P];
type DeepPartial<T> = T extends Leaf
	? T
	: T extends readonly (infer E)[]
		? DeepPartial<E>[]
		: { [K in keyof T]?: DeepPartial<T[K]> };

type Cut<D, P> = [KeysWith<P, Kept>] extends [never]
	? Omit<D, KeysWith<P, Dropped>>
	: Pick<D, Extract<keyof D, KeysWith<P, Kept | Slice> | ("_id" extends KeysWith<P, Dropped> ? never : "_id")>>;

// What comes back for a projection P (pass it as a literal, `const`): top-level keys give a Pick
// or an Omit. A nested path, or a value that is not a literal, gives a deep partial of D instead.
export type Projected<D, P> = string extends keyof P
	? DeepPartial<D>
	: [Exclude<keyof P, KeysWith<P, Kept | Dropped | Slice>>] extends [never]
		? [Extract<keyof P, `${string}.${string}`>] extends [never]
			? Cut<D, P>
			: DeepPartial<D>
		: DeepPartial<D>;

// a hidden key H is left out of what P gives back, unless P names it
export type Seen<D, P, H extends PropertyKey> = [H] extends [never] ? Projected<D, P> : Projected<D, P & { [K in Exclude<H, keyof P>]: 0 }>;
