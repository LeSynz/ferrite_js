import type { Projection as ClientProjection, Sort as ClientSort } from "../client/types.js";
import type { ObjectId } from "../client/values.js";
import type { Link, Shape } from "../schema/index.js";
import type { Projected, Projection, Seen } from "./projection.js";
import type { Sort } from "./sort.js";

export interface QueryState {
	filter: Record<string, unknown>;
	sort?: ClientSort;
	skip?: number;
	limit?: number;
	projection?: ClientProjection;
	populate?: PopulatePath[];
}

// the fields to read of the referenced model: names to keep, or a projection
export interface PopulatePath {
	path: string;
	select?: readonly string[] | Record<string, unknown>;
}

export type Refs<S extends Shape> = { [K in keyof S as unknown extends S[K]["~ref"] ? never : K]: S[K]["~ref"] };

// the doc of a reference, and the references of that doc. A plain doc, as the F of Populated can be, has none
type DocOf<L> = L extends Link<infer D, any> ? D : L;
type RefsOf<L> = L extends Link<any, infer Rf> ? Rf : {};

// a missing doc is null, and array elements keep their place. What is a doc already is replaced too
type Swap<V, D> = V extends null | undefined ? V : V extends readonly unknown[] ? (D | null)[] : D | null;

export type Populated<R, K extends string, F> = [K] extends [never]
	? R
	: { [P in keyof R]: P extends K ? (P extends keyof F ? Swap<R[P], DocOf<F[P]>> : R[P]) : R[P] };

// the dotted paths of references, a few levels down: "author", "author.org"
export type RefPaths<F, N extends unknown[] = []> = N["length"] extends 4
	? never
	: { [K in keyof F & string]: K | `${K}.${RefPaths<RefsOf<F[K]>, [...N, 0]>}` }[keyof F & string];

type Root<P extends string> = P extends `${infer Head}.${string}` ? Head : P;
type Below<P extends string, Q extends string> = P extends `${Q}.${infer Rest}` ? Rest : never;

// F with the paths P populated, down to the docs inside the docs
type Mark<F, P extends string> = {
	[Q in keyof F]: Q extends string ? ([Extract<P, Q | `${Q}.${string}`>] extends [never] ? F[Q] : Dive<F[Q], Below<P, Q>>) : F[Q];
};
type Dive<L, Sub extends string> = [Sub] extends [never] ? L : Link<Populated<DocOf<L>, Root<Sub>, Mark<RefsOf<L>, Sub>>, Mark<RefsOf<L>, Sub>>;

// R with the paths P populated, F being the references of its doc
export type PopulatedBy<R, F, P extends string> = Populated<R, Root<P>, Mark<F, P>>;

type Narrow<D, Sel> = Sel extends readonly (infer Key)[] ? Pick<D, Extract<Key | "_id", keyof D>> : Projected<D, Sel>;

// F with the doc of the path P cut down to what was selected
type Selected<F, P extends keyof F, Sel> = { [Q in keyof F]: Q extends P ? Link<Narrow<DocOf<F[Q]>, Sel>, RefsOf<F[Q]>> : F[Q] };

export interface QuerySource {
	find(state: QueryState): Promise<unknown[]>;
	count(filter: Record<string, unknown>): Promise<number>;
}

// each await sends the find again, so a query can be kept and reused
// D is the doc, R what select() gives back, F the refs, K the populated paths, H the hidden fields
export class ModelQuery<D, R = D, F = {}, K extends string = never, H extends PropertyKey = never> implements Promise<R[]> {
	constructor(
		private readonly source: QuerySource,
		private readonly state: QueryState,
	) {}

	sort(sort: Sort<D>): ModelQuery<D, R, F, K, H> {
		return this.with({ sort: sort as unknown as ClientSort });
	}

	skip(count: number): ModelQuery<D, R, F, K, H> {
		return this.with({ skip: count });
	}

	limit(count: number): ModelQuery<D, R, F, K, H> {
		return this.with({ limit: count });
	}

	// const, so the literal keys of the projection reach the result type
	select<const P extends Projection<D>>(projection: P): ModelQuery<D, Populated<Seen<D, P, H>, K, F>, F, K, H> {
		return this.with({ projection: projection as unknown as ClientProjection }) as unknown as ModelQuery<D, Populated<Seen<D, P, H>, K, F>, F, K, H>;
	}

	// a path that select() left out is not looked up. `select` cuts down the fields of the referenced model
	// "author.org" populates author and then the org inside it
	populate<P extends RefPaths<F>>(...paths: P[]): ModelQuery<D, PopulatedBy<R, F, P>, Mark<F, P>, K | Root<P>, H>;
	populate<P extends keyof F & string, const Sel extends readonly (keyof DocOf<F[P]> & string)[] | Projection<DocOf<F[P]>>>(
		path: P,
		options: { select: Sel },
	): ModelQuery<D, Populated<R, P, Selected<F, P, Sel>>, Selected<F, P, Sel>, K | P, H>;
	populate(...args: (string | { select: PopulatePath["select"] })[]): unknown {
		const last = args.at(-1);
		const select = typeof last === "object" ? (args.pop() as { select: PopulatePath["select"] }).select : undefined;
		const added = (args as string[]).map((path) => ({ path, ...(select !== undefined && { select }) }));
		return this.with({ populate: [...(this.state.populate ?? []), ...added] });
	}

	toArray(): Promise<R[]> {
		return this.source.find(this.state) as Promise<R[]>;
	}

	async first(): Promise<R | null> {
		const [doc] = await this.limit(1).toArray();
		return doc ?? null;
	}

	// sort, skip and limit are ignored
	count(): Promise<number> {
		return this.source.count(this.state.filter);
	}

	then<A = R[], B = never>(
		onfulfilled?: ((value: R[]) => A | PromiseLike<A>) | null,
		onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.toArray().then(onfulfilled, onrejected);
	}

	catch<B = never>(onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<R[] | B> {
		return this.then(undefined, onrejected);
	}

	finally(onfinally?: (() => void) | null): Promise<R[]> {
		return this.then().finally(onfinally);
	}

	// for Mongoose habits: the same as toArray()
	exec(): Promise<R[]> {
		return this.toArray();
	}

	get [Symbol.toStringTag](): string {
		return "ModelQuery";
	}

	private with(patch: Partial<QueryState>): ModelQuery<D, R, F, K, H> {
		return new ModelQuery(this.source, { ...this.state, ...patch });
	}
}
