import { expect, test } from "vitest";
import { AuthenticationError } from "../src/client/errors.js";
import { Scram } from "../src/client/scram.js";

// RFC 7677, section 3
const nonce = "rOprNGfwEbeRWgbNEkqO";
const serverFirst = "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096";
const clientFinal =
	"c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=";
const serverFinal = "v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=";

test("the example of RFC 7677", async () => {
	const scram = new Scram("user", "pencil", nonce);
	expect(scram.first()).toBe("n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
	expect(await scram.final(serverFirst)).toBe(clientFinal);
	expect(() => scram.verify(serverFinal)).not.toThrow();
});

test("a wrong server signature is refused", async () => {
	const scram = new Scram("user", "pencil", nonce);
	await scram.final(serverFirst);
	expect(() => scram.verify("v=" + "A".repeat(43) + "=")).toThrow(AuthenticationError);
	expect(() => scram.verify("v=AAAA")).toThrow(AuthenticationError);
	expect(() => scram.verify("e=nope")).toThrow(AuthenticationError);
});

test("a server that does not extend our nonce is refused", async () => {
	const scram = new Scram("user", "pencil", nonce);
	await expect(scram.final("r=somethingelse,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096")).rejects.toThrow(AuthenticationError);
	await expect(scram.final(`r=${nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096`)).rejects.toThrow(AuthenticationError);
});

test("bad iteration counts are refused", async () => {
	for (const i of ["0", "x", "99999999", "-1"]) {
		const scram = new Scram("user", "pencil", nonce);
		await expect(scram.final(`r=${nonce}abc,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=${i}`)).rejects.toThrow(AuthenticationError);
	}
});

test("verify before final is refused", () => {
	expect(() => new Scram("user", "pencil", nonce).verify(serverFinal)).toThrow(AuthenticationError);
});

test("= and , in a name are escaped, and nonces differ", () => {
	expect(new Scram("a=b,c", "x", "n1").first()).toBe("n,,n=a=3Db=2Cc,r=n1");
	expect(new Scram("a", "x").first()).not.toBe(new Scram("a", "x").first());
});
