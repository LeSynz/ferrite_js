import { rejectUndefined } from "./codec.js";
import type { Reply } from "./connection.js";
import type { Database } from "./database.js";
import { ConfigError } from "./errors.js";
import { Query, wireSort, type FindRequest } from "./query.js";
import type {
	DeleteResult,
	Document,
	Filter,
	FindOptions,
	InsertManyResult,
	InsertOneResult,
	NewDocument,
	Pipeline,
	Projection,
	Sort,
	Update,
	UpdateResult,
} from "./types.js";
import { isObjectId, ObjectId } from "./values.js";

export class Collection<T extends { _id: ObjectId } = Document> {
	constructor(
		readonly database: Database,
		readonly name: string,
		private readonly timeout?: number,
	) {
		if (timeout !== undefined && !(Number.isInteger(timeout) && timeout >= 0)) {
			throw new ConfigError("timeout has to be a whole number of at least 0");
		}
	}

	// the same collection, with this many ms for each request instead of the `timeout` of the client. 0 is no limit
	withTimeout(timeout: number): Collection<T> {
		return new Collection<T>(this.database, this.name, timeout);
	}

	private run(cmd: string, fields: Record<string, unknown> = {}): Promise<Reply> {
		rejectUndefined(fields.filter, "filter");
		rejectUndefined(fields.update, "update");
		rejectUndefined(fields.arrayFilters, "arrayFilters");
		return this.database.run({ cmd, collection: this.name, ...fields }, this.timeout);
	}

	async insertOne(doc: NewDocument<T>): Promise<InsertOneResult> {
		const reply = await this.run("insert", { doc });
		return { insertedId: reply.id as ObjectId };
	}

	// one request, all or nothing
	async insertMany(docs: NewDocument<T>[]): Promise<InsertManyResult> {
		const reply = await this.run("insert", { docs });
		return { insertedIds: reply.ids as ObjectId[] };
	}

	find(filter: Filter<T> = {}, options: FindOptions<T> = {}): Query<T> {
		return new Query<T>(
			async (request: FindRequest) => {
				const reply = await this.run("find", {
					filter: request.filter,
					sort: request.sort && wireSort(request.sort),
					skip: request.skip,
					limit: request.limit,
					projection: request.projection,
				});
				return reply.docs as T[];
			},
			(filter) => this.count(filter),
			filter,
			options,
		);
	}

	async findOne(filter: Filter<T> = {}, options: Omit<FindOptions<T>, "limit"> = {}): Promise<T | null> {
		const [doc] = await this.find(filter, { ...options, limit: 1 });
		return doc ?? null;
	}

	async get(id: ObjectId | string, options: { projection?: Projection<T> } = {}): Promise<T | null> {
		const reply = await this.run("get", { id: typeof id === "string" ? new ObjectId(id) : id, ...options });
		return reply.doc as T | null;
	}

	async count(filter: Filter<T> = {}): Promise<number> {
		const reply = await this.run("count", { filter });
		return Number(reply.count);
	}

	updateOne(filter: Filter<T>, update: Update<T>, options: UpdateOptions = {}): Promise<UpdateResult> {
		return this.update(filter, update, 1, options);
	}

	updateMany(filter: Filter<T>, update: Update<T>, options: UpdateOptions = {}): Promise<UpdateResult> {
		return this.update(filter, update, undefined, options);
	}

	private async update(filter: Filter<T>, update: Update<T>, limit: number | undefined, options: UpdateOptions): Promise<UpdateResult> {
		const reply = await this.run("update", { filter, update, limit, ...options });
		return updated(reply);
	}

	// keeps the _id of the document it replaces
	async replaceOne(filter: Filter<T>, doc: NewDocument<T>, options: { upsert?: boolean; sort?: Sort } = {}): Promise<UpdateResult> {
		const { sort, ...rest } = options;
		const reply = await this.run("replace", { filter, doc, sort: sort && wireSort(sort), ...rest });
		return updated(reply);
	}

	async deleteOne(filterOrId: Filter<T> | ObjectId): Promise<DeleteResult> {
		const reply =
			isObjectId(filterOrId)
				? await this.run("delete", { id: filterOrId })
				: await this.run("delete", { filter: filterOrId, limit: 1 });
		return { deleted: Number(reply.deleted) };
	}

	// the filter is required, since {} deletes everything
	async deleteMany(filter: Filter<T>): Promise<DeleteResult> {
		const reply = await this.run("delete", { filter });
		return { deleted: Number(reply.deleted) };
	}

	// the find and the change are one step under the server's lock. `before` is the default
	async findOneAndUpdate(filter: Filter<T>, update: Update<T>, options: FindOneAndUpdateOptions<T> = {}): Promise<T | null> {
		const { returnDocument, sort, ...rest } = options;
		const reply = await this.run("findOneAndUpdate", {
			filter,
			update,
			return: returnDocument,
			sort: sort && wireSort(sort),
			...rest,
		});
		return reply.doc as T | null;
	}

	async findOneAndDelete(filter: Filter<T>, options: { sort?: Sort; projection?: Projection<T> } = {}): Promise<T | null> {
		const { sort, ...rest } = options;
		const reply = await this.run("findOneAndDelete", { filter, sort: sort && wireSort(sort), ...rest });
		return reply.doc as T | null;
	}

	async distinct(field: string, filter: Filter<T> = {}): Promise<unknown[]> {
		const reply = await this.run("distinct", { field, filter });
		return reply.values as unknown[];
	}

	async aggregate<R extends object = Record<string, unknown>>(pipeline: Pipeline): Promise<R[]> {
		const reply = await this.run("aggregate", { pipeline });
		return reply.docs as R[];
	}

	// false if the index was there already
	async createIndex(fields: string | string[], options: { unique?: boolean } = {}): Promise<boolean> {
		const reply = await this.run("createIndex", { fields: [fields].flat(), ...options });
		return reply.created === true;
	}

	async dropIndex(fields: string | string[]): Promise<boolean> {
		const reply = await this.run("dropIndex", { fields: [fields].flat() });
		return reply.dropped === true;
	}

	async listIndexes(): Promise<{ fields: string[]; unique: boolean }[]> {
		const reply = await this.run("listIndexes");
		return reply.indexes as { fields: string[]; unique: boolean }[];
	}

	// false if there was no such collection
	async drop(): Promise<boolean> {
		const reply = await this.run("drop");
		return reply.dropped === true;
	}
}

export interface UpdateOptions {
	upsert?: boolean;
	arrayFilters?: Record<string, unknown>[];
}

export interface FindOneAndUpdateOptions<T = Document> {
	sort?: Sort;
	upsert?: boolean;
	arrayFilters?: Record<string, unknown>[];
	projection?: Projection<T>;
	returnDocument?: "before" | "after";
}

function updated(reply: Reply): UpdateResult {
	const result: UpdateResult = { count: Number(reply.count) };
	if (reply.upserted !== undefined) {
		result.upsertedId = reply.upserted as ObjectId;
	}
	return result;
}
