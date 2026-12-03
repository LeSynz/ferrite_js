import type { Filter, FindOptions, Projection, Sort } from "./types.js";

// The sort on the wire is a document for one field and a list of pairs for more, since the
// fields of a document have no order there.
export function wireSort(sort: Sort): unknown {
	if (Array.isArray(sort)) {
		return sort;
	}
	const entries = Object.entries(sort);
	return entries.length > 1 ? entries : sort;
}

export interface FindRequest {
	filter: Filter;
	sort: Sort | undefined;
	skip: number | undefined;
	limit: number | undefined;
	projection: Projection | undefined;
}

// A find that has not been sent. Awaiting it, or toArray(), sends it, and each one sends it again.
export class Query<T> implements Promise<T[]> {
	private request: FindRequest;

	constructor(
		private readonly run: (request: FindRequest) => Promise<T[]>,
		private readonly counter: (filter: Filter) => Promise<number>,
		filter: Filter,
		options: FindOptions,
	) {
		this.request = {
			filter,
			sort: options.sort,
			skip: options.skip,
			limit: options.limit,
			projection: options.projection,
		};
	}

	sort(sort: Sort): this {
		this.request.sort = sort;
		return this;
	}

	skip(count: number): this {
		this.request.skip = count;
		return this;
	}

	limit(count: number): this {
		this.request.limit = count;
		return this;
	}

	project(projection: Projection): this {
		this.request.projection = projection;
		return this;
	}

	toArray(): Promise<T[]> {
		return this.run({ ...this.request });
	}

	// how many documents the filter matches, whatever the sort, skip and limit are
	count(): Promise<number> {
		return this.counter(this.request.filter);
	}

	then<A = T[], B = never>(
		onfulfilled?: ((value: T[]) => A | PromiseLike<A>) | null,
		onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.toArray().then(onfulfilled, onrejected);
	}

	catch<B = never>(onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<T[] | B> {
		return this.then(undefined, onrejected);
	}

	finally(onfinally?: (() => void) | null): Promise<T[]> {
		return this.then().finally(onfinally);
	}

	exec(): Promise<T[]> {
		return this.toArray();
	}

	get [Symbol.toStringTag](): string {
		return "Query";
	}
}
