import { describe, expect, it } from "vitest";
import { BadRequestError, Float, ObjectId, schema, t } from "../../src/index.js";
import { encodeFilter, encodePipeline } from "../../src/model/typed.js";
import { plain } from "../../src/model/aggregate.js";

const s = schema({ kind: t.string(), price: t.float(), n: t.int(), tags: t.array(t.float()) });
const id = new ObjectId("0123456789abcdef01234567");

describe("encodePipeline", () => {
	it("writes the floats of a $match as Float, while the stages still see the documents", () => {
		const out = encodePipeline(s, [
			{ $match: { price: { $in: [1, 2.5] }, tags: 3 } },
			{ $sort: { price: 1 } },
			{ $match: { $or: [{ price: 4 }, { n: 4 }] } },
		]);
		expect(out).toEqual([
			{ $match: { price: { $in: [new Float(1), new Float(2.5)] }, tags: new Float(3) } },
			{ $sort: { price: 1 } },
			{ $match: { $or: [{ price: new Float(4) }, { n: 4 }] } },
		]);
	});

	it("leaves the stages after $group and $project alone", () => {
		const stages = [{ $group: { _id: "$kind", price: { $max: "$price" } } }, { $match: { price: 5 } }];
		expect(encodePipeline(s, stages)).toEqual(stages);
		const projected = [{ $project: { price: 1 } }, { $match: { price: 5 } }];
		expect(encodePipeline(s, projected)).toEqual(projected);
	});

	it("writes a plain number given to a float field of $addFields or $set as Float", () => {
		const out = encodePipeline(s, [{ $addFields: { price: 3, n: 3, other: 3, kind: "$kind" } }, { $set: { price: 7 } }]);
		expect(out).toEqual([
			{ $addFields: { price: new Float(3), n: 3, other: 3, kind: "$kind" } },
			{ $set: { price: new Float(7) } },
		]);
	});

	it("turns the _id of a $match from a hex string into an ObjectId", () => {
		expect(encodePipeline(s, [{ $match: { _id: id.hex } }])).toEqual([{ $match: { _id: id } }]);
	});

	it("does not touch the pipeline it was given", () => {
		const stages = [{ $match: { price: 1 } }];
		encodePipeline(s, stages);
		expect(stages).toEqual([{ $match: { price: 1 } }]);
	});
});

describe("plain", () => {
	it("turns Float into numbers at any depth and leaves the rest", () => {
		const date = new Date(5);
		expect(plain({ a: new Float(1), b: [new Float(2), { c: new Float(3) }], d: date, e: id, f: 5n })).toEqual({
			a: 1,
			b: [2, { c: 3 }],
			d: date,
			e: id,
			f: 5n,
		});
	});
});

describe("encodeFilter and _id", () => {
	it("casts hex strings in every place an _id can be compared", () => {
		const other = new ObjectId("fedcba987654321001234567");
		expect(
			encodeFilter(s, {
				_id: { $in: [id.hex, other], $ne: other.hex, $not: { $eq: id.hex } },
				$and: [{ _id: id.hex }, { $nor: [{ _id: { $nin: [other.hex] } }] }],
			}),
		).toEqual({
			_id: { $in: [id, other], $ne: other, $not: { $eq: id } },
			$and: [{ _id: id }, { $nor: [{ _id: { $nin: [other] } }] }],
		});
	});

	it("throws a BadRequestError for a string that is not an ObjectId", () => {
		expect(() => encodeFilter(s, { _id: "abc" })).toThrow(BadRequestError);
	});
});
