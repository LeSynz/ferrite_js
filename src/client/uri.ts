import { ConfigError } from "./errors.js";
import type { ConnectOptions } from "./options.js";

// ferrite://[user:password@]host[:port][/database][?options], the same rules as the viewer's client
export function parseUri(text: string): ConnectOptions {
	if (!text.startsWith("ferrite://")) {
		throw new ConfigError("a connection string has to start with ferrite://");
	}
	let rest = text.slice("ferrite://".length);
	let query = "";
	const queryAt = rest.indexOf("?");
	if (queryAt >= 0) {
		query = rest.slice(queryAt + 1);
		rest = rest.slice(0, queryAt);
	}
	let authority = rest;
	let path = "";
	const slashAt = rest.indexOf("/");
	if (slashAt >= 0) {
		authority = rest.slice(0, slashAt);
		path = rest.slice(slashAt + 1);
	}
	if (path.includes("/")) {
		throw new ConfigError("the path of a connection string is one database name");
	}

	const options: ConnectOptions = {};
	const database = decode(path);
	if (database !== "") {
		options.database = database;
	}

	// a password has an @ only as %40, so the last one ends the login
	const at = authority.lastIndexOf("@");
	let hostPort = authority;
	if (at >= 0) {
		const login = authority.slice(0, at);
		hostPort = authority.slice(at + 1);
		const colon = login.indexOf(":");
		if (colon < 0) {
			throw new ConfigError("a login needs user:password");
		}
		if (colon === 0) {
			throw new ConfigError("the user is empty");
		}
		options.user = decode(login.slice(0, colon));
		options.password = decode(login.slice(colon + 1));
	}
	const { host, port } = splitHost(hostPort);
	options.host = host;
	if (port !== undefined) {
		options.port = port;
	}

	for (const pair of query.split("&")) {
		if (pair === "") {
			continue;
		}
		const equals = pair.indexOf("=");
		const key = equals < 0 ? pair : pair.slice(0, equals);
		const value = decode(equals < 0 ? "" : pair.slice(equals + 1));
		switch (key) {
			case "token":
				if (value !== "") {
					options.token = value;
				}
				break;
			case "tls":
				options.tls = flag(key, value);
				break;
			case "tlsInsecure":
				options.tlsInsecure = flag(key, value);
				break;
			case "tagFloats":
				options.tagFloats = flag(key, value);
				break;
			case "caFile":
				options.caFile = value;
				break;
			case "certFile":
				options.certFile = value;
				break;
			case "keyFile":
				options.keyFile = value;
				break;
			case "format":
				if (value !== "json" && value !== "binary") {
					throw new ConfigError("format is json or binary");
				}
				options.format = value;
				break;
			case "poolSize":
			case "pipeline":
			case "connectTimeout":
			case "timeout":
			case "keepAlive":
			case "idleTimeout":
				options[key] = whole(key, value);
				break;
			default:
				throw new ConfigError(`unknown option ${key}`);
		}
	}
	return options;
}

function flag(key: string, value: string): boolean {
	if (value === "true") {
		return true;
	}
	if (value === "false") {
		return false;
	}
	throw new ConfigError(`${key} is true or false`);
}

function whole(key: string, value: string): number {
	if (!/^\d+$/.test(value)) {
		throw new ConfigError(`${key} is a whole number`);
	}
	return Number(value);
}

// host, host:port, or [::1]:port for an IPv6 address
function splitHost(text: string): { host: string; port: number | undefined } {
	let host: string;
	let port: string | undefined;
	if (text.startsWith("[")) {
		const close = text.indexOf("]");
		if (close < 0) {
			throw new ConfigError("a [ has no ]");
		}
		host = text.slice(1, close);
		const after = text.slice(close + 1);
		if (after.startsWith(":")) {
			port = after.slice(1);
		} else if (after !== "") {
			throw new ConfigError("there is text after the ]");
		}
	} else {
		const colon = text.indexOf(":");
		host = colon < 0 ? text : text.slice(0, colon);
		port = colon < 0 ? undefined : text.slice(colon + 1);
	}
	if (host === "") {
		throw new ConfigError("the host is empty");
	}
	// an IPv6 zone is written [fe80::1%25eth0], with the % encoded
	host = decode(host);
	if (port === undefined) {
		return { host, port };
	}
	if (!/^\d+$/.test(port) || Number(port) > 65535) {
		throw new ConfigError("the port is not a number from 0 to 65535");
	}
	return { host, port: Number(port) };
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch (error) {
		throw new ConfigError("a % in the connection string needs two hex digits and valid UTF-8", { cause: error });
	}
}
