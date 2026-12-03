import type { Projection as ClientProjection, Sort as ClientSort } from "../client/types.js";
import type { ObjectId } from "../client/values.js";
import type { Shape } from "../schema/index.js";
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

// a missing doc is null, and array elements keep their place
type Swap<V, D> = V extends readonly unknown[] ? (D | null)[] : V extends ObjectId ? D | null : V;

export type Populated<R, K extends string, F> = [K] extends [never]
	? R
	: { [P in keyof R]: P extends K ? (P extends keyof F ? Swap<R[P], F[P]> : R[P]) : R[P] };

type Narrow<D, Sel> = Sel extends readonly (infer Key)[] ? Pick<D, Extract<Key | "_id", keyof D>> : Projected<D, Sel>;

// F with the doc of the path P cut down to what was selected
type Selected<F, P extends keyof F, Sel> = { [Q in keyof F]: Q extends P ? Narrow<F[Q], Sel> : F[Q] };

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
	populate<P extends keyof F & string>(...paths: P[]): ModelQuery<D, Populated<R, P, F>, F, K | P, H>;
	populate<P extends keyof F & string, const Sel extends readonly (keyof F[P] & string)[] | Projection<F[P]>>(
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
