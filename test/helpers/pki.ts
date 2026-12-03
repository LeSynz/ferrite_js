import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;

function openssl(...args: string[]): void {
	execFileSync("openssl", args, { stdio: "ignore" });
}

// Certificates made with the openssl CLI. A server certificate needs CA:FALSE, since the server's
// TLS library refuses a CA certificate as an end entity, and a subjectAltName for what clients connect to.
export class Pki {
	readonly dir = mkdtempSync(path.join(tmpdir(), "ferrite_js_pki_"));

	constructor() {
		openssl(
			...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"],
			...["-keyout", this.file("ca.key"), "-out", this.file("ca.pem"), "-days", "2", "-subj", "/CN=ferrite test ca"],
			...["-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"],
		);
	}

	file(name: string): string {
		return path.join(this.dir, name);
	}

	get ca(): string {
		return this.file("ca.pem");
	}

	// <name>.pem and <name>.key, signed by this authority
	issue(name: string, sans = "IP:127.0.0.1,DNS:localhost", options: { client?: boolean } = {}): { cert: string; key: string } {
		const key = this.file(`${name}.key`);
		const csr = this.file(`${name}.csr`);
		const cert = this.file(`${name}.pem`);
		const ext = this.file(`${name}.ext`);
		openssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", csr, "-subj", `/CN=${name}`);
		writeFileSync(ext, `basicConstraints=critical,CA:FALSE\nsubjectAltName=${sans}\nextendedKeyUsage=${options.client ? "clientAuth" : "serverAuth"}\n`);
		openssl("x509", "-req", "-in", csr, "-CA", this.ca, "-CAkey", this.file("ca.key"), "-CAcreateserial", "-out", cert, "-days", "2", "-extfile", ext);
		return { cert, key };
	}

	// a certificate that signs itself, which is its own authority for a client that trusts it
	selfSigned(name: string, sans = "IP:127.0.0.1,DNS:localhost"): { cert: string; key: string } {
		const key = this.file(`${name}.key`);
		const cert = this.file(`${name}.pem`);
		openssl(
			...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"],
			...["-keyout", key, "-out", cert, "-days", "2", "-subj", `/CN=${name}`],
			...["-addext", "basicConstraints=critical,CA:FALSE", "-addext", `subjectAltName=${sans}`],
		);
		return { cert, key };
	}

	cleanup(): void {
		rmSync(this.dir, { recursive: true, force: true });
	}
}
