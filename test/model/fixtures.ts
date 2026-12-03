import { model, t } from "../../src/index.js";

export const shape = {
	name: t.string().trim(),
	email: t.string().lowercase(),
	age: t.int().optional(),
	score: t.float().default(0),
	tags: t.array(t.string()),
	address: t.object({ city: t.string() }).optional(),
	createdAt: t.date().default(() => new Date(1700000000000)),
};

export const users = (collection = "users") => model(collection, shape);
