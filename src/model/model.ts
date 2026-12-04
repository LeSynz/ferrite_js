import type { Client } from "../client/client.js";
import { getDefaultClient } from "../client/client.js";
import type { Collection } from "../client/collection.js";
import { Database } from "../client/database.js";
import { NotConnectedError } from "../client/errors.js";
import type { DeleteResult, InsertManyResult, UpdateResult } from "../client/types.js";
import { isObjectId, type ObjectId } from "../client/values.js";
import { Schema, t, ValidationError, type Doc, type DocInput, type Field, type Issue, type Paths, type PathValue, type RefTarget, type Shape } from "../schema/index.js";
import type { Flatten, HiddenKeys, Visible } from "../schema/types.js";
import { encodePipeline, plain, type Pipeline } from "./aggregate.js";
import { elementOf, encodeFilter, isPlain, type Element, type Filter } from "./filter.js";
import type { Projected, Projection, Seen } from "./projection.js";
import { ModelQuery, type PopulatedBy, type PopulatePath, type QueryState, type RefPaths, type Refs } from "./query.js";
import type { Sort } from "./sort.js";
import { completeUpsert, encodeUpdate, keepBounds, validateUpdate, type ArrayFilter, type ArrayFilters, type UpdateOps } from "./update.js";

export interface ModelOptions {
	// without it the default client is used
	db?: Database | Client;
	collection?: string;
	// stamped from this process's clock; true means the default names
	timestamps?: boolean | TimestampOptions;
	hooks?: Hooks<any>;
	computed?: Computed<any>;
	// ms for each request of the model, instead of the `timeout` of the client. 0 is no limit
	timeout?: number;
}

// not stored, added on read. select() leaves them out since the doc is partial
export type Computed<D> = { [name: string]: (doc: D) => unknown };

// hidden fields are not read, only written
type Read<S extends Shape, X> = Flatten<Visible<S> & X>;

type Maybe<T> = T | Promise<T>;

// what findOneAndUpdate gives back: the read doc, or the shape of its projection P
type Updated<D, R, P, H extends PropertyKey> = [P] extends [undefined] ? R : Seen<D, P, H>;

