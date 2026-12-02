// This fork's bundled declaration still names the original "domino" package.
declare module '@mixmark-io/domino' {
	export function createDocument(html?: string, force?: boolean): Document;
}
