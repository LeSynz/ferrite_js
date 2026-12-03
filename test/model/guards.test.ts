import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, model, t, ValidationError, type Client } from "../../src/index.js";
import { schema } from "../../src/schema/index.js";
import { validateUpdate } from "../../src/model/update.js";
import { TestServer } from "../helpers/server.js";

const s = schema({
	name: t.string(),
	nick: t.string().optional(),
	level: t.int().default(1),
	score: t.int(),
	tags: t.array(t.string()),
	address: t.object({ city: t.string(), zip: t.string().optional() }).optional(),
	items: t.array(t.object({ sku: t.string(), note: t.string().optional() })).optional(),
});

function issues(update: Record<string, unknown>): { path: string; message: string }[] {
	try {
		validateUpdate(s, update);
	} catch (error) {
		expect(error).toBeInstanceOf(ValidationError);
		return (error as ValidationError).issues;
	}
	return [];
}

describe("$unset", () => {
	it("is refused for a required path, naming it", () => {
		expect(issues({ $unset: { name: "" } })).toEqual([{ path: "name", message: expect.stringMatching(/required/) }]);
		expect(issues({ $unset: { score: 1, tags: true } }).map((i) => i.path)).toEqual(["score", "tags"]);
		expect(issues({ $unset: { "address.city": "" } }).map((i) => i.path)).toEqual(["address.city"]);
		expect(issues({ $unset: { "items.$[].sku": "" } }).map((i) => i.path)).toEqual(["items.$[].sku"]);
	});

	it("goes through for an optional path or one with a default, and for one the schema does not know", () => {
		expect(issues({ $unset: { nick: "" } })).toEqual([]);
		expect(issues({ $unset: { level: 1 } })).toEqual([]);
		expect(issues({ $unset: { address: true, "address.zip": "", "items.$[].note": "" } })).toEqual([]);
		expect(issues({ $unset: { legacy: "" } })).toEqual([]);
	});
});

describe("$rename", () => {
	it("is refused to a path that is not in the schema, naming it", () => {
		expect(issues({ $rename: { nick: "nickname" } })).toEqual([{ path: "nickname", message: expect.stringMatching(/not in the schema/) }]);
		expect(issues({ $rename: { nick: "address.nope" } }).map((i) => i.path)).toEqual(["address.nope"]);
	});

	it("goes through to a path that is", () => {
		expect(issues({ $rename: { nick: "name" } })).toEqual([]);
		expect(issues({ $rename: { nick: "address.zip" } })).toEqual([]);
	});
});

describe("against the server", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/guards"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("a model refuses them before anything is sent", async () => {
		const Doc = model("docs", s, { db: client });
		const doc = await Doc.create({ name: "a", score: 1, tags: [] });
		await expect(Doc.updateOne({ _id: doc._id }, { $unset: { name: "" } } as never)).rejects.toThrow(/name: .*required/);
		await expect(Doc.updateMany({}, { $rename: { nick: "nickname" } } as never)).rejects.toThrow(/nickname/);
		await expect(Doc.findOneAndUpdate({ _id: doc._id }, { $unset: { score: 1 } } as never)).rejects.toBeInstanceOf(ValidationError);
		expect(await Doc.findById(doc._id)).toEqual(doc);
		await Doc.updateOne({ _id: doc._id }, { $set: { nick: "n" } });
		await Doc.updateOne({ _id: doc._id }, { $unset: { nick: "" } });
		expect(await Doc.findById(doc._id)).toEqual(doc);
	});
});
