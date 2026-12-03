import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Collection, connect, model, t, type Client, type Model } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

const shape = { name: t.string(), email: t.string(), passwordHash: t.string().hidden(), tags: t.array(t.string()).default([]) };

describe("hidden fields", () => {
	let server: TestServer;
	let client: Client;

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/hidden"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	async function seed(name: string) {
		const User = model(name, shape);
		await User.drop();
		return { User, ada: await fill(User) };
	}

	async function fill(User: Model<typeof shape, object>) {
		const ada = await User.create({ name: "Ada", email: "ada@x.dev", passwordHash: "h1", tags: ["a", "b"] });
		await User.create({ name: "Bob", email: "bob@x.dev", passwordHash: "h2" });
		return ada;
	}

	it("leaves the field out of every read, and keeps it stored", async () => {
		const { User, ada } = await seed("h_reads");
		expect(ada).toEqual({ _id: ada._id, name: "Ada", email: "ada@x.dev", tags: ["a", "b"] });
		const [bob] = await User.create([{ name: "Cy", email: "cy@x.dev", passwordHash: "h3" }]);
		expect(bob).not.toHaveProperty("passwordHash");

		for (const doc of [...(await User.find()), (await User.findOne({ name: "Ada" }))!, (await User.findById(ada._id))!, (await User.find().first())!, (await User.find().sort({ name: 1 }).limit(1).toArray())[0]!]) {
			expect(doc).not.toHaveProperty("passwordHash");
		}
		const before = await User.findOneAndUpdate({ name: "Ada" }, { $set: { email: "a@x.dev" } });
		expect(before).not.toHaveProperty("passwordHash");
		const after = await User.findOneAndUpdate({ name: "Ada" }, { $set: { email: "ada@x.dev" } }, { returnDocument: "after" });
		expect(after).not.toHaveProperty("passwordHash");
		expect(await User.findOneAndDelete({ name: "Cy" })).not.toHaveProperty("passwordHash");

		const stored = await client.db().collection("h_reads").find({}).sort({ name: 1 });
		expect(stored.map((d) => d.passwordHash)).toEqual(["h1", "h2"]);
	});

	it("keeps it off the wire, and sends the exclusion", async () => {
		const { User, ada } = await seed("h_wire");
		const find = vi.spyOn(Collection.prototype, "find");
		const get = vi.spyOn(Collection.prototype, "get");
		const update = vi.spyOn(Collection.prototype, "findOneAndUpdate");
		const remove = vi.spyOn(Collection.prototype, "findOneAndDelete");
		try {
			await User.find({ name: "Ada" });
			await User.findById(ada._id);
			await User.findOneAndUpdate({ name: "Ada" }, { $set: { name: "Ada" } });
			await User.findOneAndDelete({ name: "Bob" });
			await User.find().select({ name: 0 });
			await User.find().select({ tags: { $slice: 1 } });
			await User.find().select({ passwordHash: 1 });
			await User.find().select({ name: 1 });
			expect(find.mock.calls.map((call) => (call[1] as { projection?: object } | undefined)?.projection)).toEqual([
				{ passwordHash: 0 },
				{ passwordHash: 0, name: 0 },
				{ passwordHash: 0, tags: { $slice: 1 } },
				{ passwordHash: 1 },
				{ name: 1 },
			]);
			expect(get.mock.calls[0]![1]).toEqual({ projection: { passwordHash: 0 } });
			expect(update.mock.calls[0]![2]).toMatchObject({ projection: { passwordHash: 0 } });
			expect(remove.mock.calls[0]![1]).toMatchObject({ projection: { passwordHash: 0 } });
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("gives it back when select asks for it", async () => {
		const { User, ada } = await seed("h_select");
		expect(await User.find({ name: "Ada" }).select({ passwordHash: 1, name: 1 })).toEqual([{ _id: ada._id, name: "Ada", passwordHash: "h1" }]);
		expect(await User.find({ name: "Ada" }).select({ passwordHash: 1, _id: 0 }).first()).toEqual({ passwordHash: "h1" });
		expect(await User.find({ name: "Ada" }).select({ name: 1, _id: 0 })).toEqual([{ name: "Ada" }]);
		expect(await User.find({ name: "Ada" }).select({ name: 0, email: 0, tags: 0 })).toEqual([{ _id: ada._id }]);
		expect(await User.find({ name: "Ada" }).select({ tags: { $slice: 1 }, _id: 0, name: 0 })).toEqual([{ email: "ada@x.dev", tags: ["a"] }]);
		expect(await User.findOneAndUpdate({ name: "Ada" }, { $set: { name: "Ada" } }, { projection: { passwordHash: 1, _id: 0 } })).toEqual({ passwordHash: "h1" });
		expect(await User.findOneAndUpdate({ name: "Ada" }, { $set: { name: "Ada" } }, { projection: { name: 0, email: 0, tags: 0 }, returnDocument: "after" })).toEqual({ _id: ada._id });
	});

	it("still filters, sorts and writes it", async () => {
		const { User, ada } = await seed("h_write");
		expect((await User.find({ passwordHash: "h2" })).map((u) => u.name)).toEqual(["Bob"]);
		expect((await User.find().sort({ passwordHash: -1 })).map((u) => u.name)).toEqual(["Bob", "Ada"]);
		expect(await User.count({ passwordHash: "h1" })).toBe(1);
		expect(await User.updateOne({ _id: ada._id }, { $set: { passwordHash: "h9" } })).toEqual({ count: 1 });
		expect(await User.find({ passwordHash: "h9" })).toHaveLength(1);
		await expect(User.create({ name: "x", email: "x@x.dev" } as never)).rejects.toThrow(/passwordHash/);
		await User.replaceOne({ _id: ada._id }, { name: "Ada", email: "ada@x.dev", passwordHash: "h10" });
		expect((await User.find({ passwordHash: "h10" })).map((u) => u.name)).toEqual(["Ada"]);
	});

	it("shows it to the hooks", async () => {
		const seen: unknown[] = [];
		const User = model("h_hooks", shape, {
			hooks: {
				beforeCreate: (doc) => ({ ...doc, passwordHash: `hash:${doc.passwordHash}` }),
				afterCreate: (doc) => void seen.push(doc.passwordHash),
			},
		});
		await User.drop();
		const ada = await User.create({ name: "Ada", email: "a@x.dev", passwordHash: "secret" });
		expect(ada).not.toHaveProperty("passwordHash");
		expect(seen).toEqual(["hash:secret"]);
		expect((await User.find({ name: "Ada" }).select({ passwordHash: 1 }))[0]!.passwordHash).toBe("hash:secret");
		await User.insertMany([{ name: "Bob", email: "b@x.dev", passwordHash: "s2" }]);
		expect(seen).toEqual(["hash:secret", "hash:s2"]);
	});

	it("does not give it to computed fields", async () => {
		const seen: string[][] = [];
		const User = model("h_computed", shape, {
			computed: {
				keys: (u) => {
					seen.push(Object.keys(u));
					return Object.keys(u).length;
				},
			},
		});
		await User.drop();
		await User.create({ name: "Ada", email: "ada@x.dev", passwordHash: "h1", tags: ["a", "b"] });
		await User.create({ name: "Bob", email: "bob@x.dev", passwordHash: "h2" });
		const docs = await User.find().sort({ name: 1 });
		expect(docs.map((d) => d.keys)).toEqual([4, 4]);
		for (const keys of seen) expect(keys).not.toContain("passwordHash");
		expect(docs[0]).not.toHaveProperty("passwordHash");
	});

	it("applies to the referenced model in populate", async () => {
		const Author = model("h_authors", { name: t.string(), token: t.string().hidden() });
		const Post = model("h_posts", { title: t.string(), author: t.objectId().ref(Author), secret: t.string().hidden().optional() });
		await Promise.all([Author.drop(), Post.drop()]);
		const ada = await Author.create({ name: "Ada", token: "tk" });
		await Post.create({ title: "one", author: ada._id, secret: "s" });
		const [post] = await Post.find().populate("author");
		expect(post!.author).toEqual({ _id: ada._id, name: "Ada" });
		expect(post).not.toHaveProperty("secret");
		const [named] = await Post.find().populate("author", { select: ["name"] });
		expect(named!.author).toEqual({ _id: ada._id, name: "Ada" });
		const [picked] = await Post.find().select({ title: 1 }).populate("author");
		expect(picked).toEqual({ _id: post!._id, title: "one" });
		const found = await Post.findOne({}, { populate: ["author"] });
		expect(found!.author).toEqual({ _id: ada._id, name: "Ada" });
	});

	it("works with timestamps and a model with no hidden field is unchanged", async () => {
		const Stamped = model("h_stamped", shape, { timestamps: true });
		await Stamped.drop();
		const doc = await Stamped.create({ name: "Ada", email: "a@x.dev", passwordHash: "h" });
		expect(Object.keys(doc).sort()).toEqual(["_id", "createdAt", "email", "name", "tags", "updatedAt"]);
		const Plain = model("h_plain", { name: t.string() });
		const find = vi.spyOn(Collection.prototype, "find");
		try {
			await Plain.find();
			expect(find.mock.calls[0]![1]).toEqual({});
		} finally {
			vi.restoreAllMocks();
		}
	});
});
