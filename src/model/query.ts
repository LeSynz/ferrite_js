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

// The reference fields of a shape, each with the document it points at
export type Refs<S extends Shape> = { [K in keyof S as unknown extends S[K]["~ref"] ? never : K]: S[K]["~ref"] };

// An id becomes the document, or null if there is none. In an array each id does, so the places stay.
type Swap<V, D> = V extends readonly unknown[] ? (D | null)[] : V extends ObjectId ? D | null : V;

// R with the references at the paths K swapped for their documents. F is what Refs gives.
export type Populated<R, K extends string, F> = [K] extends [never]
	? R
	: { [P in keyof R]: P extends K ? (P extends keyof F ? Swap<R[P], F[P]> : R[P]) : R[P] };

// What a query needs from its model: the two requests, with the results decoded
export interface QuerySource {
	find(state: QueryState): Promise<unknown[]>;
	count(filter: Record<string, unknown>): Promise<number>;
}

// A find that has not been sent. Awaiting it, or toArray(), sends it, and each one sends it again.
// Each call gives a new query, so one can be kept and refined in more than one way. D is the
// document and R what comes back, which select() changes. F is the references of the document,
// and K the paths that populate() was called for.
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

	// Pass the projection as a literal, so the type of the result follows it
	select<const P extends Projection<D>>(projection: P): ModelQuery<D, Populated<Projected<D, P>, K, F>, F, K> {
		return this.with({ projection: projection as unknown as ClientProjection }) as unknown as ModelQuery<D, Populated<Projected<D, P>, K, F>, F, K>;
	}

	// Replaces the ids at these reference paths by the documents, see the README. A path that the select()
	// left out is not looked up.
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

	// how many documents the filter matches, whatever the sort, skip and limit are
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
