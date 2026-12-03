// Needs a running server: `ferrite_db` listens on 127.0.0.1:7878 (install it with the script in the README).
// Run with `bun examples/indexes.ts` or `npx tsx examples/indexes.ts`. FERRITE_URL changes the server.
import { connect, DuplicateKeyError, model, schema, t, type IndexPlan } from "ferrite-db";

const Booking = model(
	"bookings",
	schema({
		room: t.string(),
		day: t.string(),
		guest: t.string().index(),
		email: t.string().lowercase().unique(),
	}).index({ room: 1, day: 1 }, { unique: true }),
);

const client = await connect(process.env.FERRITE_URL ?? "ferrite://127.0.0.1:7878/examples");

try {
	// Connecting and making a model build nothing. This says what syncIndexes would do.
	const show = (plan: IndexPlan) => `created ${plan.created.map((index) => index.fields.join("+")).join(", ") || "none"}, unchanged ${plan.unchanged.length}`;
	console.log("plan:", show(await Booking.syncIndexes({ dryRun: true })));
	console.log("applied:", show(await Booking.syncIndexes()));
	console.log("again:", show(await Booking.syncIndexes()));

	await Booking.create({ room: "A1", day: "2026-12-24", guest: "Ada", email: "ada@example.dev" });
	try {
		await Booking.create({ room: "A1", day: "2026-12-24", guest: "Bob", email: "bob@example.dev" });
	} catch (error) {
		if (!(error instanceof DuplicateKeyError)) throw error;
		console.log("refused:", error.code, error.message);
	}
} finally {
	await Booking.drop();
	await client.close();
}
