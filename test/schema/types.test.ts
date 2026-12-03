import { describe, expectTypeOf, it } from "vitest";
import { ObjectId } from "../../src/client/values.js";
import {
	schema,
	t,
	type Doc,
	type DocInput,
	type Draft,
	type FieldType,
	type Infer,
	type Input,
	type PathValue,
	type Paths,
} from "../../src/schema/index.js";

const user = schema({
	name: t.string(),
	email: t.string().unique(),
	age: t.int().optional(),
	score: t.float().default(0),
	big: t.bigint(),
	active: t.boolean(),
	tags: t.array(t.string()),
	role: t.enum(["admin", "member"]),
	kind: t.literal("user"),
	nickname: t.string().nullable(),
	middle: t.string().nullable().optional(),
	address: t.object({ city: t.string(), zip: t.string().optional() }).optional(),
	createdAt: t.date().default(() => new Date()),
	ref: t.objectId().optional(),
	meta: t.any(),
});

type User = Infer<typeof user>;

describe("Infer and Input", () => {
	it("reads back with defaults applied, optional keys optional and an _id", () => {
		expectTypeOf<User>().toEqualTypeOf<{
			_id: ObjectId;
			name: string;
			email: string;
			age?: number;
			score: number;
			big: bigint;
			active: boolean;
			tags: string[];
			role: "admin" | "member";
			kind: "user";
			nickname: string | null;
			middle?: string | null;
			address?: { city: string; zip?: string };
			createdAt: Date;
			ref?: ObjectId;
			meta: unknown;
		}>();
	});

	it("makes keys with a default or optional keys optional on input", () => {
		expectTypeOf<Input<typeof user>>().toEqualTypeOf<{
			_id?: ObjectId;
			name: string;
			email: string;
			age?: number;
			score?: number;
			big: bigint;
			active: boolean;
			tags: string[];
			role: "admin" | "member";
			kind: "user";
			nickname: string | null;
			middle?: string | null;
			address?: { city: string; zip?: string };
			createdAt?: Date;
			ref?: ObjectId;
			meta: unknown;
		}>();
	});

	it("keeps _id optional in a draft, which is what parse gives", () => {
		expectTypeOf<Draft<{ a: ReturnType<typeof t.int> }>>().toEqualTypeOf<{ _id?: ObjectId; a: number }>();
		expectTypeOf(user.parse).returns.toEqualTypeOf<Draft<typeof user.shape>>();
		expectTypeOf<Doc<typeof user.shape>>().toEqualTypeOf<User>();
		expectTypeOf<DocInput<typeof user.shape>>().toEqualTypeOf<Input<typeof user>>();
	});

	it("tells nullable from optional", () => {
		type Both = Infer<typeof user>;
		expectTypeOf<Both["nickname"]>().toEqualTypeOf<string | null>();
		expectTypeOf<Both["middle"]>().toEqualTypeOf<string | null | undefined>();
		// nullable alone is a required key, optional alone does not allow null
		expectTypeOf<{ nickname: string | null }>().toExtend<Pick<Both, "nickname">>();
		expectTypeOf<{}>().not.toExtend<Pick<Both, "nickname">>();
		expectTypeOf<{ age: null }>().not.toExtend<Pick<Both, "age">>();
	});

	it("does not allow undefined for an optional key (exactOptionalPropertyTypes)", () => {
		expectTypeOf<{ age: undefined }>().not.toExtend<Pick<User, "age">>();
		expectTypeOf<{}>().toExtend<Pick<User, "age">>();
	});

	it("types a default on an optional field as always present", () => {
		const s = schema({ a: t.int().optional().default(1), b: t.int().default(1).optional() });
		expectTypeOf<Infer<typeof s>>().toEqualTypeOf<{ _id: ObjectId; a: number; b: number }>();
		expectTypeOf<Input<typeof s>>().toEqualTypeOf<{ _id?: ObjectId; a?: number; b?: number }>();
	});

	it("types field-level values", () => {
		expectTypeOf<FieldType<ReturnType<typeof t.string>>>().toEqualTypeOf<string>();
		expectTypeOf<FieldType<ReturnType<typeof t.float>>>().toEqualTypeOf<number>();
		expectTypeOf<FieldType<ReturnType<typeof t.bigint>>>().toEqualTypeOf<bigint>();
		expectTypeOf<FieldType<ReturnType<typeof t.date>>>().toEqualTypeOf<Date>();
		expectTypeOf(t.string().nullable()).toExtend<{ "~out": string | null }>();
		const nullableInt = t.int().nullable();
		expectTypeOf<FieldType<typeof nullableInt>>().toEqualTypeOf<number | null>();
	});

	it("keeps modifiers chainable in any order for the ones that don't change the type", () => {
		const a = t.string().min(2).max(5).trim().lowercase().regex(/a/).unique();
		expectTypeOf(a.index().validate((v) => v.length > 0, "x").min(1)).toEqualTypeOf(a);
		const b = t.string().optional().unique().index().validate((v) => v.length > 0, "x");
		expectTypeOf<FieldType<typeof b>>().toEqualTypeOf<string>();
	});

	it("types the validate callback with the field type", () => {
		t.int().validate((v) => {
			expectTypeOf(v).toEqualTypeOf<number>();
			return true;
		}, "x");
		t.int().nullable().validate((v) => {
			expectTypeOf(v).toEqualTypeOf<number | null>();
			return true;
		}, "x");
	});

	it("types the default as the input type", () => {
		t.object({ a: t.int().default(1) }).default({});
		t.array(t.string()).default([]);
		t.date().default(() => new Date());
		() => {
			// @ts-expect-error a string is not a number
			t.int().default("x");
			// @ts-expect-error a number is not a date
			t.date().default(0);
		};
	});
});

