import type { Client } from "../client/client.js";
import { getDefaultClient } from "../client/client.js";
import type { Collection } from "../client/collection.js";
import { Database } from "../client/database.js";
import { NotConnectedError } from "../client/errors.js";
import type { DeleteResult, InsertManyResult, UpdateResult } from "../client/types.js";
import { isObjectId, type ObjectId } from "../client/values.js";
import { Schema, t, ValidationError, type Doc, type DocInput, type Field, type Issue, type Paths, type PathValue, type RefTarget, type Shape } from "../schema/index.js";
import type { Flatten } from "../schema/types.js";
import { encodePipeline, plain, type Pipeline } from "./aggregate.js";
import { elementOf, encodeFilter, isPlain, type Element, type Filter } from "./filter.js";
import { ModelQuery, type Populated, type QueryState, type Refs } from "./query.js";
import type { Sort } from "./sort.js";
import { encodeUpdate, validateUpdate, type ArrayFilter, type ArrayFilters, type UpdateOps } from "./update.js";

export interface ModelOptions {
	// a database, or a client for the database of its connection string. Without it the default client is used
	db?: Database | Client;
	// the name of the collection, when it is not the name of the model
	collection?: string;
	// createdAt and updatedAt, from the clock of this process. true for the default names.
	timestamps?: boolean | TimestampOptions;
	// functions that run around the writes made through the model, see Hooks
	hooks?: Hooks<any>;
	// fields worked out from the stored document on every read, see Computed
	computed?: Computed<any>;
}

/**
 * Plain functions of the stored document (with the timestamps), sync only. Their results are added to
 * what the model reads, never stored, and left out of a result with select(), where the document is
 * not whole. Only the schema's fields are valid in filters, sorts, projections and updates.
 */
export type Computed<D> = { [name: string]: (doc: D) => unknown };

// What the model reads: the stored document, and the extra fields X that are worked out from it
type Read<S extends Shape, X> = Flatten<Doc<S> & X>;

type Maybe<T> = T | Promise<T>;

/**
 * Run for calls made through the model, never for `model.collection`. A `before` hook that throws
 * cancels the operation and nothing is sent. An `after` hook that throws rejects the call, but the
 * write is already done.
 */
export interface Hooks<S extends Shape> {
	// before the schema parses the document, so it can hash a password. insertMany runs it for each document.
	beforeCreate?: (doc: DocInput<S>) => Maybe<DocInput<S>>;
	// create, insertMany: for each document, with the _id
	afterCreate?: (doc: Doc<S>) => Maybe<void>;
	// updateOne, updateMany, findOneAndUpdate. Runs before the timestamps are added to what it returns.
	beforeUpdate?: (filter: Filter<Doc<S>>, update: UpdateOps<Doc<S>>) => Maybe<UpdateOps<Doc<S>>>;
	// for findOneAndUpdate the count is 1 if a document was returned, and 0 if not
	afterUpdate?: (result: UpdateResult, filter: Filter<Doc<S>>, update: UpdateOps<Doc<S>>) => Maybe<void>;
	// replaceOne
	beforeReplace?: (filter: Filter<Doc<S>>, doc: DocInput<S>) => Maybe<DocInput<S>>;
	afterReplace?: (result: UpdateResult, filter: Filter<Doc<S>>, doc: DocInput<S>) => Maybe<void>;
	// deleteOne, deleteMany, findOneAndDelete
	beforeDelete?: (filter: Filter<Doc<S>>) => Maybe<void>;
	// for findOneAndDelete it is 1 if a document was returned, and 0 if not
	afterDelete?: (result: DeleteResult, filter: Filter<Doc<S>>) => Maybe<void>;
}

export interface TimestampOptions {
	// the name of the field, or false to leave it out
	createdAt?: string | false;
	updatedAt?: string | false;
}

type StampName<T, K extends keyof TimestampOptions> = T extends true
	? K
	: T extends object
		? T extends { [P in K]: infer N }
			? N extends string
				? N
				: never
			: K
		: never;

// the fields the timestamps option adds to the shape
type Stamps<T> = { [N in StampName<T, "createdAt"> | StampName<T, "updatedAt">]: Field<Date, Date, false, true> };

