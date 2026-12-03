import type { Leaf } from "./filter.js";

type Below<V, N extends unknown[]> = V extends Leaf ? never : V extends readonly unknown[] ? never : ObjectPaths<V, N>;

// Paths through documents only. The server reads one value for a sort, and a field name
// doesn't go through an array there, so these are the paths a sort or a rename can use.
export type ObjectPaths<T, N extends unknown[] = []> = N["length"] extends 6
	? never
	: {
			[K in keyof T & string]: K | `${K}.${Below<T[K], [...N, 0]>}`;
		}[keyof T & string];

export type Direction = 1 | -1;

// {age: -1}, or a list of pairs when the order of the keys has to be certain
export type Sort<D> =
	| { [P in ObjectPaths<D>]?: Direction }
	| readonly (readonly [path: ObjectPaths<D>, direction: Direction])[];