// not run for model.collection. A throwing before hook stops the call; a throwing after hook can't undo the write
export interface Hooks<S extends Shape> {
	// runs before the schema parses, so it can hash a password. insertMany calls it per doc
	beforeCreate?: (doc: DocInput<S>) => Maybe<DocInput<S>>;
	afterCreate?: (doc: Doc<S>) => Maybe<void>;
	// runs before the timestamps are added to the update
	beforeUpdate?: (filter: Filter<Doc<S>>, update: UpdateOps<Doc<S>>) => Maybe<UpdateOps<Doc<S>>>;
	// findOneAndUpdate: count is 1 if a doc came back, else 0
	afterUpdate?: (result: UpdateResult, filter: Filter<Doc<S>>, update: UpdateOps<Doc<S>>) => Maybe<void>;
	beforeReplace?: (filter: Filter<Doc<S>>, doc: DocInput<S>) => Maybe<DocInput<S>>;
	afterReplace?: (result: UpdateResult, filter: Filter<Doc<S>>, doc: DocInput<S>) => Maybe<void>;
	beforeDelete?: (filter: Filter<Doc<S>>) => Maybe<void>;
	// findOneAndDelete: count is 1 if a doc came back, else 0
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

type Stamps<T> = { [N in StampName<T, "createdAt"> | StampName<T, "updatedAt">]: Field<Date, Date, false, true> };

// hooks and computed are typed against the timestamp fields, so those are split out
type Options<S extends Shape, T, C> = Omit<ModelOptions, "timestamps" | "hooks" | "computed"> & {
	timestamps?: T;
	hooks?: Hooks<S & Stamps<T>>;
	computed?: { [K in keyof C]: (doc: Visible<S & Stamps<T>>) => C[K] };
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

// $[name] of array filters: `e` for { "e.qty": ... }. Non-literal keys allow any name.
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

// a populated path, the model it refers to, the projection for it, and the paths to populate in what it finds
type Target = [path: string, model: RefTarget, projection: Record<string, unknown> | undefined, below: PopulatePath[]];

function sameFields(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((field, i) => field === b[i]);
}

function hiddenOf(shape: Shape): string[] {
	return Object.keys(shape).filter((key) => shape[key]!._hidden());
}

export class Model<S extends Shape, X extends object = {}> {
	declare readonly "~out": Read<S, X>;
	declare readonly "~in": DocInput<S>;
	declare readonly "~refs": Refs<S>;

	private readonly stamps: { createdAt?: string; updatedAt?: string };
	private readonly hidden: string[];

	// the timestamp fields are already in the schema, see model()
	constructor(
		readonly name: string,
		readonly schema: Schema<S>,
		private readonly options: ModelOptions = {},
	) {
		this.stamps = stampNames(options.timestamps);
		this.hidden = hiddenOf(schema.shape);
	}

	// typed escape hatch for what the model has no method for
	get collection(): Collection<Doc<S>> {
		return this.open<Doc<S>>();
	}

	// untyped: the model checks input and decodes output itself
	private get raw(): Collection {
		return this.open();
	}

	bind(db: Database | Client): Model<S, X> {
		return new Model(this.name, this.schema, { ...this.options, db });
	}

	// the same model with this many ms for each request, in place of the client's `timeout`. The lookups of populate keep the other models' own
	withTimeout(timeout: number): Model<S, X> {
		return new Model(this.name, this.schema, { ...this.options, timeout });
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
			return docs.map((doc) => this.read(this.visible(doc)));
		}
		const [hooked] = await this.beforeCreate([input]);
		const draft = this.schema.parse(this.stamp(hooked, new Date()));
		const { insertedId } = await this.raw.insertOne(this.schema.encode(draft));
		const doc = { ...draft, _id: insertedId } as Doc<S>;
		await this.afterCreate([doc]);
		return this.read(this.visible(doc));
	}

	// all or nothing, in one request
	async insertMany(inputs: readonly DocInput<S>[]): Promise<InsertManyResult> {
		const drafts = this.parseAll(await this.beforeCreate(inputs), new Date());
		if (drafts.length === 0) return { insertedIds: [] };
		const result = await this.raw.insertMany(drafts.map((draft) => this.schema.encode(draft)));
		await this.afterCreate(drafts.map((draft, i) => ({ ...draft, _id: result.insertedIds[i] }) as Doc<S>));
		return result;
	}

	find(filter: Filter<Doc<S>> = {}): ModelQuery<Doc<S>, Read<S, X>, Refs<S>, never, HiddenKeys<S>> {
		return new ModelQuery({ find: (state) => this.run(state), count: (f) => this.raw.count(f) }, { filter: this.filter(filter) });
	}

	async findOne<K extends RefPaths<Refs<S>> = never>(
		filter: Filter<Doc<S>> = {},
		options: { populate?: readonly K[] } = {},
	): Promise<PopulatedBy<Read<S, X>, Refs<S>, K> | null> {
		return this.find(filter)
			.populate(...(options.populate ?? []))
			.first();
	}

	async findById<K extends RefPaths<Refs<S>> = never>(
		id: ObjectId | string,
		options: { populate?: readonly K[] } = {},
	): Promise<PopulatedBy<Read<S, X>, Refs<S>, K> | null> {
		const targets = this._targets((options.populate ?? []).map((path) => ({ path })));
		const projection = this.projection();
		const doc = await this.raw.get(id, projection && { projection });
		if (doc === null) return null;
		const read = this.read(this.schema.decode(doc));
		await this.populate([read], targets);
		return read as PopulatedBy<Read<S, X>, Refs<S>, K>;
	}

	async count(filter: Filter<Doc<S>> = {}): Promise<number> {
		return this.raw.count(this.filter(filter));
	}

	async exists(filter: Filter<Doc<S>> = {}): Promise<boolean> {
		const found = await this.raw.find(this.filter(filter), { limit: 1, projection: { _id: 1 } });
		return found.length > 0;
	}

	// an upsert that inserts follows the schema: see completeUpsert
	async updateOne<const F extends ArrayFilters = readonly []>(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, ArrayFilterNames<F>>,
		options: WriteOptions<F> = {},
	): Promise<UpdateResult> {
		const wire = this.filter(filter);
		const changed = await this.beforeUpdate(filter, update);
		const sent = this.update(filter, changed, options.upsert);
		const result = await this.raw.updateOne(keepBounds(this.schema, wire, changed as Record<string, unknown>, options.upsert), sent, writeOptions(options));
		await this.afterUpdate(result, filter, changed);
		return result;
	}

	async updateMany<const F extends ArrayFilters = readonly []>(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, ArrayFilterNames<F>>,
		options: WriteOptions<F> = {},
	): Promise<UpdateResult> {
		const wire = this.filter(filter);
		const changed = await this.beforeUpdate(filter, update);
		const sent = this.update(filter, changed, options.upsert);
		const result = await this.raw.updateMany(keepBounds(this.schema, wire, changed as Record<string, unknown>, options.upsert), sent, writeOptions(options));
		await this.afterUpdate(result, filter, changed);
		return result;
	}

	// validates the whole doc; a missing createdAt becomes now, so pass back the one you read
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

	// a projected doc is not whole, so it gets no computed fields
	async findOneAndUpdate<
		const F extends ArrayFilters = readonly [],
		const P extends Projection<Doc<S>> | undefined = undefined,
		const K extends RefPaths<Refs<S>> = never,
	>(
		filter: Filter<Doc<S>>,
		update: UpdateOps<Doc<S>, ArrayFilterNames<F>>,
		options: WriteOptions<F> & { sort?: Sort<Doc<S>>; projection?: P; returnDocument?: "before" | "after"; populate?: readonly K[] } = {},
	): Promise<PopulatedBy<Updated<Doc<S>, Read<S, X>, P, HiddenKeys<S>>, Refs<S>, K> | null> {
		const { populate, ...rest } = options;
		const targets = this._targets((populate ?? []).map((path) => ({ path })));
		const wire = this.filter(filter);
		const changed = await this.beforeUpdate(filter, update);
		const sent = this.update(filter, changed, options.upsert);
		const bounded = keepBounds(this.schema, wire, changed as Record<string, unknown>, options.upsert);
		const projection = this.projection(options.projection);
		const sentOptions = { ...rest, ...writeOptions(options), ...(projection && { projection }) };
		const doc = await this.raw.findOneAndUpdate(bounded, sent, sentOptions as { upsert?: boolean });
		await this.afterUpdate({ count: doc === null ? 0 : 1 }, filter, changed);
		if (doc === null) return null;
		const found = this.schema.decode(doc);
		const out = options.projection === undefined ? this.read(found) : found;
		await this.populate([out], targets);
		return out as never;
	}

	async findOneAndDelete<const K extends RefPaths<Refs<S>> = never>(
		filter: Filter<Doc<S>>,
		options: { sort?: Sort<Doc<S>>; populate?: readonly K[] } = {},
	): Promise<PopulatedBy<Read<S, X>, Refs<S>, K> | null> {
		const { populate, ...rest } = options;
		const targets = this._targets((populate ?? []).map((path) => ({ path })));
		const hooks = this.hooks;
		const wire = this.filter(filter);
		await hooks?.beforeDelete?.(filter);
		const projection = this.projection();
		const doc = await this.raw.findOneAndDelete(wire, { ...rest, ...(projection && { projection }) } as object);
		await hooks?.afterDelete?.({ deleted: doc === null ? 0 : 1 }, filter);
		if (doc === null) return null;
		const out = this.read(this.schema.decode(doc));
		await this.populate([out], targets);
		return out as PopulatedBy<Read<S, X>, Refs<S>, K>;
	}

	async distinct<P extends Paths<Doc<S>>>(field: P, filter: Filter<Doc<S>> = {}): Promise<Element<PathValue<Doc<S>, P>>[]> {
		const values = await this.raw.distinct(field, this.filter(filter));
		const type = this.schema.field(field);
		const one = elementOf(type) ?? type;
		return values.map((value) => (one === undefined ? value : one._decode(value))) as Element<PathValue<Doc<S>, P>>[];
	}

	// rows are plain values: $group and $project output is not schema docs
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

	private open<T extends { _id: ObjectId }>(): Collection<T> {
		const collection = this.database().collection<T>(this.options.collection ?? this.name);
		const { timeout } = this.options;
		return timeout === undefined ? collection : collection.withTimeout(timeout);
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

	private update(filter: object, update: object, upsert = false): Record<string, unknown> {
		const checked = validateUpdate(this.schema, this.stampUpdate(update as Record<string, unknown>, upsert));
		return encodeUpdate(this.schema, upsert ? completeUpsert(this.schema.shape, filter as Record<string, unknown>, checked) : checked);
	}

	// a replacement always gets a new updatedAt
	private stamp(input: unknown, now: Date, replacing = false): unknown {
		const { createdAt, updatedAt } = this.stamps;
		if (!isPlain(input) || (createdAt === undefined && updatedAt === undefined)) return input;
		const doc = { ...input };
		if (createdAt !== undefined) doc[createdAt] ??= now;
		if (updatedAt !== undefined) doc[updatedAt] = replacing ? now : (doc[updatedAt] ?? now);
		return doc;
	}

	// a path the caller already writes is left alone: the server rejects two updates of one path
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

	// the server leaves hidden fields out of a projection that excludes them; one that keeps fields is the caller's choice
	private projection(projection?: Record<string, unknown>): Record<string, unknown> | undefined {
		if (this.hidden.length === 0) return projection;
		const kept = projection !== undefined && Object.values(projection).some((value) => value === 1 || value === true);
		if (kept) return projection;
		return { ...Object.fromEntries(this.hidden.map((key) => [key, 0])), ...projection };
	}

	// for what the server did not project: a doc made here
	private visible(doc: Doc<S>): Doc<S> {
		if (this.hidden.length === 0) return doc;
		const copy: Record<string, unknown> = { ...doc };
		for (const key of this.hidden) delete copy[key];
		return copy as Doc<S>;
	}

	private read(doc: Doc<S>): Read<S, X> {
		const computed = this.options.computed;
		if (computed === undefined) return doc as unknown as Read<S, X>;
		return { ...doc, ...Object.fromEntries(Object.entries(computed).map(([key, compute]) => [key, compute(doc)])) } as unknown as Read<S, X>;
	}

	// a read doc can go back into create() or replaceOne(), so computed keys are dropped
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
		const targets = this._targets(populate ?? []);
		const projection = this.projection(options.projection);
		const docs = (await this.raw.find(filter, { ...options, ...(projection && { projection }) })).map((doc) => this.schema.decode(doc));
		const out = state.projection === undefined ? docs.map((doc) => this.read(doc)) : docs;
		await this.populate(out, targets);
		return out;
	}

	// checked up front, so a bad path throws before any query, and so do those below a reference ("author.org", prefix "").
	// A path given twice has its last select
	_targets(paths: readonly PopulatePath[], prefix = ""): Target[] {
		const roots = new Map<string, { select: PopulatePath["select"] | undefined; below: PopulatePath[] }>();
		for (const entry of paths) {
			const dot = entry.path.indexOf(".");
			const root = dot < 0 ? entry.path : entry.path.slice(0, dot);
			const found = roots.get(root) ?? { select: undefined, below: [] };
			roots.set(root, found);
			if (dot < 0) found.select = entry.select;
			else found.below.push({ ...entry, path: entry.path.slice(dot + 1) });
		}
		return [...roots].map(([path, { select, below }]) => {
			const named = prefix + path;
			const target = Object.hasOwn(this.schema.shape, path) ? this.schema.shape[path]!._ref() : undefined;
			if (target === undefined) throw new TypeError(`populate ${named}: not a reference, declare it with t.objectId().ref(Model)`);
			target._targets(below, `${named}.`);
			if (select === undefined) return [path, target, undefined, below];
			const projection = Array.isArray(select) ? { _id: 1, ...Object.fromEntries(select.map((name) => [name, 1])) } : select;
			if (projection._id === 0 || projection._id === false) throw new TypeError(`populate ${named}: select has to keep _id, the documents are joined on it`);
			return [path, target, projection, below];
		});
	}

	// one find per path, joined in memory. Computed fields ran first, so they saw the ids
	private async populate(docs: object[], targets: Target[]): Promise<void> {
		const rows = docs as Record<string, unknown>[];
		await Promise.all(
			targets.map(async ([path, target, projection, below]) => {
				const ids = new Map<string, ObjectId>();
				for (const row of rows) {
					for (const id of [row[path]].flat()) {
						if (isObjectId(id)) ids.set(id.hex, id);
					}
				}
				if (ids.size === 0) return;
				const found = await this.lookup(path, target, [...ids.values()], projection, below);
				const byId = new Map(found.map((doc) => [(doc as { _id: ObjectId })._id.hex, doc]));
				const swap = (id: unknown) => (isObjectId(id) ? (byId.get(id.hex) ?? null) : id);
				for (const row of rows) {
					const value = row[path];
					if (value !== undefined) row[path] = Array.isArray(value) ? value.map(swap) : swap(value);
				}
			}),
		);
	}

	private async lookup(path: string, target: RefTarget, ids: ObjectId[], projection: object | undefined, below: PopulatePath[]): Promise<unknown[]> {
		try {
			let query = target.find({ _id: { $in: ids } });
			for (const entry of below) {
				query = entry.select === undefined ? query.populate(entry.path) : query.populate(entry.path, { select: entry.select });
			}
			return await (projection === undefined ? query : query.select(projection));
		} catch (error) {
			// one from further down is named already
			if (!(error instanceof NotConnectedError) || error.cause !== undefined) throw error;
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
