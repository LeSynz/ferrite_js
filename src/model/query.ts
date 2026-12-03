import type { Projection as ClientProjection, Sort as ClientSort } from "../client/types.js";
import type { Projected, Projection } from "./projection.js";
import type { Sort } from "./sort.js";

export interface QueryState {
	filter: Record<string, unknown>;
	sort?: ClientSort;
	skip?: number;
	limit?: number;
	projection?: ClientProjection;
}

// What a query needs from its model: the two requests, with the results decoded
export interface QuerySource {
	find(state: QueryState): Promise<unknown[]>;
	count(filter: Record<string, unknown>): Promise<number>;
}

// A find that has not been sent. Awaiting it, or toArray(), sends it, and each one sends it again.
// Each call gives a new query, so one can be kept and refined in more than one way. D is the
// document and R what comes back, which select() changes.
export class ModelQuery<D, R = D> implements PromiseLike<R[]> {
	constructor(
		private readonly source: QuerySource,
		private readonly state: QueryState,
	) {}

	sort(sort: Sort<D>): ModelQuery<D, R> {
		return this.with({ sort: sort as unknown as ClientSort });
	}

	skip(count: number): ModelQuery<D, R> {
		return this.with({ skip: count });
	}

	limit(count: number): ModelQuery<D, R> {
		return this.with({ limit: count });
	}

	// Pass the projection as a literal, so the type of the result follows it
	select<const P extends Projection<D>>(projection: P): ModelQuery<D, Projected<D, P>> {
		return this.with({ projection: projection as unknown as ClientProjection }) as unknown as ModelQuery<D, Projected<D, P>>;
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

	private with(patch: Partial<QueryState>): ModelQuery<D, R> {
		return new ModelQuery(this.source, { ...this.state, ...patch });
	}
}