describe("nesting", () => {
	const s = schema({
		profile: t.object({
			links: t.array(t.object({ url: t.string(), label: t.string().optional(), hits: t.int().default(0) })),
			deep: t.object({ deeper: t.object({ value: t.float() }) }),
		}),
		grid: t.array(t.array(t.int())),
		maybe: t.array(t.string().nullable()),
	});

	it("infers objects, arrays of objects and arrays of arrays", () => {
		expectTypeOf<Infer<typeof s>>().toEqualTypeOf<{
			_id: ObjectId;
			profile: {
				links: { url: string; label?: string; hits: number }[];
				deep: { deeper: { value: number } };
			};
			grid: number[][];
			maybe: (string | null)[];
		}>();
	});

	it("applies defaults at every level on input", () => {
		expectTypeOf<Input<typeof s>>().toEqualTypeOf<{
			_id?: ObjectId;
			profile: {
				links: { url: string; label?: string; hits?: number }[];
				deep: { deeper: { value: number } };
			};
			grid: number[][];
			maybe: (string | null)[];
		}>();
	});

	it("works for t.object at the top level too", () => {
		const o = t.object({ a: t.int() });
		expectTypeOf<Infer<typeof o>>().toEqualTypeOf<{ a: number }>();
		const fromObject = schema(o);
		expectTypeOf<Infer<typeof fromObject>>().toEqualTypeOf<{ _id: ObjectId; a: number }>();
	});

	it("keeps the right type for the elements of an array of objects", () => {
		type Link = Infer<typeof s>["profile"]["links"][number];
		expectTypeOf<Link["hits"]>().toEqualTypeOf<number>();
		expectTypeOf<Link["label"]>().toEqualTypeOf<string | undefined>();
	});
});

describe("unions, enums and literals", () => {
	it("makes a union of the member types", () => {
		const s = schema({
			id: t.union([t.string(), t.int()]),
			shape: t.union([
				t.object({ kind: t.literal("circle"), r: t.float() }),
				t.object({ kind: t.literal("square"), side: t.float().default(1) }),
			]),
		});
		expectTypeOf<Infer<typeof s>>().toEqualTypeOf<{
			_id: ObjectId;
			id: string | number;
			shape: { kind: "circle"; r: number } | { kind: "square"; side: number };
		}>();
		expectTypeOf<Input<typeof s>["shape"]>().toEqualTypeOf<
			{ kind: "circle"; r: number } | { kind: "square"; side?: number }
		>();
	});

	it("keeps the literal types of enums without as const", () => {
		const e = t.enum(["a", "b", "c"]);
		expectTypeOf<FieldType<typeof e>>().toEqualTypeOf<"a" | "b" | "c">();
		const fromConst = t.enum(["x", "y"] as const);
		expectTypeOf<FieldType<typeof fromConst>>().toEqualTypeOf<"x" | "y">();
		const n = t.enum([1, 2, 3]);
		expectTypeOf<FieldType<typeof n>>().toEqualTypeOf<1 | 2 | 3>();
	});

	it("keeps literal types", () => {
		const s = t.literal("on");
		expectTypeOf<FieldType<typeof s>>().toEqualTypeOf<"on">();
		const n = t.literal(5);
		expectTypeOf<FieldType<typeof n>>().toEqualTypeOf<5>();
		const b = t.literal(true);
		expectTypeOf<FieldType<typeof b>>().toEqualTypeOf<true>();
		const big = t.literal(5n);
		expectTypeOf<FieldType<typeof big>>().toEqualTypeOf<5n>();
	});

	it("refuses things the types can't hold", () => {
		// these only need to fail to compile, so they are never called
		() => {
			// @ts-expect-error a union needs two members
			t.union([t.string()]);
			// @ts-expect-error an array element can't be optional
			t.array(t.string().optional());
			// @ts-expect-error _id is added by the schema
			schema({ _id: t.string() });
		};
	});
});

