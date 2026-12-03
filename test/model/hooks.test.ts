import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, model, t, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

const T0 = new Date("2026-01-01T00:00:00.000Z");
const T1 = new Date("2026-01-02T00:00:00.000Z");

const shape = { name: t.string(), n: t.int().default(0) };
const reverse = (text: string) => [...text].reverse().join("");

describe("hooks", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/hooks"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("beforeCreate runs before the schema, and its result is validated", async () => {
		const seen: unknown[] = [];
		const Users = model("create", { email: t.string().lowercase(), password: t.string().min(6) }, {
			hooks: {
				beforeCreate: async (doc) => {
					seen.push(doc);
					// shorter than the minimum until the hook runs
					return { ...doc, password: `hash:${doc.password}` };
				},
			},
		});
		const doc = await Users.create({ email: "A@B.DEV", password: "pw" });
		expect(seen).toEqual([{ email: "A@B.DEV", password: "pw" }]);
		expect(doc).toMatchObject({ email: "a@b.dev", password: "hash:pw" });
		expect(await Users.findById(doc._id)).toEqual(doc);

		const Bad = model("create_bad", shape, { hooks: { beforeCreate: (doc) => ({ ...doc, name: 3 as never }) } });
		await expect(Bad.create({ name: "a" })).rejects.toMatchObject({ issues: [{ path: "name" }] });
		expect(await Bad.count()).toBe(0);
	});

	it("runs beforeCreate before the timestamps, and the hook's value for them stands", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(T0);
		try {
			const Stamped = model("create_stamps", shape, {
				timestamps: true,
				hooks: { beforeCreate: (doc) => (doc.name === "old" ? { ...doc, createdAt: T1 } : doc) },
			});
			expect(await Stamped.create({ name: "new" })).toMatchObject({ createdAt: T0, updatedAt: T0 });
			expect(await Stamped.create({ name: "old" })).toMatchObject({ createdAt: T1, updatedAt: T0 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("create with an array and insertMany run the hooks for each document", async () => {
		const log: string[] = [];
		const Many = model("many", shape, {
			hooks: {
				beforeCreate: async (doc) => {
					log.push(`before ${doc.name}`);
					return { ...doc, name: doc.name.toUpperCase() };
				},
				afterCreate: (doc) => {
					log.push(`after ${doc.name} ${doc._id !== undefined}`);
				},
			},
		});
		const docs = await Many.create([{ name: "a" }, { name: "b" }]);
		expect(docs.map((d) => d.name)).toEqual(["A", "B"]);
		expect(log).toEqual(["before a", "before b", "after A true", "after B true"]);

		log.length = 0;
		const { insertedIds } = await Many.insertMany([{ name: "c" }, { name: "d" }]);
		expect(insertedIds).toHaveLength(2);
		expect(log).toEqual(["before c", "before d", "after C true", "after D true"]);
		expect((await Many.find({ name: { $in: ["C", "D"] } })).length).toBe(2);

		log.length = 0;
		expect(await Many.create([])).toEqual([]);
		expect(await Many.insertMany([])).toEqual({ insertedIds: [] });
		expect(log).toEqual([]);
	});

	it("afterCreate gets the document with its _id", async () => {
		const after = vi.fn();
		const One = model("after_create", shape, { hooks: { afterCreate: after } });
		const doc = await One.create({ name: "a" });
		expect(after).toHaveBeenCalledExactlyOnceWith(doc);
	});

	it("a throwing before hook sends nothing", async () => {
		const boom = new Error("no");
		const Locked = model("locked", shape, {
			hooks: {
				beforeCreate: (doc) => {
					if (doc.name === "bad") throw boom;
					return doc;
				},
				beforeUpdate: () => {
					throw boom;
				},
				beforeReplace: () => {
					throw boom;
				},
				beforeDelete: async () => {
					throw boom;
				},
			},
		});
		const plain = model("locked", shape);
		await plain.create({ name: "keep" });

		await expect(Locked.create({ name: "bad" })).rejects.toBe(boom);
		await expect(Locked.create([{ name: "ok" }, { name: "bad" }])).rejects.toBe(boom);
		await expect(Locked.insertMany([{ name: "ok" }, { name: "bad" }])).rejects.toBe(boom);
		await expect(Locked.updateOne({}, { $set: { n: 9 } })).rejects.toBe(boom);
		await expect(Locked.updateMany({}, { $set: { n: 9 } })).rejects.toBe(boom);
		await expect(Locked.findOneAndUpdate({}, { $set: { n: 9 } })).rejects.toBe(boom);
		await expect(Locked.replaceOne({}, { name: "x" })).rejects.toBe(boom);
		await expect(Locked.deleteOne({})).rejects.toBe(boom);
		await expect(Locked.deleteMany({})).rejects.toBe(boom);
		await expect(Locked.findOneAndDelete({})).rejects.toBe(boom);

		expect(await plain.find()).toMatchObject([{ name: "keep", n: 0 }]);
	});

	it("refuses a filter with an undefined before any hook runs", async () => {
		const calls: string[] = [];
		const Watched = model("watched", shape, {
			hooks: {
				beforeUpdate: (_filter, update) => {
					calls.push("beforeUpdate");
					return update;
				},
				beforeReplace: (_filter, doc) => {
					calls.push("beforeReplace");
					return doc;
				},
				beforeDelete: () => {
					calls.push("beforeDelete");
				},
			},
		});
		const bad = { name: undefined } as never;
		await expect(Watched.updateOne(bad, { $set: { n: 1 } })).rejects.toMatchObject({ code: "bad_request" });
		await expect(Watched.updateMany(bad, { $set: { n: 1 } })).rejects.toMatchObject({ code: "bad_request" });
		await expect(Watched.findOneAndUpdate(bad, { $set: { n: 1 } })).rejects.toMatchObject({ code: "bad_request" });
		await expect(Watched.replaceOne(bad, { name: "x" })).rejects.toMatchObject({ code: "bad_request" });
		await expect(Watched.deleteOne(bad)).rejects.toMatchObject({ code: "bad_request" });
		await expect(Watched.deleteMany(bad)).rejects.toMatchObject({ code: "bad_request" });
		await expect(Watched.findOneAndDelete(bad)).rejects.toMatchObject({ code: "bad_request" });
		expect(calls).toEqual([]);
	});

	it("beforeUpdate gets the filter and update, and what it returns is sent", async () => {
		const Counter = model("update", shape, {
			hooks: { beforeUpdate: (filter, update) => ({ ...update, $inc: { n: 10 } }) },
		});
		await Counter.create([{ name: "a" }, { name: "b" }]);
		const spy = vi.fn((filter, update) => update);
		const Spied = model("update", shape, { hooks: { beforeUpdate: spy } });
		await Spied.updateOne({ name: "a" }, { $set: { name: "A" } });
		expect(spy).toHaveBeenCalledExactlyOnceWith({ name: "a" }, { $set: { name: "A" } });

		expect(await Counter.updateOne({ name: "A" }, { $set: { name: "a2" } })).toEqual({ count: 1 });
		expect(await Counter.findOne({ name: "a2" })).toMatchObject({ n: 10 });
		expect(await Counter.updateMany({}, {})).toEqual({ count: 2 });
		expect((await Counter.find({})).map((d) => d.n).sort()).toEqual([10, 20]);
		const after = await Counter.findOneAndUpdate({ name: "b" }, {}, { returnDocument: "after" });
		expect(after).toMatchObject({ name: "b", n: 20 });
	});

	it("an update the hook returns is validated, and gets the timestamp after the hook", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(T0);
		try {
			const Stamped = model("update_stamps", shape, {
				timestamps: true,
				hooks: { beforeUpdate: (filter, update) => (update.$set?.name === "bad" ? { $set: { n: "x" as never } } : update) },
			});
			const doc = await Stamped.create({ name: "a" });
			vi.setSystemTime(T1);
			// the hook returns an empty update: nothing to stamp
			const Empty = model("update_stamps", shape, { timestamps: true, hooks: { beforeUpdate: () => ({}) } });
			await Empty.updateOne({ _id: doc._id }, { $set: { n: 5 } });
			expect(await Stamped.findById(doc._id)).toEqual(doc);

			const Adds = model("update_stamps", shape, { timestamps: true, hooks: { beforeUpdate: (f, u) => ({ ...u, $inc: { n: 1 } }) } });
			await Adds.updateOne({ _id: doc._id }, { $set: { name: "b" } });
			expect(await Stamped.findById(doc._id)).toMatchObject({ name: "b", n: 1, createdAt: T0, updatedAt: T1 });

			await expect(Stamped.updateOne({ _id: doc._id }, { $set: { name: "bad" } })).rejects.toMatchObject({ issues: [{ path: "n" }] });
			// the hook can set updatedAt itself, and nothing is added
			const Own = model("update_stamps", shape, { timestamps: true, hooks: { beforeUpdate: (f, u) => ({ ...u, $set: { ...u.$set, updatedAt: T0 } }) } });
			await Own.updateOne({ _id: doc._id }, { $set: { n: 7 } });
			expect(await Stamped.findById(doc._id)).toMatchObject({ n: 7, updatedAt: T0 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("afterUpdate gets the result, the filter and the update that was sent", async () => {
		const after = vi.fn();
		const Audited = model("after_update", shape, {
			hooks: { beforeUpdate: (f, u) => ({ ...u, $inc: { n: 1 } }), afterUpdate: after },
		});
		await Audited.create({ name: "a" });
		await Audited.updateOne({ name: "a" }, { $set: { name: "b" } });
		expect(after).toHaveBeenLastCalledWith({ count: 1 }, { name: "a" }, { $set: { name: "b" }, $inc: { n: 1 } });
		await Audited.updateMany({ name: "none" }, { $set: { name: "c" } });
		expect(after).toHaveBeenLastCalledWith({ count: 0 }, { name: "none" }, expect.anything());
		const up = await Audited.updateOne({ name: "new" }, { $set: { name: "new" } }, { upsert: true });
		expect(after).toHaveBeenLastCalledWith({ count: 1, upsertedId: up.upsertedId }, { name: "new" }, expect.anything());

		const before = await Audited.findOneAndUpdate({ name: "b" }, { $set: { name: "d" } });
		expect(before).toMatchObject({ name: "b" });
		expect(after).toHaveBeenLastCalledWith({ count: 1 }, { name: "b" }, { $set: { name: "d" }, $inc: { n: 1 } });
		await Audited.findOneAndUpdate({ name: "none" }, { $set: { name: "e" } });
		expect(after).toHaveBeenLastCalledWith({ count: 0 }, { name: "none" }, expect.anything());
		expect(after).toHaveBeenCalledTimes(5);
	});

	it("findOneAndUpdate runs the hooks with a projection and array filters", async () => {
		const after = vi.fn();
		const Lists = model("fau_hooks", { name: t.string(), xs: t.array(t.int()) }, {
			hooks: { beforeUpdate: (f, u) => ({ ...u, $set: { name: "hooked" } }), afterUpdate: after },
		});
		await Lists.create({ name: "a", xs: [1, 5] });
		const got = await Lists.findOneAndUpdate({ name: "a" }, { $inc: { "xs.$[big]": 1 } } as never, { arrayFilters: [{ big: { $gte: 5 } }], projection: { name: 1, xs: 1, _id: 0 }, returnDocument: "after" });
		expect(got).toEqual({ name: "hooked", xs: [1, 6] });
		expect(after).toHaveBeenCalledExactlyOnceWith({ count: 1 }, { name: "a" }, { $inc: { "xs.$[big]": 1 }, $set: { name: "hooked" } });
	});

	it("replaceOne runs beforeReplace and afterReplace, with the timestamps after the hook", async () => {
		const after = vi.fn();
		const Swap = model("replace", shape, {
			timestamps: { createdAt: false },
			hooks: { beforeReplace: (filter, doc) => ({ ...doc, name: reverse(doc.name) }), afterReplace: after },
		});
		const doc = await Swap.create({ name: "abc" });
		const result = await Swap.replaceOne({ _id: doc._id }, { name: "xyz" });
		expect(result).toEqual({ count: 1 });
		expect(after).toHaveBeenCalledExactlyOnceWith({ count: 1 }, { _id: doc._id }, { name: "zyx" });
		expect(await Swap.findById(doc._id)).toMatchObject({ name: "zyx" });
		const invalid = model("replace", shape, { hooks: { beforeReplace: () => ({}) as never } });
		await expect(invalid.replaceOne({ _id: doc._id }, { name: "q" })).rejects.toMatchObject({ issues: [{ path: "name" }] });
	});

	it("runs the delete hooks for deleteOne, deleteMany and findOneAndDelete", async () => {
		const log: string[] = [];
		const Del = model("delete", shape, {
			hooks: {
				beforeDelete: async (filter) => {
					log.push(`before ${JSON.stringify(filter)}`);
				},
				afterDelete: (result, filter) => {
					log.push(`after ${result.deleted} ${JSON.stringify(filter)}`);
				},
			},
		});
		await Del.create([{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }]);
		expect(await Del.deleteOne({ name: "a" })).toEqual({ deleted: 1 });
		expect(await Del.deleteMany({ name: { $in: ["b", "c"] } })).toEqual({ deleted: 2 });
		expect(await Del.findOneAndDelete({ name: "d" })).toMatchObject({ name: "d" });
		expect(await Del.findOneAndDelete({ name: "d" })).toBeNull();
		expect(log).toEqual([
			'before {"name":"a"}',
			'after 1 {"name":"a"}',
			'before {"name":{"$in":["b","c"]}}',
			'after 2 {"name":{"$in":["b","c"]}}',
			'before {"name":"d"}',
			'after 1 {"name":"d"}',
			'before {"name":"d"}',
			'after 0 {"name":"d"}',
		]);
		expect(await Del.count()).toBe(0);
	});

	it("waits for async hooks, in order", async () => {
		const log: string[] = [];
		const slow = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		const Slow = model("slow", shape, {
			hooks: {
				beforeCreate: async (doc) => {
					await slow(20);
					log.push("before");
					return doc;
				},
				afterCreate: async () => {
					await slow(20);
					log.push("after");
				},
			},
		});
		await Slow.create({ name: "a" });
		log.push("done");
		expect(log).toEqual(["before", "after", "done"]);
	});

	it("an after hook that throws rejects the call, and the write stays", async () => {
		const Loud = model("loud", shape, {
			hooks: {
				afterCreate: () => {
					throw new Error("late");
				},
			},
		});
		await expect(Loud.create({ name: "a" })).rejects.toThrow("late");
		expect(await Loud.count()).toBe(1);
	});

	it("are not run for model.collection, and stay on another database", async () => {
		const hook = vi.fn((doc) => doc);
		const Watched = model("bypass", shape, { hooks: { beforeCreate: hook, beforeDelete: hook } });
		await Watched.collection.insertOne({ name: "raw", n: 0 });
		await Watched.collection.deleteMany({});
		expect(hook).not.toHaveBeenCalled();

		await Watched.bind(client.db("hooks_other")).create({ name: "a" });
		expect(hook).toHaveBeenCalledTimes(1);
	});

	it("work without any option", async () => {
		const Plain = model("none", shape, { hooks: {} });
		const doc = await Plain.create({ name: "a" });
		expect(await Plain.updateOne({ _id: doc._id }, { $set: { n: 1 } })).toEqual({ count: 1 });
		expect(await Plain.deleteOne({ _id: doc._id })).toEqual({ deleted: 1 });
	});
});
