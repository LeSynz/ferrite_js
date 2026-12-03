import { createHash, createHmac, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { AuthenticationError } from "./errors.js";

// SCRAM-SHA-256 (RFC 5802 and 7677), the client side, without channel binding

const MAX_ITERATIONS = 1_000_000;

function hmac(key: Buffer, message: string | Buffer): Buffer {
	return createHmac("sha256", key).update(message).digest();
}

function derive(password: string, salt: Buffer, iterations: number): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		pbkdf2(password, salt, iterations, 32, "sha256", (error, key) => (error ? reject(error) : resolve(key)));
	});
}

function failed(why: string): AuthenticationError {
	return new AuthenticationError("unauthorized", `scram: ${why}`);
}

export class Scram {
	private readonly bare: string;
	private serverSignature: Buffer | undefined;

	constructor(
		user: string,
		private readonly password: string,
		private readonly nonce = randomBytes(18).toString("base64"),
	) {
		this.bare = `n=${user.replaceAll("=", "=3D").replaceAll(",", "=2C")},r=${this.nonce}`;
	}

	first(): string {
		return `n,,${this.bare}`;
	}

	// the reply to the server's first message
	async final(serverFirst: string): Promise<string> {
		const field = (key: string) => serverFirst.split(",").find((part) => part.startsWith(key))?.slice(key.length);
		const nonce = field("r=");
		const salt = field("s=");
		const iterations = Number(field("i="));
		if (nonce === undefined || salt === undefined) {
			throw failed("the server's first message is missing a field");
		}
		if (!nonce.startsWith(this.nonce) || nonce.length === this.nonce.length) {
			throw failed("the server's nonce does not extend ours");
		}
		if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
			throw failed("the iteration count is out of range");
		}

		const salted = await derive(this.password, Buffer.from(salt, "base64"), iterations);
		const clientKey = hmac(salted, "Client Key");
		const storedKey = createHash("sha256").update(clientKey).digest();
		// c=biws is "n,,"
		const withoutProof = `c=biws,r=${nonce}`;
		const message = `${this.bare},${serverFirst},${withoutProof}`;
		const signature = hmac(storedKey, message);
		const proof = Buffer.from(clientKey.map((byte, i) => byte ^ signature[i]!));
		this.serverSignature = hmac(hmac(salted, "Server Key"), message);
		return `${withoutProof},p=${proof.toString("base64")}`;
	}

	verify(serverFinal: string): void {
		if (this.serverSignature === undefined) {
			throw failed("the messages came out of order");
		}
		if (!serverFinal.startsWith("v=")) {
			throw failed("the server's last message has no signature");
		}
		const given = Buffer.from(serverFinal.slice(2), "base64");
		if (given.length !== this.serverSignature.length || !timingSafeEqual(given, this.serverSignature)) {
			throw failed("the server's signature is wrong");
		}
	}
}
