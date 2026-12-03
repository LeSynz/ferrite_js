import type { Client } from "../client/client.js";
import { getDefaultClient } from "../client/client.js";
import type { Collection } from "../client/collection.js";
import { Database } from "../client/database.js";
import { NotConnectedError } from "../client/errors.js";
import type { InsertManyResult, UpdateResult } from "../client/types.js";
import type { ObjectId } from "../client/values.js";
import { Schema, ValidationError, type Doc, type DocInput, type Issue, type Paths, type PathValue, type Shape } from "../schema/index.js";
import { encodePipeline, plain, type Pipeline } from "./aggregate.js";
import { elementOf, encodeFilter, type Element, type Filter } from "./filter.js";
import { ModelQuery, type QueryState } from "./query.js";
import type { Sort } from "./sort.js";
import { encodeUpdate, validateUpdate, type ArrayFilter, type ArrayFilters, type UpdateOps } from "./update.js";

export interface ModelOptions {
	// a database, or a client for the database of its connection string. Without it the default client is used
	db?: Database | Client;
	// the name of the collection, when it is not the name of the model
	collection?: string;
}

export interface WriteOptions<F extends ArrayFilters = ArrayFilters> {
	upsert?: boolean;
	arrayFilters?: F;
}

export interface IndexInfo {
	fields: string[];
	unique: boolean;
}

export interface SyncOptions {
	// only return the plan
	dryRun?: boolean;
	// also drop the indexes the schema doesn't declare, and those that differ in `unique`
	drop?: boolean;
}

export interface IndexPlan {
	created: IndexInfo[];
	dropped: IndexInfo[];
	unchanged: IndexInfo[];
	// on the server, not in the schema, and left alone
	extra: IndexInfo[];
	// declared with another `unique` than the server has, and left alone, since an index can't change it
	conflicts: IndexInfo[];
}

// $[name] of the array filters: `e` for { "e.qty": { $gt: 1 } }. Keys that are not literal give any name.
type NameOf<K> = K extends "$and" | "$or" | "$nor" ? never : K extends `${infer N}.${string}` ? N : K;
type FilterNames<A> = A extends unknown
	? { [K in keyof A & string]: K extends "$and" | "$or" | "$nor" ? (A[K] extends readonly (infer B)[] ? FilterNames<B> : never) : NameOf<K> }[keyof A & string]
	: never;
export type ArrayFilterNames<F> = F extends readonly (infer A)[] ? FilterNames<A> : never;

function sameFields(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((field, i) => field === b[i]);
}

export class Model<S extends Shape> {
	declare readonly "~out": Doc<S>;
	declare readonly "~in": DocInput<S>;

	constructor(
		readonly name: string,
		readonly schema: Schema<S>,
		private readonly options: ModelOptions = {},
	) {}

	// the client's collection, with the documents typed, for what the model has no method for
	get collection(): Collection<Doc<S>> {
		return this.database().collection<Doc<S>>(this.options.collection ?? this.name);
	}

	// the same, with the documents loose: what goes in is checked here, and what comes out is decoded here
	private get raw(): Collection {
		return this.database().collection(this.options.collection ?? this.name);
	}

	// the same model on another database
	bind(db: Database | Client): Model<S> {
		return new Model(this.name, this.schema, { ...this.options, db });
	}

	async create(input: DocInput<S>): Promise<Doc<S>>;
	async create(inputs: readonly DocInput<S>[]): Promise<Doc<S>[]>;
	async create(input: DocInput<S> | readonly DocInput<S>[]): Promise<Doc<S> | Doc<S>[]> {
		if (Array.isArray(input)) {
			const drafts = this.parseAll(input);
			if (drafts.length === 0) return [];
			const { insertedIds } = await this.raw.insertMany(drafts.map((draft) => this.schema.encode(draft)));
			return drafts.map((draft, i) => ({ ...draft, _id: insertedIds[i] }) as Doc<S>);
		}
		const draft = this.schema.parse(input);
		const { insertedId } = await this.raw.insertOne(this.schema.encode(draft));
		return { ...draft, _id: insertedId } as Doc<S>;
	}

