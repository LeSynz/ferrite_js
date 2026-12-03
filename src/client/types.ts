import type { ObjectId } from "./values.js";

// The loose shapes of this phase. A later one can make Filter, Update and Projection depend on T.

export type Document = { _id: ObjectId; [field: string]: unknown };

export type NewDocument<T> = Omit<T, "_id"> & { _id?: ObjectId };

export type Filter<T = Document> = Record<string, unknown>;
export type Update<T = Document> = Record<string, unknown>;
export type Projection<T = Document> = Record<string, unknown>;

export type Pipeline = Record<string, unknown>[];

// {age: -1}, or [["age", -1], ["name", 1]] when the order of the fields matters
export type Sort = Record<string, 1 | -1> | [string, 1 | -1][];

export type Role = "read" | "readWrite" | "admin";

export interface Grant {
	db: string;
	role: Role;
}

export interface FindOptions<T = Document> {
	sort?: Sort;
	skip?: number;
	limit?: number;
	projection?: Projection<T>;
}

export interface InsertOneResult {
	insertedId: ObjectId;
}

export interface InsertManyResult {
	insertedIds: ObjectId[];
}

// count is the documents that matched, or 1 for an upsert that inserted
export interface UpdateResult {
	count: number;
	upsertedId?: ObjectId;
}

export interface DeleteResult {
	deleted: number;
}
