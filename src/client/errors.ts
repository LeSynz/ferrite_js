const BRAND = Symbol.for("ferrite-db.error");

// True for an error of this package, also one made by another copy of it (the ESM and the CommonJS
// build), where instanceof is false
export function isFerriteError(error: unknown): error is FerriteError {
	return error instanceof Error && (error as unknown as Record<symbol, unknown>)[BRAND] === true;
}

export class FerriteError extends Error {
	readonly code: string;

	constructor(code: string, message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = new.target.name;
		this.code = code;
	}
}

Object.defineProperty(FerriteError.prototype, BRAND, { value: true });

// the server's kinds, see Design/Errors in the vault
export class BadRequestError extends FerriteError {}
export class InvalidError extends FerriteError {}
export class DuplicateKeyError extends FerriteError {}
export class UnauthorizedError extends FerriteError {}
export class LimitError extends FerriteError {}
export class StorageError extends FerriteError {}

// the login failed: a wrong password, an unknown user or a wrong token. The server says `unauthorized`
export class AuthenticationError extends UnauthorizedError {}

// made on the client
export class ConfigError extends FerriteError {
	constructor(message: string, options?: { cause?: unknown }) {
		super("config", message, options);
	}
}

// a model was used before connect(), and it has no database of its own
export class NotConnectedError extends FerriteError {
	constructor(message = "not connected: call connect() first, or pass `db` to model()", options?: { cause?: unknown }) {
		super("not_connected", message, options);
	}
}

export class ConnectionError extends FerriteError {
	constructor(message: string, options?: { cause?: unknown }, code = "connection") {
		super(code, message, options);
	}
}

// the connection went away while the request was sent or waiting for its reply, so the write may have happened
export class ConnectionLostError extends ConnectionError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options, "connection_lost");
	}
}

export class TlsError extends ConnectionError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options, "tls");
	}
}

export class TimeoutError extends FerriteError {
	constructor(message: string, options?: { cause?: unknown }) {
		super("timeout", message, options);
	}
}

export class ProtocolError extends FerriteError {
	constructor(message: string, options?: { cause?: unknown }) {
		super("protocol", message, options);
	}
}

export function serverError(code: string, message: string): FerriteError {
	switch (code) {
		case "bad_request":
			return new BadRequestError(code, message);
		case "invalid":
			return new InvalidError(code, message);
		case "duplicate":
		case "duplicate_key":
			return new DuplicateKeyError(code, message);
		case "unauthorized":
			return new UnauthorizedError(code, message);
		case "limit":
			return new LimitError(code, message);
		case "storage":
			return new StorageError(code, message);
		default:
			return new FerriteError(code, message);
	}
}
