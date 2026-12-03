import { describe, expect, test } from "vitest";
import { ConfigError } from "../src/client/errors.js";
import { resolveOptions } from "../src/client/options.js";
import { parseUri } from "../src/client/uri.js";

function fails(text: string, message?: RegExp): void {
	expect(() => resolveOptions(text), text).toThrow(message ?? ConfigError);
	expect(() => resolveOptions(text), text).toThrow(ConfigError);
}

describe("connection string", () => {
	test("a host alone gets the defaults", () => {
		const s = resolveOptions("ferrite://localhost");
		expect(s).toMatchObject({ host: "localhost", port: 7878, auth: { kind: "none" }, tls: false, format: "json", database: undefined });
		expect(resolveOptions("ferrite://localhost/")).toEqual(s);
		expect(resolveOptions("ferrite://localhost/?")).toEqual(s);
	});

	test("port and IPv6", () => {
		expect(resolveOptions("ferrite://db.example.com:9000").port).toBe(9000);
		expect(resolveOptions("ferrite://[::1]:9000/")).toMatchObject({ host: "::1", port: 9000 });
		expect(resolveOptions("ferrite://[::1]")).toMatchObject({ host: "::1", port: 7878 });
		fails("ferrite://host:abc");
		fails("ferrite://host:70000");
		fails("ferrite://host:");
		fails("ferrite://[::1");
		fails("ferrite://[::1]x");
		fails("ferrite://");
		fails("ferrite://:7878");
	});

	test("the path is the database", () => {
		expect(resolveOptions("ferrite://h/shop").database).toBe("shop");
		expect(resolveOptions("ferrite://h/sh%6Fp?tls=false").database).toBe("shop");
		fails("ferrite://h/a/b");
	});

	test("a login is percent decoded, and its last @ ends it", () => {
		const s = resolveOptions("ferrite://alice:p%40ss%3Aword%2F1%20x@host:9/db");
		expect(s.auth).toMatchObject({ kind: "password", user: "alice", password: "p@ss:word/1 x" });
		expect(s).toMatchObject({ host: "host", port: 9, database: "db" });
		expect(resolveOptions("ferrite://u:a@b@host").auth).toMatchObject({ kind: "password", user: "u", password: "a@b" });
		expect(resolveOptions("ferrite://u:p%C3%A9@host").auth).toMatchObject({ kind: "password", user: "u", password: "pé" });
		expect(resolveOptions("ferrite://u:@host").auth).toMatchObject({ kind: "password", user: "u", password: "" });
		fails("ferrite://alice@host");
		fails("ferrite://:pw@host");
		fails("ferrite://u:%zz@host");
		fails("ferrite://u:%C3@host");
	});

	test("token, and not both token and login", () => {
		expect(resolveOptions("ferrite://h/?token=a%20b").auth).toMatchObject({ kind: "token", token: "a b" });
		fails("ferrite://u:p@h/?token=x");
	});

	test("an empty token is no token, so a login or no login at all still works", () => {
		expect(resolveOptions("ferrite://h/?token=").auth).toEqual({ kind: "none" });
		expect(resolveOptions("ferrite://h/?token").auth).toEqual({ kind: "none" });
		expect(resolveOptions("ferrite://u:p@h/?token=").auth).toMatchObject({ kind: "password", user: "u", password: "p" });
		expect(resolveOptions("ferrite://h/?tls=true&token=&tlsInsecure=true").auth).toEqual({ kind: "none" });
		expect(resolveOptions({ host: "h", token: "" }).auth).toEqual({ kind: "none" });
		expect(resolveOptions("ferrite://h").auth).toEqual({ kind: "none" });
		expect(parseUri("ferrite://h/?token=")).toEqual({ host: "h" });
	});

	test("the host is percent decoded, so an IPv6 zone is usable", () => {
		expect(resolveOptions("ferrite://[fe80::1%25eth0]:9000/db")).toMatchObject({ host: "fe80::1%eth0", port: 9000, database: "db" });
		expect(resolveOptions("ferrite://[fe80::1%25eth0]").host).toBe("fe80::1%eth0");
		expect(resolveOptions("ferrite://[::1]").host).toBe("::1");
		expect(resolveOptions("ferrite://db%2Eexample.com:1").host).toBe("db.example.com");
		fails("ferrite://[fe80::1%zz]");
	});

	test("the tls options", () => {
		const s = resolveOptions("ferrite://h/db?tls=true&caFile=%2Ftmp%2Fca.pem&certFile=/c.pem&keyFile=/k.pem&tlsInsecure=true");
		expect(s).toMatchObject({ tls: true, caFile: "/tmp/ca.pem", certFile: "/c.pem", keyFile: "/k.pem", tlsInsecure: true });
		fails("ferrite://h/?caFile=/ca.pem");
		fails("ferrite://h/?tlsInsecure=true");
		fails("ferrite://h/?tls=true&certFile=/c.pem");
		fails("ferrite://h/?tls=true&keyFile=/k.pem");
		fails("ferrite://h/?tls=yes");
		expect(resolveOptions("ferrite://h/?tls=false").tls).toBe(false);
	});

	test("format", () => {
		expect(resolveOptions("ferrite://h/?format=json").format).toBe("json");
		expect(resolveOptions("ferrite://h/?format=binary").format).toBe("binary");
		fails("ferrite://h/?format=bson");
	});

	test("the options of this client", () => {
		const s = resolveOptions("ferrite://h/?poolSize=8&pipeline=16&connectTimeout=500&timeout=2000&idleTimeout=0&tagFloats=true");
		expect(s).toMatchObject({ poolSize: 8, pipeline: 16, connectTimeout: 500, timeout: 2000, idleTimeout: 0, tagFloats: true });
		fails("ferrite://h/?poolSize=0");
		fails("ferrite://h/?poolSize=-1");
		fails("ferrite://h/?poolSize=two");
		fails("ferrite://h/?pipeline=0");
	});

	test("a request times out after 30 s and the socket has keepalive, unless told otherwise", () => {
		expect(resolveOptions("ferrite://h/")).toMatchObject({ timeout: 30_000, keepAlive: 10_000, connectTimeout: 10_000 });
		expect(resolveOptions("ferrite://h/?timeout=0&keepAlive=0")).toMatchObject({ timeout: 0, keepAlive: 0 });
		expect(resolveOptions("ferrite://h/?keepAlive=500").keepAlive).toBe(500);
		expect(resolveOptions("ferrite://h/", { timeout: 0 }).timeout).toBe(0);
		fails("ferrite://h/?keepAlive=soon");
	});

	test("an unknown option, or not a ferrite string", () => {
		fails("ferrite://h/?nope=1", /unknown option nope/);
		fails("mongodb://h");
		fails("localhost:7878");
	});

	test("an options object, and extra options that win", () => {
		expect(resolveOptions({ host: "h", port: 1, user: "u", password: "p", database: "d" })).toMatchObject({
			host: "h",
			port: 1,
			auth: { kind: "password", user: "u", password: "p" },
			database: "d",
		});
		const s = resolveOptions("ferrite://h:1/one?poolSize=2", { port: 5, database: "two", poolSize: undefined });
		expect(s).toMatchObject({ host: "h", port: 5, database: "two", poolSize: 2 });
		expect(() => resolveOptions({ user: "u" })).toThrow(ConfigError);
		expect(() => resolveOptions({ token: "t", user: "u", password: "p" })).toThrow(ConfigError);
		expect(() => resolveOptions({ caFile: "/x" })).toThrow(ConfigError);
		expect(() => resolveOptions({ pipeline: 1.5 })).toThrow(ConfigError);
	});

	test("the parser alone keeps what the string said", () => {
		expect(parseUri("ferrite://u:p@h:3/d?tls=true")).toEqual({ host: "h", port: 3, user: "u", password: "p", database: "d", tls: true });
	});
});
