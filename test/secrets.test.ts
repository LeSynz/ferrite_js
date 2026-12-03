import util from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connect, ConfigError, model, t, type Client } from "../src/index.js";
import { resolveOptions } from "../src/client/options.js";
import { TestServer, TOKEN } from "./helpers/server.js";

const password = "a distinctive password 7f3a";
const token = TOKEN;

// everything a person could print of a value
function printed(value: unknown): string {
	let json = "";
	try {
		json = JSON.stringify(value) ?? "";
	} catch {
		json = "(not JSON)";
	}
	return [util.inspect(value, { depth: null, showHidden: false }), json, String(value)].join("\n");
}

function chain(error: unknown): string {
	const out: string[] = [];
	for (let e = error; e instanceof Error; e = e.cause) {
		out.push(e.message, printed(e));
	}
	return out.join("\n");
}

describe("credentials", () => {
	let server: TestServer;
	let admin: Client;

	beforeAll(async () => {
		server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN } });
		admin = await connect(server.uri(`/?token=${encodeURIComponent(token)}`));
		await admin.createUser({ user: "boss", password: "the boss password", role: "admin" });
		await admin.createUser({ user: "carol", password, grants: [{ db: "shop", role: "readWrite" }] });
	});

	afterAll(async () => {
		await admin.close();
		await server.stop();
	});

	test("a password stays out of util.inspect and JSON.stringify of the client, a model and the settings", async () => {
		const client = await connect(server.uri("/shop"), { user: "carol", password, setDefault: false });
		const Thing = model("things", { n: t.int() }, { db: client });
		await Thing.count();
		for (const value of [client, Thing, client.db(), client.db().collection("c"), resolveOptions(server.uri("/shop"), { user: "carol", password })]) {
			expect(printed(value)).not.toContain(password);
		}
		expect(JSON.stringify(client)).toContain("[redacted]");
		expect(util.inspect(client, { depth: null })).toContain("[redacted]");
		await client.close();
	});

	test("a token stays out too", async () => {
		const client = await connect(server.uri("/shop"), { token, setDefault: false });
		const Thing = model("things", { n: t.int() }, { db: client });
		await Thing.count();
		for (const value of [client, Thing, resolveOptions({ token })]) {
			expect(printed(value)).not.toContain(token);
		}
		await client.close();
	});

	test("the settings still work", () => {
		const settings = resolveOptions({ user: "carol", password, token: undefined });
		expect(settings.auth).toMatchObject({ kind: "password", user: "carol", password });
		expect(resolveOptions({ token }).auth).toMatchObject({ kind: "token", token });
	});

	test("a failed login says nothing of the password or the token", async () => {
		const wrong = "not the password 91c2";
		const errors = [
			await connect(server.uri("/shop"), { user: "carol", password: wrong }).catch((e) => e),
			await connect(server.uri("/shop"), { user: "nobody", password: wrong }).catch((e) => e),
			await connect(server.uri("/shop"), { token: "a wrong token with 91c2 in it" }).catch((e) => e),
		];
		for (const error of errors) {
			expect(error.code).toBe("unauthorized");
			const text = chain(error);
			expect(text).not.toContain(wrong);
			expect(text).not.toContain("91c2");
		}
	});

	test("so do the errors of a bad configuration", async () => {
		const secrets = ["s3cretpw", TOKEN];
		const bad = [
			() => resolveOptions({ user: "u", password: secrets[0]!, token: secrets[1]! }),
			() => resolveOptions(`ferrite://u:${secrets[0]}@h/?token=${encodeURIComponent(secrets[1]!)}`),
			() => resolveOptions(`ferrite://u:${secrets[0]}@h/?nope=1`),
			() => resolveOptions(`ferrite://u:${secrets[0]}@h:notaport/`),
			() => resolveOptions(`ferrite://u:${secrets[0]}%zz@h/`),
			() => resolveOptions({ password: secrets[0]! }),
			() => resolveOptions({ token: secrets[1]!, tlsInsecure: true }),
		];
		for (const make of bad) {
			let error: unknown;
			try {
				make();
			} catch (e) {
				error = e;
			}
			expect(error).toBeInstanceOf(ConfigError);
			const text = chain(error);
			for (const secret of secrets) {
				expect(text).not.toContain(secret);
			}
		}
	});
});
