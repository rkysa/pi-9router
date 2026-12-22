// Prints the npm version for a release tag: v1.2.3 -> 1.2.3, v1.2.3-beta.1 -> 1.2.3-beta.1.
const number = String.raw`(?:0|[1-9]\d*)`;
const identifier = String.raw`(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)`;
const releaseTag = new RegExp(
	String.raw`^v(${number}\.${number}\.${number}(?:-${identifier}(?:\.${identifier})*)?)$`,
);

const tag = process.argv[2] ?? "";
const version = releaseTag.exec(tag)?.[1];
if (version === undefined) {
	console.error(`::error::Release tag ${JSON.stringify(tag)} must look like v1.2.3 or v1.2.3-beta.1.`);
	process.exitCode = 1;
} else {
	console.log(version);
}
