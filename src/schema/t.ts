import {
	AnyValueField,
	ArrayField,
	BigIntField,
	BooleanField,
	DateField,
	EnumField,
	FloatField,
	IntField,
	LiteralField,
	ObjectField,
	ObjectIdField,
	StringField,
	UnionField,
} from "./fields.js";
import type { Field } from "./field.js";
import type { AnyField, Shape } from "./types.js";

export const t = {
	string: () => new StringField(),
	int: () => new IntField(),
	float: () => new FloatField(),
	bigint: () => new BigIntField(),
	boolean: () => new BooleanField(),
	date: () => new DateField(),
	objectId: () => new ObjectIdField(),
	any: () => new AnyValueField(),
	array: <El extends Field<unknown, unknown, false, boolean>>(element: El) => new ArrayField(element),
	object: <S extends Shape>(shape: S) => new ObjectField(shape),
	enum: <const V extends string | number>(values: readonly V[]) => {
		if (values.length === 0) throw new TypeError("t.enum needs at least one value");
		return new EnumField<V>(values);
	},
	literal: <const V extends string | number | boolean | bigint>(value: V) => new LiteralField<V>(value),
	union: <const M extends readonly [AnyField, AnyField, ...AnyField[]]>(members: M) =>
		new UnionField<M>(members),
};
