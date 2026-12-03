import { isFloat } from "../client/values.js";
import { encodeFilter, isPlain, type FieldLookup, type Filter } from "./filter.js";
import type { Sort } from "./sort.js";

type Loose = Record<string, unknown>;

// What the stages after the first see is not the document type, so only the first stage is
// checked against it and the rest are loose.
export type Stage<D = Loose> =
	| { $match: Filter<D> }
	| { $project: Loose }
	| { $addFields: Loose }
	| { $set: Loose }
	| { $unset: string | readonly string[] }
	| { $sort: Sort<D> }
	| { $skip: number }
	| { $limit: number }
	| { $count: string }
	| { $group: { _id: unknown; [field: string]: unknown } }
	| { $sortByCount: unknown }
	| {
			$unwind:
				| string
				| { path: string; includeArrayIndex?: string; preserveNullAndEmptyArrays?: boolean };
	  }
	| { $lookup: { from: string; localField: string; foreignField: string; as: string } }
	| { $replaceRoot: { newRoot: unknown } }
	| { $replaceWith: unknown };

export type Pipeline<D = Loose> = readonly [] | readonly [Stage<D>, ...Stage[]];

// Stages after these no longer see the documents of the collection
const reshaping = new Set(["$project", "$group", "$count", "$sortByCount", "$replaceRoot", "$replaceWith"]);

// A pipeline as the wire takes it. While the stages still see the documents of the collection,
// a $match is encoded like a filter and the plain numbers given to a field of $addFields or $set
// are written as that field's type. Other expressions are left alone: write float(1) for a float.
export function encodePipeline(schema: FieldLookup, pipeline: readonly Record<string, unknown>[]): Record<string, unknown>[] {
	let shaped = true;
	return pipeline.map((stage) => {
		const [name, body] = Object.entries(stage)[0] ?? [];
		if (name === undefined || !shaped) return stage;
		if (reshaping.has(name)) {
			shaped = false;
		} else if (name === "$match" && isPlain(body)) {
			return { $match: encodeFilter(schema, body) };
		} else if ((name === "$addFields" || name === "$set") && isPlain(body)) {
			const out: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(body)) {
				out[key] = typeof value === "number" ? (schema.field(key)?._encode(value) ?? value) : value;
			}
			return { [name]: out };
		}
		return stage;
	});
}

// The rows of an aggregate are not documents of the schema, so they come back as plain values
export function plain(value: unknown): unknown {
	if (isFloat(value)) return value.value;
	if (Array.isArray(value)) return value.map(plain);
	if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
	return value;
}