	// all or nothing, in one request
	async insertMany(inputs: readonly DocInput<S>[]): Promise<InsertManyResult> {
		const drafts = this.parseAll(inputs);
		if (drafts.length === 0) return { insertedIds: [] };
		return this.raw.insertMany(drafts.map((draft) => this.schema.encode(draft)));
	}

	find(filter: Filter<Doc<S>> = {}): ModelQuery<Doc<S>> {
		return new ModelQuery({ find: (state) => this.run(state), count: (f) => this.raw.count(f) }, { filter: this.filter(filter) });
	}

	async findOne(filter: Filter<Doc<S>> = {}): Promise<Doc<S> | null> {
		return this.find(filter).first();
	}

	async findById(id: ObjectId | string): Promise<Doc<S> | null> {
		const doc = await this.raw.get(id);
		return doc === null ? null : this.schema.decode(doc);
	}

	async count(filter: Filter<Doc<S>> = {}): Promise<number> {
		return this.raw.count(this.filter(filter));
	}

	async exists(filter: Filter<Doc<S>> = {}): Promise<boolean> {
		const found = await this.raw.find(this.filter(filter), { limit: 1, projection: { _id: 1 } });
		return found.length > 0;
	}

	/**
	 * With `upsert` the document that is inserted is not validated as a whole: the server builds it from
	 * the equalities of the filter and the update, so required fields are not checked, defaults are not
	 * filled in, and the filter's values are used as written. Put every required field in `$setOnInsert`
	 * (or the filter) yourself, or use create() to make a document that follows the schema.
	 */
	async updateOne<const F extends ArrayFilters = readonly []>(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, ArrayFilterNames<F>>,
		options: WriteOptions<F> = {},
	): Promise<UpdateResult> {
		return this.raw.updateOne(this.filter(filter), this.update(update), writeOptions(options));
	}

	/** The same applies to `upsert` as for updateOne: the inserted document is not validated as a whole. */
	async updateMany<const F extends ArrayFilters = readonly []>(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, ArrayFilterNames<F>>,
		options: WriteOptions<F> = {},
	): Promise<UpdateResult> {
		return this.raw.updateMany(this.filter(filter), this.update(update), writeOptions(options));
	}

	// the whole document is validated, and keeps its _id
	async replaceOne(filter: Filter<Doc<S>>, doc: DocInput<S>, options: { upsert?: boolean; sort?: Sort<Doc<S>> } = {}): Promise<UpdateResult> {
		const wire = this.schema.encode(this.schema.parse(doc));
		return this.raw.replaceOne(this.filter(filter), wire, options as { upsert?: boolean });
	}

	async deleteOne(filter: Filter<Doc<S>>): Promise<{ deleted: number }> {
		return this.raw.deleteOne(this.filter(filter));
	}

	// the filter is required, since {} deletes everything
	async deleteMany(filter: Filter<Doc<S>>): Promise<{ deleted: number }> {
		return this.raw.deleteMany(this.filter(filter));
	}

	/**
	 * `before` is the document that is returned unless returnDocument says otherwise. The same applies to
	 * `upsert` as for updateOne: the inserted document is not validated as a whole.
	 */
	async findOneAndUpdate(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, never>,
		options: { sort?: Sort<Doc<S>>; upsert?: boolean; returnDocument?: "before" | "after" } = {},
	): Promise<Doc<S> | null> {
		const doc = await this.raw.findOneAndUpdate(this.filter(filter), this.update(update), options as { upsert?: boolean });
		return doc === null ? null : this.schema.decode(doc);
	}

	async findOneAndDelete(filter: Filter<Doc<S>>, options: { sort?: Sort<Doc<S>> } = {}): Promise<Doc<S> | null> {
		const doc = await this.raw.findOneAndDelete(this.filter(filter), options as object);
		return doc === null ? null : this.schema.decode(doc);
	}

	async distinct<P extends Paths<Doc<S>>>(field: P, filter: Filter<Doc<S>> = {}): Promise<Element<PathValue<Doc<S>, P>>[]> {
		const values = await this.raw.distinct(field, this.filter(filter));
		const type = this.schema.field(field);
		const one = elementOf(type) ?? type;
		return values.map((value) => (one === undefined ? value : one._decode(value))) as Element<PathValue<Doc<S>, P>>[];
	}

