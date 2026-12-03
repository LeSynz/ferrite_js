import { readFileSync } from "node:fs";
import tls from "node:tls";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connect, ConnectionError, TlsError } from "../src/index.js";
import { hasOpenssl, Pki } from "./helpers/pki.js";
import { TestServer, TOKEN } from "./helpers/server.js";

const token = `token=${encodeURIComponent(TOKEN)}`;

describe.skipIf(!hasOpenssl)("tls", () => {
	let pki: Pki;
	let server: TestServer;

	beforeAll(async () => {
		pki = new Pki();
		const { cert, key } = pki.issue("server");
		server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN, FERRITE_TLS_CERT: cert, FERRITE_TLS_KEY: key } });
	});

	afterAll(async () => {
		await server.stop();
		pki.cleanup();
	});

	test("the authority file makes the certificate good, by address and by name", async () => {
		for (const host of ["127.0.0.1", "localhost"]) {
			const client = await connect(`ferrite://${host}:${server.port}/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`);
			await client.db().collection("c").insertOne({ host });
			expect(await client.db().collection("c").count({ host })).toBe(1);
			await client.close();
		}
	});

	test("an address sets no servername, so node has nothing to warn about", async () => {
		const warnings: Error[] = [];
		const onWarning = (warning: Error) => warnings.push(warning);
		process.on("warning", onWarning);
		const client = await connect(server.uri(`/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`));
		await client.close();
		await new Promise((resolve) => setTimeout(resolve, 50));
		process.off("warning", onWarning);
		expect(warnings).toEqual([]);
	});

	test("a certificate no one vouches for is refused", async () => {
		const error = await connect(server.uri(`/shop?tls=true&${token}`)).catch((e) => e);
		expect(error).toBeInstanceOf(TlsError);
		expect(error).toBeInstanceOf(ConnectionError);
		expect(error.code).toBe("tls");
		expect(error.cause.code).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
	});

	test("tlsInsecure skips the check", async () => {
		const client = await connect(server.uri(`/shop?tls=true&tlsInsecure=true&${token}`));
		expect(await client.db().listCollections()).toBeInstanceOf(Array);
		await client.close();
	});

	test("a plain client gets an error that says to add tls=true", async () => {
		const error = await connect(server.uri(`/shop?${token}`)).catch((e) => e);
		expect(error).toBeInstanceOf(ConnectionError);
		expect(error.message).toMatch(/tls=true/);
	});

	test("a missing authority file says which file", async () => {
		const error = await connect(server.uri(`/shop?tls=true&caFile=/nowhere/ca.pem&${token}`)).catch((e) => e);
		expect(error).toBeInstanceOf(ConnectionError);
		expect(error.message).toMatch(/\/nowhere\/ca\.pem/);
	});

	test("SCRAM works over TLS", async () => {
		const admin = await connect(server.uri(`/?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`));
		await admin.createUser({ user: "boss", password: "a long password", role: "admin" });
		await admin.createUser({ user: "tlsuser", password: "a long password", grants: [{ db: "shop", role: "readWrite" }] });
		await admin.close();
		const client = await connect(server.uri(`/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}`), { user: "tlsuser", password: "a long password" });
		await client.db().collection("c").insertOne({ a: 1 });
		await client.close();
	});
});

describe.skipIf(!hasOpenssl)("tls with another certificate", () => {
	test("a certificate for another name is refused", async () => {
		const pki = new Pki();
		const { cert, key } = pki.issue("other", "DNS:db.example.com");
		const server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN, FERRITE_TLS_CERT: cert, FERRITE_TLS_KEY: key } });
		try {
			const error = await connect(server.uri(`/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`)).catch((e) => e);
			expect(error).toBeInstanceOf(TlsError);
			expect((error.cause as NodeJS.ErrnoException).code).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
			const client = await connect(server.uri(`/shop?tls=true&tlsInsecure=true&${token}`));
			await client.close();
		} finally {
			await server.stop();
			pki.cleanup();
		}
	});

	test("a self-signed certificate is its own authority", async () => {
		const pki = new Pki();
		const { cert, key } = pki.selfSigned("self");
		const server = await TestServer.start({ env: { FERRITE_TOKEN: TOKEN, FERRITE_TLS_CERT: cert, FERRITE_TLS_KEY: key } });
		try {
			const client = await connect(server.uri(`/shop?tls=true&caFile=${encodeURIComponent(cert)}&${token}`));
			await client.db().collection("c").insertOne({ a: 1 });
			await client.close();
		} finally {
			await server.stop();
			pki.cleanup();
		}
	});

	test("client certificates", async () => {
		const pki = new Pki();
		const { cert, key } = pki.issue("server");
		const good = pki.issue("good", "DNS:client", { client: true });
		const other = new Pki();
		const stranger = other.issue("stranger", "DNS:client", { client: true });
		const server = await TestServer.start({
			env: { FERRITE_TOKEN: TOKEN, FERRITE_TLS_CERT: cert, FERRITE_TLS_KEY: key, FERRITE_TLS_CLIENT_CA: pki.ca },
		});
		const base = server.uri(`/shop?tls=true&caFile=${encodeURIComponent(pki.ca)}&${token}`);
		try {
			const client = await connect(`${base}&certFile=${encodeURIComponent(good.cert)}&keyFile=${encodeURIComponent(good.key)}`);
			await client.db().collection("c").insertOne({ a: 1 });
			await client.close();

			const without = await connect(base).catch((e) => e);
			expect(without).toBeInstanceOf(ConnectionError);
			expect(without.message).toMatch(/alert certificate required/);

			const wrong = await connect(`${base}&certFile=${encodeURIComponent(stranger.cert)}&keyFile=${encodeURIComponent(stranger.key)}`).catch((e) => e);
			expect(wrong).toBeInstanceOf(ConnectionError);
			expect(wrong.message).toMatch(/alert (unknown ca|bad certificate|decrypt error)/);
		} finally {
			await server.stop();
			pki.cleanup();
			other.cleanup();
		}
	});
});

describe.skipIf(!hasOpenssl)("a server that is not ferrite", () => {
	test("TLS 1.2 only is refused", async () => {
		const pki = new Pki();
		const { cert, key } = pki.issue("old");
		const old = tls.createServer({ cert: readFileSync(cert), key: readFileSync(key), maxVersion: "TLSv1.2" }, (socket) => socket.end());
		await new Promise<void>((resolve) => old.listen(0, "127.0.0.1", resolve));
		try {
			const { port } = old.address() as AddressInfo;
			const error = await connect(`ferrite://127.0.0.1:${port}/x?tls=true&caFile=${encodeURIComponent(pki.ca)}`).catch((e) => e);
			expect(error).toBeInstanceOf(TlsError);
			expect(error.cause.code).toBe("ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION");
		} finally {
			old.close();
			pki.cleanup();
		}
	});

	test("a plain server that is asked for TLS says it may not use TLS", async () => {
		const plain = await TestServer.start();
		try {
			const error = await connect(plain.uri("/shop?tls=true&tlsInsecure=true")).catch((e) => e);
			expect(error).toBeInstanceOf(TlsError);
			expect(error.message).toMatch(/may not use TLS/);
		} finally {
			await plain.stop();
		}
	});
});