// The options as model() takes them: timestamps and computed come apart from the rest, since the types of the others depend on them
type Options<S extends Shape, T, C> = Omit<ModelOptions, "timestamps" | "hooks" | "computed"> & {
	timestamps?: T;
	hooks?: Hooks<S & Stamps<T>>;
	computed?: { [K in keyof C]: (doc: Doc<S & Stamps<T>>) => C[K] };
};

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

function stampNames(option: ModelOptions["timestamps"]): { createdAt?: string; updatedAt?: string } {
	if (!option) return {};
	const { createdAt = "createdAt", updatedAt = "updatedAt" } = option === true ? {} : option;
	return { ...(createdAt && { createdAt }), ...(updatedAt && { updatedAt }) };
}

function sameFields(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((field, i) => field === b[i]);
}

export class Model<S extends Shape, X extends object = {}> {
	declare readonly "~out": Read<S, X>;
	declare readonly "~in": DocInput<S>;

	private readonly stamps: { createdAt?: string; updatedAt?: string };

	// The timestamp fields are in the schema already, model() puts them there
	constructor(
		readonly name: string,
		readonly schema: Schema<S>,
		private readonly options: ModelOptions = {},
	) {
		this.stamps = stampNames(options.timestamps);
	}

	// the client's collection, with the documents typed, for what the model has no method for
	get collection(): Collection<Doc<S>> {
		return this.database().collection<Doc<S>>(this.options.collection ?? this.name);
	}

	// the same, with the documents loose: what goes in is checked here, and what comes out is decoded here
	private get raw(): Collection {
		return this.database().collection(this.options.collection ?? this.name);
	}

	// the same model on another database
	bind(db: Database | Client): Model<S, X> {
		return new Model(this.name, this.schema, { ...this.options, db });
	}

	async create(input: DocInput<S>): Promise<Read<S, X>>;
	async create(inputs: readonly DocInput<S>[]): Promise<Read<S, X>[]>;
	async create(input: DocInput<S> | readonly DocInput<S>[]): Promise<Read<S, X> | Read<S, X>[]> {
		if (Array.isArray(input)) {
			const drafts = this.parseAll(await this.beforeCreate(input), new Date());
			if (drafts.length === 0) return [];
			const { insertedIds } = await this.raw.insertMany(drafts.map((draft) => this.schema.encode(draft)));
			const docs = drafts.map((draft, i) => ({ ...draft, _id: insertedIds[i] }) as Doc<S>);
			await this.afterCreate(docs);
			return docs.map((doc) => this.read(doc));
		}
		const [hooked] = await this.beforeCreate([input]);
		const draft = this.schema.parse(this.stamp(hooked, new Date()));
		const { insertedId } = await this.raw.insertOne(this.schema.encode(draft));
		const doc = { ...draft, _id: insertedId } as Doc<S>;
		await this.afterCreate([doc]);
		return this.read(doc);
	}

	// all or nothing, in one request
	async insertMany(inputs: readonly DocInput<S>[]): Promise<InsertManyResult> {
		const drafts = this.parseAll(await this.beforeCreate(inputs), new Date());
		if (drafts.length === 0) return { insertedIds: [] };
		const result = await this.raw.insertMany(drafts.map((draft) => this.schema.encode(draft)));
		await this.afterCreate(drafts.map((draft, i) => ({ ...draft, _id: result.insertedIds[i] }) as Doc<S>));
		return result;
	}

	find(filter: Filter<Doc<S>> = {}): ModelQuery<Doc<S>, Read<S, X>, Refs<S>> {
		return new ModelQuery({ find: (state) => this.run(state), count: (f) => this.raw.count(f) }, { filter: this.filter(filter) });
	}

	// `populate` is the same as the populate() of a query
	async findOne<K extends keyof Refs<S> & string = never>(
		filter: Filter<Doc<S>> = {},
		options: { populate?: readonly K[] } = {},
	): Promise<Populated<Read<S, X>, K, Refs<S>> | null> {
		return this.find(filter)
			.populate(...(options.populate ?? []))
			.first();
	}

