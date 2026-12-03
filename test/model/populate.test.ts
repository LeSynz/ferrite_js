import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, model, NotConnectedError, ObjectId, t, type Client } from "../../src/index.js";
import { TestServer } from "../helpers/server.js";

// before any connect() in this file, so the referenced model has no client to use
describe("populate without a connection", () => {
	it("says so when the referenced model has none", async () => {
		const server = await TestServer.start();
		const quiet = await connect(server.uri("/populate_quiet"), { setDefault: false });
		const Lonely = model("pop_users", { name: t.string() });
		const Linked = model("pop_linked", { owner: t.objectId().ref(Lonely) }, { db: quiet });
		await Linked.create({ owner: new ObjectId("0123456789abcdef01234567") });
		const error = await Linked.find().populate("owner").toArray().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NotConnectedError);
		expect((error as Error).message).toMatch(/populate owner: .*pop_users.*not connected/);
		expect((await Linked.find())[0]!.owner).toBeInstanceOf(ObjectId);
		await quiet.close();
		await server.stop();
	});
});

describe("populate", () => {
	let server: TestServer;
	let client: Client;

	const User = model("pop_users", { name: t.string() }, { computed: { shout: (u) => u.name.toUpperCase() } });
	const Tag = model("pop_tags", { label: t.string() });
	const Post = model(
		"pop_posts",
		{
			title: t.string(),
			author: t.objectId().ref(User),
			editor: t.objectId().ref(User).optional(),
			tags: t.array(t.objectId().ref(Tag)),
			plain: t.objectId().optional(),
		},
		{ computed: { seen: (p) => (p.author instanceof ObjectId ? "id" : "doc") } },
	);

	beforeAll(async () => {
		server = await TestServer.start();
		client = await connect(server.uri("/populate"));
	});

	afterAll(async () => {
		await client.close();
		await server.stop();
	});

	async function seed() {
		await Promise.all([User.drop(), Tag.drop(), Post.drop()]);
		const [ada, bob] = await User.create([{ name: "Ada" }, { name: "Bob" }]);
		const [red, blue] = await Tag.create([{ label: "red" }, { label: "blue" }]);
		const posts = await Post.create([
			{ title: "one", author: ada!._id, tags: [red!._id, blue!._id] },
			{ title: "two", author: bob!._id, editor: ada!._id, tags: [] },
			{ title: "three", author: ada!._id, tags: [blue!._id] },
		]);
		return { ada: ada!, bob: bob!, red: red!, blue: blue!, posts };
	}

	it("replaces the id by the document, in find, findOne and findById", async () => {
		const { ada, bob, red, blue, posts } = await seed();
		const found = await Post.find().sort({ title: 1 }).populate("author");
		expect(found.map((p) => p.author)).toEqual([ada, ada, bob].map((u) => ({ ...u })));
		expect(found[0]!.title).toBe("one");
		expect(found[0]!.author!.shout).toBe("ADA");

		const one = await Post.findOne({ title: "two" }, { populate: ["author", "editor"] });
		expect(one).toMatchObject({ author: { name: "Bob" }, editor: { name: "Ada" } });
		const byId = await Post.findById(posts[0]!._id, { populate: ["tags"] });
		expect(byId!.tags).toEqual([red, blue]);
		expect(await Post.findById(new ObjectId("0123456789abcdef01234567"), { populate: ["tags"] })).toBeNull();
		expect(await Post.findOne({ title: "none" }, { populate: ["author"] })).toBeNull();
		expect((await Post.find().populate("author").first())!.author).toBeInstanceOf(Object);
		expect((await Post.find({ title: "one" }).populate("author").first())!.author).toEqual(ada);
		expect(await Post.find({ title: "none" }).populate("author")).toEqual([]);
	});

	it("leaves the other paths alone", async () => {
		const { ada } = await seed();
		const [post] = await Post.find({ title: "two" }).populate("author");
		expect(post!.editor).toEqual(ada._id);
		expect(post!.editor).toBeInstanceOf(ObjectId);
		expect(post!.tags).toEqual([]);
		const plain = await Post.find({ title: "one" }).populate("author", "author").populate("tags");
		expect(plain[0]!.author).toEqual(ada);
		expect(plain[0]!.tags.map((tag) => tag!.label)).toEqual(["red", "blue"]);
		expect(plain[0]!).not.toHaveProperty("editor");
	});

	it("gives null for a missing document, and keeps the places in an array", async () => {
		const { ada, red, blue } = await seed();
		await Tag.deleteOne({ _id: red._id });
		await User.deleteOne({ _id: ada._id });
		const [one] = await Post.find({ title: "one" }).populate("author", "tags");
		expect(one!.author).toBeNull();
		expect(one!.tags).toEqual([null, blue]);
		const [two] = await Post.find({ title: "two" }).populate("editor");
		expect(two!.editor).toBeNull();
	});

	it("leaves null and absent values, and reads nothing for them", async () => {
		const Loose = model("pop_loose", { a: t.objectId().ref(User).optional(), b: t.objectId().ref(User).nullable() });
		const [row] = await Loose.create([{ b: null }]);
		const spy = vi.spyOn(User, "find");
		const [read] = await Loose.find({ _id: row!._id }).populate("a", "b");
		expect(read).toEqual({ _id: row!._id, b: null });
		expect(read).not.toHaveProperty("a");
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it("looks each document up once", async () => {
		await seed();
		const spy = vi.spyOn(User, "find");
		await Post.find().populate("author");
		expect(spy).toHaveBeenCalledTimes(1);
		const [{ $in }] = [spy.mock.calls[0]![0]!._id as { $in: ObjectId[] }];
		expect($in).toHaveLength(2);
		spy.mockRestore();
	});

	it("applies the computed fields of the referenced model, and the parent's see the id", async () => {
		await seed();
		const [post] = await Post.find({ title: "one" }).populate("author");
		expect(post!.author!.shout).toBe("ADA");
		expect(post!.seen).toBe("id");
		expect(await Post.findOne({ title: "one" }, { populate: ["author"] })).toMatchObject({ seen: "id", author: { shout: "ADA" } });
		expect(await Post.findById((await Post.findOne())!._id, { populate: ["author"] })).toMatchObject({ seen: "id" });
	});

	it("works with select, in either order, and a path that was left out stays out", async () => {
		const { ada } = await seed();
		const a = await Post.find({ title: "one" }).populate("author").select({ author: 1, title: 1, _id: 0 });
		expect(a).toEqual([{ title: "one", author: { ...ada } }]);
		const b = await Post.find({ title: "one" }).select({ author: 1, _id: 0 }).populate("author");
		expect(b).toEqual([{ author: { ...ada } }]);
		const c = await Post.find({ title: "one" }).select({ title: 1, _id: 0 }).populate("author");
		expect(c).toEqual([{ title: "one" }]);
		const d = await Post.find({ title: "one" }).select({ tags: 0 }).populate("author");
		expect(d[0]).toMatchObject({ title: "one", author: { name: "Ada" } });
		expect(d[0]).not.toHaveProperty("seen");
	});

	it("limits the fields of the referenced model with select, as a list or a projection", async () => {
		const Account = model("pop_accounts", { name: t.string(), email: t.string(), passwordHash: t.string() }, { computed: { shout: (a) => a.name.toUpperCase() } });
		const Note = model("pop_notes", { text: t.string(), author: t.objectId().ref(Account), others: t.array(t.objectId().ref(Account)) });
		await Promise.all([Account.drop(), Note.drop()]);
		const [ada, bob] = await Account.create([
			{ name: "Ada", email: "a@x.dev", passwordHash: "secret1" },
			{ name: "Bob", email: "b@x.dev", passwordHash: "secret2" },
		]);
		await Note.create({ text: "hi", author: ada!._id, others: [bob!._id, ada!._id] });

		const [listed] = await Note.find().populate("author", { select: ["name", "email"] });
		expect(listed!.author).toEqual({ _id: ada!._id, name: "Ada", email: "a@x.dev" });
		const [hidden] = await Note.find().populate("author", { select: { passwordHash: 0 } });
		expect(hidden!.author).toEqual({ _id: ada!._id, name: "Ada", email: "a@x.dev" });
		const [kept] = await Note.find().populate("author", { select: { name: 1 } });
		expect(kept!.author).toEqual({ _id: ada!._id, name: "Ada" });
		const [many] = await Note.find().populate("others", { select: ["name"] }).populate("author");
		expect(many!.others).toEqual([{ _id: bob!._id, name: "Bob" }, { _id: ada!._id, name: "Ada" }]);
		expect(many!.author).toHaveProperty("passwordHash", "secret1");
		expect(many!.author).toHaveProperty("shout", "ADA");

		const spy = vi.spyOn(Account, "find");
		await Note.find().populate("author", { select: ["name"] });
		expect(spy).toHaveBeenCalledTimes(1);
		spy.mockRestore();
		const [last] = await Note.find().populate("author").populate("author", { select: ["name"] });
		expect(last!.author).toEqual({ _id: ada!._id, name: "Ada" });
		const [later] = await Note.find().populate("author", { select: ["name"] }).select({ author: 1, text: 1 });
		expect(later).toEqual({ _id: expect.any(ObjectId), text: "hi", author: { _id: ada!._id, name: "Ada" } });
		await Promise.all([Account.drop(), Note.drop()]);
	});

	it("refuses a select that leaves out _id, since the join needs it", async () => {
		await seed();
		await expect(Post.find().populate("author", { select: { _id: 0, name: 1 } }).toArray()).rejects.toThrow(/populate author: .*_id/);
	});

	it("works with sort, skip, limit and count", async () => {
		await seed();
		const query = Post.find().sort({ title: -1 }).skip(1).limit(1).populate("author");
		expect((await query).map((p) => p.title)).toEqual(["three"]);
		expect(await query.count()).toBe(3);
	});

	it("is an error for a path that is not a reference, before anything is sent", async () => {
		await seed();
		const spy = vi.spyOn(Post.collection, "find");
		for (const path of ["title", "plain", "nope", "_id", "constructor", "author.name"]) {
			await expect(Post.find().populate(path as never)).rejects.toThrow(new RegExp(`populate ${path}: .*not a reference`));
			await expect(Post.findOne({}, { populate: [path] as never })).rejects.toThrow(/not a reference/);
			await expect(Post.findById("0123456789abcdef01234567", { populate: [path] as never })).rejects.toThrow(/not a reference/);
		}
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it("refuses ref() without a model", () => {
		expect(() => t.objectId().ref(undefined as never)).toThrow(/needs a model/);
	});

	it("keeps the reference on optional, nullable and default, and it still validates as an id", async () => {
		const field = t.objectId().ref(User);
		expect(() => field.parse("not an id")).toThrow();
		const id = new ObjectId("0123456789abcdef01234567");
		expect(field.nullable().optional().parse(id)).toEqual(id);
		await expect(Post.create({ title: "x", author: "nope" as never, tags: [] })).rejects.toThrow(/ObjectId/);
	});

	it("works on a bound model, and the reference keeps its own database", async () => {
		const { ada } = await seed();
		const other = client.db("populate_other");
		const bound = Post.bind(other);
		await bound.create({ title: "elsewhere", author: ada._id, tags: [] });
		const [post] = await bound.find().populate("author");
		expect(post!.author).toEqual(ada);
		await bound.drop();
	});
});
