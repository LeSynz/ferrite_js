// Needs a running server: `ferrite_db` listens on 127.0.0.1:7878 (install it with the script in the README).
// Run with `bun examples/quickstart.ts` or `npx tsx examples/quickstart.ts`. FERRITE_URL changes the server.
import { connect, model, t, type Infer } from "ferrite-db";

const User = model("users", {
	name: t.string().trim(),
	email: t.string().lowercase().unique(),
	age: t.int().optional(),
	score: t.float().default(0),
	tags: t.array(t.string()),
	createdAt: t.date().default(() => new Date()),
});
type User = Infer<typeof User>;

const client = await connect(process.env.FERRITE_URL ?? "ferrite://127.0.0.1:7878/examples");

try {
	await User.create([
		{ name: " Ada ", email: "ADA@example.dev", age: 36, tags: ["admin"] },
		{ name: "Bob", email: "bob@example.dev", age: 17, tags: [] },
		{ name: "Cy", email: "cy@example.dev", age: 52, tags: ["staff"] },
	]);

	const adults: User[] = await User.find({ age: { $gt: 18 } }).sort({ name: 1 }).limit(10);
	console.log(adults.map((user) => `${user.name} (${user.age})`));

	await User.updateOne({ email: "ada@example.dev" }, { $inc: { score: 1.5 }, $push: { tags: "founder" } });
	const ada = await User.findOne({ email: "ada@example.dev" });
	console.log(ada?.name, ada?.score, ada?.tags);

	const names = await User.find({}).sort({ age: -1 }).select({ name: 1, age: 1 });
	console.log(names.map((user) => `${user.name}: ${user.age}`));

	console.log("count:", await User.count());
} finally {
	await User.drop();
	await client.close();
}