	async findById<K extends keyof Refs<S> & string = never>(
		id: ObjectId | string,
		options: { populate?: readonly K[] } = {},
	): Promise<Populated<Read<S, X>, K, Refs<S>> | null> {
		const targets = this.targets(options.populate ?? []);
		const doc = await this.raw.get(id);
		if (doc === null) return null;
		const read = this.read(this.schema.decode(doc));
		await this.populate([read], targets);
		return read as Populated<Read<S, X>, K, Refs<S>>;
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
		const wire = this.filter(filter);
		const changed = await this.beforeUpdate(filter, update);
		const result = await this.raw.updateOne(wire, this.update(changed, options.upsert), writeOptions(options));
		await this.afterUpdate(result, filter, changed);
		return result;
	}

	/** The same applies to `upsert` as for updateOne: the inserted document is not validated as a whole. */
	async updateMany<const F extends ArrayFilters = readonly []>(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, ArrayFilterNames<F>>,
		options: WriteOptions<F> = {},
	): Promise<UpdateResult> {
		const wire = this.filter(filter);
		const changed = await this.beforeUpdate(filter, update);
		const result = await this.raw.updateMany(wire, this.update(changed, options.upsert), writeOptions(options));
		await this.afterUpdate(result, filter, changed);
		return result;
	}

	// The whole document is validated, and keeps its _id. With timestamps it gets a new updatedAt, and a
	// createdAt that is not in `doc` becomes now, so pass back the one that was read.
	async replaceOne(filter: Filter<Doc<S>>, doc: DocInput<S>, options: { upsert?: boolean; sort?: Sort<Doc<S>> } = {}): Promise<UpdateResult> {
		const hooks = this.hooks;
		const wireFilter = this.filter(filter);
		const stripped = this.withoutComputed(doc) as DocInput<S>;
		const changed = hooks?.beforeReplace ? await hooks.beforeReplace(filter, stripped) : stripped;
		const wire = this.schema.encode(this.schema.parse(this.stamp(changed, new Date(), true)));
		const result = await this.raw.replaceOne(wireFilter, wire, options as { upsert?: boolean });
		await hooks?.afterReplace?.(result, filter, changed);
		return result;
	}

	async deleteOne(filter: Filter<Doc<S>>): Promise<{ deleted: number }> {
		const hooks = this.hooks;
		const wire = this.filter(filter);
		await hooks?.beforeDelete?.(filter);
		const result = await this.raw.deleteOne(wire);
		await hooks?.afterDelete?.(result, filter);
		return result;
	}

	// the filter is required, since {} deletes everything
	async deleteMany(filter: Filter<Doc<S>>): Promise<{ deleted: number }> {
		const hooks = this.hooks;
		const wire = this.filter(filter);
		await hooks?.beforeDelete?.(filter);
		const result = await this.raw.deleteMany(wire);
		await hooks?.afterDelete?.(result, filter);
		return result;
	}

	/**
	 * `before` is the document that is returned unless returnDocument says otherwise. The same applies to
	 * `upsert` as for updateOne: the inserted document is not validated as a whole. The afterUpdate hook
	 * gets a count of 1 if a document was returned, and 0 if not.
	 */
	async findOneAndUpdate(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, never>,
		options: { sort?: Sort<Doc<S>>; upsert?: boolean; returnDocument?: "before" | "after" } = {},
	): Promise<Read<S, X> | null> {
		const wire = this.filter(filter);
		const changed = await this.beforeUpdate(filter, update);
		const doc = await this.raw.findOneAndUpdate(wire, this.update(changed, options.upsert), options as { upsert?: boolean });
		await this.afterUpdate({ count: doc === null ? 0 : 1 }, filter, changed);
		return doc === null ? null : this.read(this.schema.decode(doc));
	}

