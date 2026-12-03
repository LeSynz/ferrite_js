import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, model, ValidationError, t, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

const shape = { first: t.string(), last: t.string() };
const computed = { fullName: (u: { first: string; last: string }) => `${u.first} ${u.last}` };

describe("computed", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/computed"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	it("adds the fields to every read and never stores them", async () => {
		const User = model("reads", shape, { computed });
		const ada = await User.create({ first: "Ada", last: "Lovelace" });
		expect(ada).toEqual({ _id: ada._id, first: "Ada", last: "Lovelace", fullName: "Ada Lovelace" });
		const [bob] = await User.create([{ first: "Bob", last: "Ross" }]);
		expect(bob!.fullName).toBe("Bob Ross");
		await User.insertMany([{ first: "Cy", last: "Young" }]);

		expect((await User.find({ first: "Cy" }))[0]!.fullName).toBe("Cy Young");
		expect((await User.findOne({ first: "Ada" }))!.fullName).toBe("Ada Lovelace");
		expect((await User.findById(bob!._id))!.fullName).toBe("Bob Ross");
		expect((await User.find().sort({ first: 1 }).limit(1).toArray())[0]!.fullName).toBe("Ada Lovelace");

		const before = await User.findOneAndUpdate({ first: "Ada" }, { $set: { last: "King" } });
		expect(before!.fullName).toBe("Ada Lovelace");
		const after = await User.findOneAndUpdate({ first: "Ada" }, { $set: { last: "Byron" } }, { returnDocument: "after" });
		expect(after!.fullName).toBe("Ada Byron");
		expect((await User.findOneAndDelete({ first: "Cy" }))!.fullName).toBe("Cy Young");
		expect(await User.findOneAndDelete({ first: "nobody" })).toBeNull();

		const stored = await client.db().collection("reads").find({});
		expect(stored).toHaveLength(2);
		for (const doc of stored) expect(doc).not.toHaveProperty("fullName");
	});

	it("gets the stored document, with the timestamps and the defaults", async () => {
		const seen: unknown[] = [];
		const Post = model("stored", { title: t.string(), n: t.int().default(3) }, {
			timestamps: true,
			computed: {
				age: (post) => {
					seen.push(post);
					return post.createdAt.getTime() + post.n;
				},
			},
		});
		const post = await Post.create({ title: "a" });
		expect(post.age).toBe(post.createdAt.getTime() + 3);
		expect(seen[0]).toEqual({ _id: post._id, title: "a", n: 3, createdAt: post.createdAt, updatedAt: post.updatedAt });
		expect(seen[0]).not.toHaveProperty("age");
	});

	it("takes more than one, and one does not see another", async () => {
		const Two = model("two", shape, {
			computed: { ...computed, initials: (u) => `${u.first[0]}${u.last[0]}`, seen: (u) => Object.keys(u).join() },
		});
		const doc = await Two.create({ first: "Ada", last: "Lovelace" });
		expect(doc).toMatchObject({ fullName: "Ada Lovelace", initials: "AL", seen: "first,last,_id" });
	});

	it("leaves them out of a select, and does not call the functions", async () => {
		const fn = vi.fn(computed.fullName);
		const User = model("select", shape, { computed: { fullName: fn } });
		await User.create({ first: "Ada", last: "Lovelace" });
		fn.mockClear();
		expect(await User.find().select({ first: 1, _id: 0 })).toEqual([{ first: "Ada" }]);
		expect(fn).not.toHaveBeenCalled();
	});

	it("skips them for a findOneAndUpdate with a projection", async () => {
		const fn = vi.fn(computed.fullName);
		const User = model("fau_select", shape, { computed: { fullName: fn } });
		await User.create({ first: "Ada", last: "Lovelace" });
		fn.mockClear();
		expect(await User.findOneAndUpdate({ first: "Ada" }, { $set: { last: "King" } }, { projection: { last: 1, _id: 0 }, returnDocument: "after" })).toEqual({ last: "King" });
		expect(fn).not.toHaveBeenCalled();
		expect((await User.findOneAndUpdate({ first: "Ada" }, { $set: { last: "Byron" } }, { returnDocument: "after" }))!.fullName).toBe("Ada Byron");
	});

	it("strips them from what is written back", async () => {
		const User = model("strip", shape, { computed });
		const ada = await User.create({ first: "Ada", last: "Lovelace", fullName: "made up" } as never);
		expect(ada.fullName).toBe("Ada Lovelace");
		await User.create([{ first: "Bob", last: "Ross", fullName: "x" } as never]);
		await User.insertMany([{ first: "Cy", last: "Young", fullName: "x" } as never]);

		const { _id, ...rest } = (await User.findById(ada._id))!;
		await User.replaceOne({ _id }, { ...rest, last: "Byron" });
		expect((await User.findById(_id))!.fullName).toBe("Ada Byron");

		const stored = await client.db().collection("strip").find({});
		expect(stored).toHaveLength(3);
		for (const doc of stored) expect(doc).not.toHaveProperty("fullName");
	});

	it("refuses to write one with an update", async () => {
		const User = model("update", shape, { computed });
		const ada = await User.create({ first: "Ada", last: "Lovelace" });
		await expect(User.updateOne({ _id: ada._id }, { $set: { fullName: "x" } } as never)).rejects.toBeInstanceOf(ValidationError);
	});

	it("hooks see the stored fields only", async () => {
		const docs: unknown[] = [];
		const User = model("hooks", shape, {
			computed,
			hooks: {
				beforeCreate: (doc) => {
					docs.push(doc);
					return doc;
				},
				afterCreate: (doc) => {
					docs.push(doc);
				},
				beforeReplace: (filter, doc) => {
					docs.push(doc);
					return doc;
				},
			},
		});
		const ada = await User.create({ first: "Ada", last: "Lovelace", fullName: "x" } as never);
		const { _id, ...rest } = ada;
		await User.replaceOne({ _id }, rest);
		expect(docs).toHaveLength(3);
		for (const doc of docs) expect(doc).not.toHaveProperty("fullName");
	});

	it("rejects a read when the function throws", async () => {
		const Broken = model("broken", shape, {
			computed: {
				boom: () => {
					throw new Error("no");
				},
			},
		});
		await client.db().collection("broken").insertOne({ first: "a", last: "b" });
		await expect(Broken.find()).rejects.toThrow("no");
	});

	it("is kept by bind, and a name of the schema is refused", async () => {
		const User = model("bound", shape, { computed });
		const other = User.bind(client.db("computed_other"));
		expect((await other.create({ first: "Ada", last: "Lovelace" })).fullName).toBe("Ada Lovelace");

		expect(() => model("clash", shape, { computed: { first: () => 1 } })).toThrow(/computed.*first/);
		expect(() => model("clash", shape, { computed: { _id: () => 1 } })).toThrow(/computed.*_id/);
		expect(() => model("clash", shape, { timestamps: true, computed: { createdAt: () => 1 } })).toThrow(/computed.*createdAt/);
	});
});
