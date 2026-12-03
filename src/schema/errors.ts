import { FerriteError } from "../client/errors.js";

export interface Issue {
	path: string;
	message: string;
}

export class ValidationError extends FerriteError {
	readonly issues: Issue[];

	constructor(issues: Issue[]) {
		super("validation", summary(issues));
		this.issues = issues;
	}
}

function summary(issues: Issue[]): string {
	const shown = issues
		.slice(0, 3)
		.map((issue) => (issue.path === "" ? issue.message : `${issue.path}: ${issue.message}`));
	const more = issues.length > 3 ? ` (and ${issues.length - 3} more)` : "";
	return `validation failed: ${shown.join("; ")}${more}`;
}