	// the afterDelete hook gets a count of 1 if a document was returned, and 0 if not
	async findOneAndDelete(filter: Filter<Doc<S>>, options: { sort?: Sort<Doc<S>> } = {}): Promise<Read<S, X> | null> {
		const hooks = this.hooks;
		const wire = this.filter(filter);
		await hooks?.beforeDelete?.(filter);
		const doc = await this.raw.findOneAndDelete(wire, options as object);
		await hooks?.afterDelete?.({ deleted: doc === null ? 0 : 1 }, filter);
		return doc === null ? null : this.read(this.schema.decode(doc));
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

	private get hooks(): Hooks<S> | undefined {
		return this.options.hooks;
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

	private update(update: object, upsert = false): Record<string, unknown> {
		return encodeUpdate(this.schema, validateUpdate(this.schema, this.stampUpdate(update as Record<string, unknown>, upsert)));
	}

	// The timestamps of a new document, unless the caller gave them. A replacement always gets a new updatedAt.
	private stamp(input: unknown, now: Date, replacing = false): unknown {
		const { createdAt, updatedAt } = this.stamps;
		if (!isPlain(input) || (createdAt === undefined && updatedAt === undefined)) return input;
		const doc = { ...input };
		if (createdAt !== undefined) doc[createdAt] ??= now;
		if (updatedAt !== undefined) doc[updatedAt] = replacing ? now : (doc[updatedAt] ?? now);
		return doc;
	}

	// updatedAt through $set, and createdAt through $setOnInsert for an upsert. Nothing is added to an
	// empty update, and a path the caller writes is theirs, since the server refuses two updates of one path.
	private stampUpdate(update: Record<string, unknown>, upsert: boolean): Record<string, unknown> {
		const { createdAt, updatedAt } = this.stamps;
		const ops = Object.values(update);
		if (!ops.every(isPlain) || ops.every((targets) => Object.keys(targets).length === 0)) return update;
		const written = (key: string) => ops.some((targets) => Object.hasOwn(targets, key));
		const now = new Date();
		const out = { ...update };
		if (updatedAt !== undefined && !written(updatedAt)) out.$set = { ...(update.$set as object), [updatedAt]: now };
		if (upsert && createdAt !== undefined && !written(createdAt)) out.$setOnInsert = { ...(update.$setOnInsert as object), [createdAt]: now };
		return out;
	}

	// the stored document and what is worked out from it
	private read(doc: Doc<S>): Read<S, X> {
		const computed = this.options.computed;
		if (computed === undefined) return doc as Read<S, X>;
		return { ...doc, ...Object.fromEntries(Object.entries(computed).map(([key, compute]) => [key, compute(doc)])) } as Read<S, X>;
	}

	// A document that was read can be passed back to create() or replaceOne()
	private withoutComputed(input: unknown): unknown {
		const computed = this.options.computed;
		if (computed === undefined || !isPlain(input)) return input;
		return Object.fromEntries(Object.entries(input).filter(([key]) => !Object.hasOwn(computed, key)));
	}

	private async beforeCreate(inputs: readonly unknown[]): Promise<readonly unknown[]> {
		const hook = this.hooks?.beforeCreate;
		const stripped = inputs.map((input) => this.withoutComputed(input));
		return hook ? Promise.all(stripped.map((input) => hook(input as DocInput<S>))) : stripped;
	}

	private async beforeUpdate(filter: object, update: object): Promise<object> {
		const hook = this.hooks?.beforeUpdate;
		return hook ? hook(filter as Filter<Doc<S>>, update as UpdateOps<Doc<S>>) : update;
	}

	private async afterUpdate(result: UpdateResult, filter: object, update: object): Promise<void> {
		await this.hooks?.afterUpdate?.(result, filter as Filter<Doc<S>>, update as UpdateOps<Doc<S>>);
	}

	private async afterCreate(docs: Doc<S>[]): Promise<void> {
		const hook = this.hooks?.afterCreate;
		if (hook) await Promise.all(docs.map((doc) => hook(doc)));
	}

	// every issue of every document, with the position of the document in front of the path
	private parseAll(inputs: readonly unknown[], now: Date) {
		const issues: Issue[] = [];
		const drafts = inputs.flatMap((input, i) => {
			try {
				return [this.schema.parse(this.stamp(input, now))];
			} catch (error) {
				if (!(error instanceof ValidationError)) throw error;
				issues.push(...error.issues.map((issue) => ({ ...issue, path: issue.path === "" ? `${i}` : `${i}.${issue.path}` })));
				return [];
			}
		});
		if (issues.length > 0) throw new ValidationError(issues);
		return drafts;
	}

	// a projected document is not whole, so nothing is computed from it
	private async run(state: QueryState): Promise<Doc<S>[] | Read<S, X>[]> {
		const { filter, populate, ...options } = state;
		const targets = this.targets(populate ?? []);
		const docs = (await this.raw.find(filter, options)).map((doc) => this.schema.decode(doc));
		const out = state.projection === undefined ? docs.map((doc) => this.read(doc)) : docs;
		await this.populate(out, targets);
		return out;
	}

	// the models that the reference fields at these paths point at. Checked before anything is sent.
	private targets(paths: readonly string[]): [string, RefTarget][] {
		return [...new Set(paths)].map((path) => {
			const target = Object.hasOwn(this.schema.shape, path) ? this.schema.shape[path]!._ref() : undefined;
			if (target === undefined) throw new TypeError(`populate ${path}: not a reference, declare it with t.objectId().ref(Model)`);
			return [path, target];
		});
	}

	// One find on the referenced model for each path, then the join is done here in memory. Computed fields
	// of the parent were worked out before, from the ids. A document that is gone gives null.
	private async populate(docs: object[], targets: [string, RefTarget][]): Promise<void> {
		const rows = docs as Record<string, unknown>[];
		await Promise.all(
			targets.map(async ([path, target]) => {
				const ids = new Map<string, ObjectId>();
				for (const row of rows) {
					for (const id of [row[path]].flat()) {
						if (isObjectId(id)) ids.set(id.hex, id);
					}
				}
				if (ids.size === 0) return;
				const found = await this.lookup(path, target, [...ids.values()]);
				const byId = new Map(found.map((doc) => [(doc as { _id: ObjectId })._id.hex, doc]));
				const swap = (id: unknown) => (isObjectId(id) ? (byId.get(id.hex) ?? null) : id);
				for (const row of rows) {
					const value = row[path];
					if (value !== undefined) row[path] = Array.isArray(value) ? value.map(swap) : swap(value);
				}
			}),
		);
	}

	private async lookup(path: string, target: RefTarget, ids: ObjectId[]): Promise<unknown[]> {
		try {
			return await target.find({ _id: { $in: ids } });
		} catch (error) {
			if (!(error instanceof NotConnectedError)) throw error;
			throw new NotConnectedError(`populate ${path}: the model ${target.name} is not connected, call connect() or pass db to model()`, { cause: error });
		}
	}
}

function writeOptions(options: WriteOptions): { upsert?: boolean; arrayFilters?: ArrayFilter[] } {
	const { arrayFilters, upsert } = options;
	return {
		...(upsert !== undefined && { upsert }),
		...(arrayFilters !== undefined && { arrayFilters: [...arrayFilters] }),
	};
}

export function model<S extends Shape, const T extends ModelOptions["timestamps"] = false, C extends object = {}>(
	name: string,
	schema: Schema<S>,
	options?: Options<S, T, C>,
): Model<S & Stamps<T>, C>;
export function model<S extends Shape, const T extends ModelOptions["timestamps"] = false, C extends object = {}>(
	name: string,
	shape: S & { _id?: never },
	options?: Options<S, T, C>,
): Model<S & Stamps<T>, C>;
export function model(name: string, source: Schema<Shape> | Shape, options: ModelOptions = {}): Model<Shape> {
	const base = source instanceof Schema ? source : new Schema(source);
	const { createdAt, updatedAt } = stampNames(options.timestamps);
	const stamp = t.date().default(() => new Date());
	const fields: Record<string, typeof stamp> = {};
	for (const key of [createdAt, updatedAt]) {
		if (key === undefined) continue;
		if (Object.hasOwn(base.shape, key)) throw new TypeError(`timestamps adds ${key}, leave it out of the shape`);
		fields[key] = stamp;
	}
	const schema = Object.keys(fields).length === 0 ? base : base.extend(fields);
	for (const key of Object.keys(options.computed ?? {})) {
		if (key === "_id" || Object.hasOwn(schema.shape, key)) throw new TypeError(`computed ${key} is a field of the schema`);
	}
	return new Model(name, schema, options);
}
