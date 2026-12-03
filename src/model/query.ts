import type { Projection as ClientProjection, Sort as ClientSort } from "../client/types.js";
import type { ObjectId } from "../client/values.js";
import type { Shape } from "../schema/index.js";
import type { Projected, Projection } from "./projection.js";
import type { Sort } from "./sort.js";

export interface QueryState {
	filter: Record<string, unknown>;
	sort?: ClientSort;
	skip?: number;
	limit?: number;
	projection?: ClientProjection;
	populate?: string[];
}

export type Refs<S extends Shape> = { [K in keyof S as unknown extends S[K]["~ref"] ? never : K]: S[K]["~ref"] };

// a missing doc is null, and array elements keep their place
type Swap<V, D> = V extends readonly unknown[] ? (D | null)[] : V extends ObjectId ? D | null : V;

export type Populated<R, K extends string, F> = [K] extends [never]
	? R
	: { [P in keyof R]: P extends K ? (P extends keyof F ? Swap<R[P], F[P]> : R[P]) : R[P] };

export interface QuerySource {
	find(state: QueryState): Promise<unknown[]>;
	count(filter: Record<string, unknown>): Promise<number>;
}

// each await sends the find again, so a query can be kept and reused
// D is the doc, R what select() gives back, F the refs, K the populated paths
export class ModelQuery<D, R = D, F = {}, K extends string = never> implements PromiseLike<R[]> {
	constructor(
		private readonly source: QuerySource,
		private readonly state: QueryState,
	) {}

	sort(sort: Sort<D>): ModelQuery<D, R, F, K> {
		return this.with({ sort: sort as unknown as ClientSort });
	}

	skip(count: number): ModelQuery<D, R, F, K> {
		return this.with({ skip: count });
	}

	limit(count: number): ModelQuery<D, R, F, K> {
		return this.with({ limit: count });
	}

	// const, so the literal keys of the projection reach the result type
	select<const P extends Projection<D>>(projection: P): ModelQuery<D, Populated<Projected<D, P>, K, F>, F, K> {
		return this.with({ projection: projection as unknown as ClientProjection }) as unknown as ModelQuery<D, Populated<Projected<D, P>, K, F>, F, K>;
	}

	// a path that select() left out is not looked up
	populate<P extends keyof F & string>(...paths: P[]): ModelQuery<D, Populated<R, P, F>, F, K | P> {
		const populate = [...(this.state.populate ?? []), ...paths];
		return this.with({ populate }) as unknown as ModelQuery<D, Populated<R, P, F>, F, K | P>;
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

	private with(patch: Partial<QueryState>): ModelQuery<D, R, F, K> {
		return new ModelQuery(this.source, { ...this.state, ...patch });
	}
}
