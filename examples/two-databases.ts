// Needs a running server: `ferrite_db` listens on 127.0.0.1:7878 (install it with the script in the README).
// Run with `bun examples/two-databases.ts` or `npx tsx examples/two-databases.ts`. FERRITE_URL changes the server.
import { connect, model, t } from "ferrite-db";

// No database in the connection string: each database is named where it is used
const client = await connect(process.env.FERRITE_URL ?? "ferrite://127.0.0.1:7878");

const Event = model("events", {
	kind: t.string(),
	at: t.date().default(() => new Date()),
});

const staging = Event.bind(client.db("examples_staging"));
const production = Event.bind(client.db("examples_production"));

try {
	await staging.create([{ kind: "signup" }, { kind: "login" }]);
	await production.create({ kind: "signup" });

	console.log("staging:", await staging.count(), "production:", await production.count());
	console.log("databases:", (await client.listDatabases()).filter((name) => name.startsWith("examples_")));
} finally {
	await client.db("examples_staging").drop();
	await client.db("examples_production").drop();
	await client.close();
}
