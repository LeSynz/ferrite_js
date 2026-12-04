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

	describe("nested", () => {
		const Org = model("pop_orgs", { name: t.string() }, { computed: { shout: (o) => o.name.toUpperCase() } });
		const Member = model("pop_members", { name: t.string(), org: t.objectId().ref(Org).optional(), secret: t.string().hidden().optional() });
		const Article = model("pop_articles", {
			title: t.string(),
			author: t.objectId().ref(Member),
			reviewers: t.array(t.objectId().ref(Member)),
		});
		const Comment = model("pop_comments", { text: t.string(), article: t.objectId().ref(Article) });

		async function seedNested() {
			await Promise.all([Org.drop(), Member.drop(), Article.drop(), Comment.drop()]);
			const [acme, zeta] = await Org.create([{ name: "Acme" }, { name: "Zeta" }]);
			const [ada, bob, cy] = await Member.create([
				{ name: "Ada", org: acme!._id, secret: "s1" },
				{ name: "Bob", org: zeta!._id },
				{ name: "Cy" },
			]);
			const [one, two] = await Article.create([
				{ title: "one", author: ada!._id, reviewers: [bob!._id, cy!._id, ada!._id] },
				{ title: "two", author: bob!._id, reviewers: [] },
			]);
			const [note] = await Comment.create([{ text: "hi", article: one!._id }]);
			return { acme: acme!, zeta: zeta!, ada: ada!, bob: bob!, cy: cy!, one: one!, two: two!, note: note! };
		}

		it("populates a path inside a populated document, in find, findOne and findById", async () => {
			const { acme, zeta, ada, one, two } = await seedNested();
			const found = await Article.find().sort({ title: 1 }).populate("author.org");
			expect(found.map((a) => a.author)).toEqual([
				{ _id: ada._id, name: "Ada", org: { ...acme } },
				{ _id: expect.any(ObjectId), name: "Bob", org: { ...zeta } },
			]);
			expect(found[0]!.author!.org!.shout).toBe("ACME");
			expect(found[0]!.reviewers[0]).toBeInstanceOf(ObjectId);
			const byOne = await Article.findOne({ title: "one" }, { populate: ["author.org"] });
			expect(byOne!.author!.org).toEqual(acme);
			const byId = await Article.findById(two._id, { populate: ["author.org"] });
			expect(byId!.author!.org).toEqual(zeta);
			expect((await Article.find({ title: "one" }).populate("author.org").first())!.author!.org).toEqual(acme);
			expect(one.title).toBe("one");
		});

		it("goes through arrays, and keeps the places of what is missing", async () => {
			const { acme, zeta, bob, cy } = await seedNested();
			await Org.deleteOne({ _id: zeta._id });
			const [article] = await Article.find({ title: "one" }).populate("reviewers.org");
			expect(article!.reviewers).toEqual([
				{ _id: bob._id, name: "Bob", org: null },
				{ _id: cy._id, name: "Cy" },
				expect.objectContaining({ name: "Ada", org: acme }),
			]);
			expect(article!.reviewers[1]).not.toHaveProperty("org");
		});

		it("goes three levels down, and the same path given with its parents is the same", async () => {
			const { acme, note } = await seedNested();
			const a = await Comment.find().populate("article.author.org");
			expect(a[0]).toMatchObject({ _id: note._id, article: { title: "one", author: { name: "Ada", org: { name: "Acme" } } } });
			expect(a[0]!.article!.reviewers[0]).toBeInstanceOf(ObjectId);
			const b = await Comment.find().populate("article", "article.author", "article.author.org");
			expect(b).toEqual(a);
			const c = await Comment.find().populate("article.author.org").populate("article");
			expect(c).toEqual(a);
			const d = await Comment.find().populate("article.author", "article.reviewers");
			expect(d[0]!.article!.author!.org).toBeInstanceOf(ObjectId);
			expect(d[0]!.article!.reviewers[0]).toMatchObject({ name: "Bob" });
			expect((a[0]!.article!.author!.org as unknown as { _id: ObjectId })._id).toEqual(acme._id);
		});

		it("looks each level up once", async () => {
			await seedNested();
			const members = vi.spyOn(Member, "find");
			const orgs = vi.spyOn(Org, "find");
			await Article.find().populate("author.org", "reviewers.org");
			expect(members).toHaveBeenCalledTimes(2);
			expect(orgs).toHaveBeenCalledTimes(2);
			const [{ $in }] = [orgs.mock.calls[0]![0]!._id as { $in: ObjectId[] }];
			expect($in).toHaveLength(2);
			members.mockRestore();
			orgs.mockRestore();
			const quiet = vi.spyOn(Org, "find");
			await Article.find({ title: "two" }).populate("reviewers.org");
			expect(quiet).not.toHaveBeenCalled();
			quiet.mockRestore();
		});

		it("works with select on the document in the middle, and the hidden fields stay out", async () => {
			const { ada, acme } = await seedNested();
			const [kept] = await Article.find({ title: "one" }).populate("author", { select: ["name", "org"] }).populate("author.org");
			expect(kept!.author).toEqual({ _id: ada._id, name: "Ada", org: { ...acme } });
			const [left] = await Article.find({ title: "one" }).populate("author", { select: ["name"] }).populate("author.org");
			expect(left!.author).toEqual({ _id: ada._id, name: "Ada" });
			const [plain] = await Article.find({ title: "one" }).populate("author.org");
			expect(plain!.author).not.toHaveProperty("secret");
			const [picked] = await Article.find({ title: "one" }).populate("author.org").select({ author: 1, _id: 0 });
			expect(picked).toEqual({ author: { _id: ada._id, name: "Ada", org: { ...acme } } });
			const [out] = await Article.find({ title: "one" }).select({ title: 1, _id: 0 }).populate("author.org");
			expect(out).toEqual({ title: "one" });
		});

		it("takes select for the last document of a path", async () => {
			const { acme } = await seedNested();
			const [article] = await Article.find({ title: "one" }).populate("author.org", { select: ["name"] } as never);
			expect(article!.author!.org).toEqual({ _id: acme._id, name: "Acme" });
		});

		it("is an error for a path below that is not a reference, before anything is sent", async () => {
			await seedNested();
			const articles = vi.spyOn(Article.collection, "find");
			const members = vi.spyOn(Member.collection, "find");
			for (const [path, named] of [["author.name", "author.name"], ["author.nope", "author.nope"], ["author.org.name", "author.org.name"], ["author.", "author."], ["title.org", "title"], ["author.secret", "author.secret"]] as const) {
				await expect(Article.find().populate(path as never)).rejects.toThrow(new RegExp(`populate ${named.replaceAll(".", "\\.")}: .*not a reference`));
				await expect(Article.findOne({}, { populate: [path] as never })).rejects.toThrow(/not a reference/);
				await expect(Article.findById("0123456789abcdef01234567", { populate: [path] as never })).rejects.toThrow(/not a reference/);
			}
			expect(articles).not.toHaveBeenCalled();
			expect(members).not.toHaveBeenCalled();
			articles.mockRestore();
			members.mockRestore();
		});

		it("works on a bound model", async () => {
			const { acme, ada } = await seedNested();
			const other = client.db("populate_nested_other");
			const bound = Article.bind(other);
			await bound.create({ title: "elsewhere", author: ada._id, reviewers: [] });
			const [article] = await bound.find().populate("author.org");
			expect(article!.author!.org).toEqual(acme);
			await bound.drop();
		});
	});

	describe("in findOneAndUpdate and findOneAndDelete", () => {
		it("populates the document that comes back, before or after the change", async () => {
			const { ada, bob, red, blue } = await seed();
			const after = await Post.findOneAndUpdate({ title: "one" }, { $set: { title: "uno", author: bob._id } }, { returnDocument: "after", populate: ["author", "tags"] });
			expect(after).toMatchObject({ title: "uno", author: { name: "Bob", shout: "BOB" }, tags: [red, blue] });
			expect(after!.seen).toBe("id");
			const before = await Post.findOneAndUpdate({ title: "uno" }, { $set: { author: ada._id } }, { populate: ["author"] });
			expect(before!.author).toEqual(bob);
			expect((await Post.findOne({ title: "uno" }))!.author).toEqual(ada._id);
		});

		it("gives null, and looks nothing up, when nothing matched", async () => {
			await seed();
			const spy = vi.spyOn(User, "find");
			expect(await Post.findOneAndUpdate({ title: "none" }, { $set: { title: "x" } }, { populate: ["author"] })).toBeNull();
			expect(await Post.findOneAndDelete({ title: "none" }, { populate: ["author"] })).toBeNull();
			expect(spy).not.toHaveBeenCalled();
			spy.mockRestore();
		});

		it("works with a projection, an upsert and a sort", async () => {
			const { ada } = await seed();
			const picked = await Post.findOneAndUpdate({ title: "one" }, { $set: { title: "x" } }, { returnDocument: "after", projection: { author: 1, title: 1 }, populate: ["author", "editor"] });
			expect(picked).toEqual({ _id: expect.any(ObjectId), title: "x", author: ada });
			const made = await Post.findOneAndUpdate({ title: "new" }, { $set: { author: ada._id, tags: [] } }, { upsert: true, returnDocument: "after", populate: ["author"] });
			expect(made).toMatchObject({ title: "new", author: { name: "Ada" } });
			const last = await Post.findOneAndUpdate({}, { $set: { title: "last" } }, { sort: { title: -1 }, returnDocument: "after", populate: ["author"] });
			expect(last).toMatchObject({ title: "last", author: { name: expect.any(String) } });
		});

		it("checks the paths before it writes", async () => {
			await seed();
			for (const path of ["title", "nope", "author.name"]) {
				await expect(Post.findOneAndUpdate({ title: "one" }, { $set: { title: "changed" } }, { populate: [path] as never })).rejects.toThrow(/not a reference/);
				await expect(Post.findOneAndDelete({ title: "one" }, { populate: [path] as never })).rejects.toThrow(/not a reference/);
			}
			expect(await Post.count({ title: "one" })).toBe(1);
		});

		it("populates the deleted document, and the hooks still run", async () => {
			const { ada } = await seed();
			const seen: unknown[] = [];
			const Hooked = model("pop_posts", { title: t.string(), author: t.objectId().ref(User), editor: t.objectId().ref(User).optional(), tags: t.array(t.objectId().ref(Tag)), plain: t.objectId().optional() }, {
				hooks: { afterDelete: (result) => void seen.push(result), afterUpdate: (result) => void seen.push(result) },
			});
			const deleted = await Hooked.findOneAndDelete({ title: "three" }, { populate: ["author"] });
			expect(deleted).toMatchObject({ title: "three", author: ada });
			expect(await Hooked.count({ title: "three" })).toBe(0);
			await Hooked.findOneAndUpdate({ title: "one" }, { $set: { title: "x" } }, { populate: ["tags"] });
			expect(seen).toEqual([{ deleted: 1 }, { count: 1 }]);
		});

		it("goes below a reference, and leaves hidden fields of the other model out", async () => {
			const Org = model("pop_f_orgs", { name: t.string() });
			const Member = model("pop_f_members", { name: t.string(), org: t.objectId().ref(Org), token: t.string().hidden() });
			const Item = model("pop_f_items", { title: t.string(), owner: t.objectId().ref(Member) });
			await Promise.all([Org.drop(), Member.drop(), Item.drop()]);
			const org = await Org.create({ name: "Acme" });
			const member = await Member.create({ name: "Ada", org: org._id, token: "t" });
			await Item.create([{ title: "a", owner: member._id }, { title: "b", owner: member._id }]);
			const updated = await Item.findOneAndUpdate({ title: "a" }, { $set: { title: "c" } }, { returnDocument: "after", populate: ["owner.org"] });
			expect(updated!.owner).toEqual({ _id: member._id, name: "Ada", org });
			const deleted = await Item.findOneAndDelete({ title: "b" }, { populate: ["owner.org"] });
			expect(deleted!.owner!.org).toEqual(org);
			await Promise.all([Org.drop(), Member.drop(), Item.drop()]);
		});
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