	// The rows are plain values, since after $group or $project they are not documents of the schema
	async aggregate<R extends object = Record<string, unknown>>(pipeline: Pipeline<Doc<S>>): Promise<R[]> {
		const rows = await this.raw.aggregate<R>(encodePipeline(this.schema, pipeline));
		return rows.map((row) => plain(row) as R);
	}

	// false if there was no such collection
	async drop(): Promise<boolean> {
		return this.raw.drop();
	}

	// the indexes the schema declares, which nothing builds until syncIndexes()
	indexes(): IndexInfo[] {
		return this.schema.indexes().map((spec) => ({ fields: Object.keys(spec.fields), unique: spec.unique }));
	}

	// Makes the indexes of the schema exist. Nothing is dropped unless `drop` is set.
	async syncIndexes(options: SyncOptions = {}): Promise<IndexPlan> {
		const collection = this.raw;
		const existing = await collection.listIndexes();
		const plan: IndexPlan = { created: [], dropped: [], unchanged: [], extra: [], conflicts: [] };
		const declared = this.indexes();

		for (const wanted of declared) {
			const found = existing.find((index) => sameFields(index.fields, wanted.fields));
			if (found === undefined) {
				plan.created.push(wanted);
			} else if (found.unique === wanted.unique) {
				plan.unchanged.push(wanted);
			} else if (options.drop) {
				plan.dropped.push(found);
				plan.created.push(wanted);
			} else {
				plan.conflicts.push(wanted);
			}
		}
		const rest = existing.filter((index) => !declared.some((wanted) => sameFields(index.fields, wanted.fields)));
		plan[options.drop ? "dropped" : "extra"].push(...rest);

		if (!options.dryRun) {
			for (const index of plan.dropped) {
				await collection.dropIndex(index.fields);
			}
			for (const index of plan.created) {
				await collection.createIndex(index.fields, { unique: index.unique });
			}
		}
		return plan;
	}

	private database(): Database {
		const db = this.options.db;
		if (db instanceof Database) return db;
		if (db !== undefined) return db.db();
		const client = getDefaultClient();
		if (client === undefined) throw new NotConnectedError();
		return client.db();
	}

	private filter(filter: object): Record<string, unknown> {
		return encodeFilter(this.schema, filter as Record<string, unknown>);
	}

	private update(update: object): Record<string, unknown> {
		return encodeUpdate(this.schema, validateUpdate(this.schema, update as Record<string, unknown>));
	}

	// every issue of every document, with the position of the document in front of the path
	private parseAll(inputs: readonly unknown[]) {
		const issues: Issue[] = [];
		const drafts = inputs.flatMap((input, i) => {
			try {
				return [this.schema.parse(input)];
			} catch (error) {
				if (!(error instanceof ValidationError)) throw error;
				issues.push(...error.issues.map((issue) => ({ ...issue, path: issue.path === "" ? `${i}` : `${i}.${issue.path}` })));
				return [];
			}
		});
		if (issues.length > 0) throw new ValidationError(issues);
		return drafts;
	}

	private async run(state: QueryState): Promise<Doc<S>[]> {
		const { filter, ...options } = state;
		const docs = await this.raw.find(filter, options);
		return docs.map((doc) => this.schema.decode(doc));
	}
}

function writeOptions(options: WriteOptions): { upsert?: boolean; arrayFilters?: ArrayFilter[] } {
	const { arrayFilters, upsert } = options;
	return {
		...(upsert !== undefined && { upsert }),
		...(arrayFilters !== undefined && { arrayFilters: [...arrayFilters] }),
	};
}

export function model<S extends Shape>(name: string, schema: Schema<S>, options?: ModelOptions): Model<S>;
export function model<S extends Shape>(name: string, shape: S & { _id?: never }, options?: ModelOptions): Model<S>;
export function model(name: string, source: Schema<Shape> | Shape, options?: ModelOptions): Model<Shape> {
	return new Model(name, source instanceof Schema ? source : new Schema(source), options);
}