describe("Paths and PathValue", () => {
	const s = schema({
		name: t.string(),
		tags: t.array(t.string()),
		address: t.object({ city: t.string(), geo: t.object({ lat: t.float() }) }).optional(),
		items: t.array(t.object({ name: t.string(), qty: t.int(), parts: t.array(t.object({ sku: t.string() })) })),
		grid: t.array(t.array(t.int())),
		createdAt: t.date(),
		owner: t.objectId().nullable(),
	});
	type D = Infer<typeof s>;

	it("lists top-level and nested object paths", () => {
		expectTypeOf<"name">().toExtend<Paths<D>>();
		expectTypeOf<"_id">().toExtend<Paths<D>>();
		expectTypeOf<"address">().toExtend<Paths<D>>();
		expectTypeOf<"address.city">().toExtend<Paths<D>>();
		expectTypeOf<"address.geo.lat">().toExtend<Paths<D>>();
	});

	it("goes through arrays by name and by position", () => {
		expectTypeOf<"tags">().toExtend<Paths<D>>();
		expectTypeOf<"tags.0">().toExtend<Paths<D>>();
		expectTypeOf<"items.name">().toExtend<Paths<D>>();
		expectTypeOf<"items.0.name">().toExtend<Paths<D>>();
		expectTypeOf<"items.12.qty">().toExtend<Paths<D>>();
		expectTypeOf<"items.parts.sku">().toExtend<Paths<D>>();
		expectTypeOf<"items.0.parts.3.sku">().toExtend<Paths<D>>();
		expectTypeOf<"grid.0.1">().toExtend<Paths<D>>();
	});

	it("rejects paths that don't exist", () => {
		expectTypeOf<"nam">().not.toExtend<Paths<D>>();
		expectTypeOf<"address.zip">().not.toExtend<Paths<D>>();
		expectTypeOf<"name.length">().not.toExtend<Paths<D>>();
		expectTypeOf<"createdAt.getTime">().not.toExtend<Paths<D>>();
		expectTypeOf<"owner.hex">().not.toExtend<Paths<D>>();
		expectTypeOf<"tags.x">().not.toExtend<Paths<D>>();
		expectTypeOf<"items.nope">().not.toExtend<Paths<D>>();
		expectTypeOf<"items.name.x">().not.toExtend<Paths<D>>();
	});

	it("gives the value type at a path", () => {
		expectTypeOf<PathValue<D, "name">>().toEqualTypeOf<string>();
		expectTypeOf<PathValue<D, "_id">>().toEqualTypeOf<ObjectId>();
		expectTypeOf<PathValue<D, "createdAt">>().toEqualTypeOf<Date>();
		expectTypeOf<PathValue<D, "owner">>().toEqualTypeOf<ObjectId | null>();
		expectTypeOf<PathValue<D, "address">>().toEqualTypeOf<{ city: string; geo: { lat: number } }>();
		expectTypeOf<PathValue<D, "address.city">>().toEqualTypeOf<string>();
		expectTypeOf<PathValue<D, "address.geo.lat">>().toEqualTypeOf<number>();
	});

	it("gives the array, the element at a position, or element and array through a name", () => {
		expectTypeOf<PathValue<D, "tags">>().toEqualTypeOf<string[]>();
		expectTypeOf<PathValue<D, "tags.0">>().toEqualTypeOf<string>();
		expectTypeOf<PathValue<D, "items.0.name">>().toEqualTypeOf<string>();
		expectTypeOf<PathValue<D, "items.name">>().toEqualTypeOf<string | string[]>();
		expectTypeOf<PathValue<D, "items.qty">>().toEqualTypeOf<number | number[]>();
		expectTypeOf<PathValue<D, "items.0.parts.sku">>().toEqualTypeOf<string | string[]>();
		expectTypeOf<PathValue<D, "items.parts.sku">>().toEqualTypeOf<string | string[]>();
		expectTypeOf<PathValue<D, "items.parts">>().toEqualTypeOf<{ sku: string } | { sku: string }[]>();
		expectTypeOf<PathValue<D, "grid.0.1">>().toEqualTypeOf<number>();
		expectTypeOf<PathValue<D, "grid.0">>().toEqualTypeOf<number[]>();
	});

	it("gives never for a path that is not there", () => {
		expectTypeOf<PathValue<D, "nope">>().toEqualTypeOf<never>();
		expectTypeOf<PathValue<D, "name.length">>().toEqualTypeOf<never>();
		expectTypeOf<PathValue<D, "address.nope">>().toEqualTypeOf<never>();
	});

	it("stops at the depth cap without breaking", () => {
		const deep = schema({
			a: t.object({ b: t.object({ c: t.object({ d: t.object({ e: t.object({ f: t.object({ g: t.object({ h: t.int() }) }) }) }) }) }) }),
		});
		type Deep = Infer<typeof deep>;
		expectTypeOf<"a.b.c.d.e">().toExtend<Paths<Deep>>();
		expectTypeOf<PathValue<Deep, "a.b.c.d.e.f.g.h">>().toEqualTypeOf<number>();
	});
});
