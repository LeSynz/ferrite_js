import { ConfigError } from "./errors.js";
import { parseUri } from "./uri.js";

export const DEFAULT_PORT = 7878;

// the longest request line the server takes, with its newline
export const MAX_REQUEST = 16 << 20;

// times are in milliseconds, and 0 means no limit
export interface ConnectOptions {
	host?: string | undefined;
	port?: number | undefined;
	user?: string | undefined;
	password?: string | undefined;
	token?: string | undefined;
	database?: string | undefined;
	tls?: boolean | undefined;
	tlsInsecure?: boolean | undefined;
	caFile?: string | undefined;
	certFile?: string | undefined;
	keyFile?: string | undefined;
	format?: "json" | "binary" | undefined;
	// connections in the pool, opened when they are needed
	poolSize?: number | undefined;
	// requests on the wire at once on one connection
	pipeline?: number | undefined;
	connectTimeout?: number | undefined;
	// per request, from the call to the reply
	timeout?: number | undefined;
	// TCP keepalive: probes start after a connection was quiet this long, so a peer that vanished is noticed
	keepAlive?: number | undefined;
	// a connection with nothing to do for this long is closed (the server drops one after 60 s)
	idleTimeout?: number | undefined;
	// floats come back as Float instances, so that an update of a read value keeps Int and Float apart
	tagFloats?: boolean | undefined;
	// the longest reply line the client reads, in bytes
	maxLine?: number | undefined;
	// the first client made by connect() is the one models use when they have no `db`. false leaves that out
	setDefault?: boolean | undefined;
}

export type Auth =
	| { kind: "none" }
	| { kind: "password"; user: string; password: string }
	| { kind: "token"; token: string };

// The secret is not enumerable, and what is printed of it says nothing: util.inspect, JSON.stringify
// and a spread of a client or its settings never show a password or token.
function sealed<A extends Auth>(auth: A): A {
	const out = {} as A;
	for (const [key, value] of Object.entries(auth)) {
		Object.defineProperty(out, key, { value, enumerable: key === "kind" });
	}
	Object.defineProperty(out, "toJSON", { value: () => "[redacted]" });
	Object.defineProperty(out, Symbol.for("nodejs.util.inspect.custom"), { value: () => "[redacted]" });
	return out;
}

export interface Settings {
	host: string;
	port: number;
	auth: Auth;
	database: string | undefined;
	tls: boolean;
	tlsInsecure: boolean;
	caFile: string | undefined;
	certFile: string | undefined;
	keyFile: string | undefined;
	format: "json" | "binary";
	poolSize: number;
	pipeline: number;
	connectTimeout: number;
	timeout: number;
	keepAlive: number;
	idleTimeout: number;
	tagFloats: boolean;
	maxLine: number;
	setDefault: boolean;
}

export function resolveOptions(uriOrOptions: string | ConnectOptions, extra?: ConnectOptions): Settings {
	const base = typeof uriOrOptions === "string" ? parseUri(uriOrOptions) : uriOrOptions;
	// an undefined in `extra` leaves what the string said
	const o: ConnectOptions = { ...base };
	for (const [key, value] of Object.entries(extra ?? {})) {
		if (value !== undefined) {
			(o as Record<string, unknown>)[key] = value;
		}
	}

	let auth: Auth = { kind: "none" };
	// an empty token is none, as a variable that is set to nothing in `?token=${TOKEN}`
	if (o.token) {
		if (o.user !== undefined || o.password !== undefined) {
			throw new ConfigError("use either a user and password or a token");
		}
		auth = sealed({ kind: "token", token: o.token });
	} else if (o.user !== undefined || o.password !== undefined) {
		if (!o.user || o.password === undefined) {
			throw new ConfigError("a login needs a user and a password");
		}
		auth = sealed({ kind: "password", user: o.user, password: o.password });
	}

	const tls = o.tls ?? false;
	if ((o.certFile === undefined) !== (o.keyFile === undefined)) {
		throw new ConfigError("certFile and keyFile go together");
	}
	if (!tls && (o.caFile !== undefined || o.tlsInsecure || o.certFile !== undefined)) {
		throw new ConfigError("the tls options need tls=true");
	}

	return {
		host: o.host ?? "127.0.0.1",
		port: count("port", o.port, DEFAULT_PORT, 0, 65535),
		auth,
		database: o.database || undefined,
		tls,
		tlsInsecure: o.tlsInsecure ?? false,
		caFile: o.caFile,
		certFile: o.certFile,
		keyFile: o.keyFile,
		format: o.format ?? "json",
		poolSize: count("poolSize", o.poolSize, 4, 1, 256),
		pipeline: count("pipeline", o.pipeline, 8, 1, 1024),
		connectTimeout: count("connectTimeout", o.connectTimeout, 10_000, 0),
		timeout: count("timeout", o.timeout, 30_000, 0),
		keepAlive: count("keepAlive", o.keepAlive, 10_000, 0),
		idleTimeout: count("idleTimeout", o.idleTimeout, 30_000, 0),
		tagFloats: o.tagFloats ?? false,
		maxLine: count("maxLine", o.maxLine, 128 << 20, 1),
		setDefault: o.setDefault ?? true,
	};
}

function count(name: string, value: number | undefined, fallback: number, min: number, max = Infinity): number {
	if (value === undefined) {
		return fallback;
	}
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new ConfigError(`${name} has to be a whole number${max === Infinity ? ` of at least ${min}` : ` from ${min} to ${max}`}`);
	}
	return value;
}
