function normalizeSqlPattern(sql: string): string {
	let out = sql;

	// Replace string literals with '?'
	out = out.replaceAll(/'(?:''|[^'])*'/g, "?");
	out = out.replaceAll(/"(?:""|[^"])*"/g, "?");

	// Replace numeric literals with '?'
	out = out.replaceAll(/\b\d+(?:\.\d+)?\b/g, "?");

	// Collapse whitespace
	out = out.replaceAll(/\s+/g, " ").trim();

	// Cap to avoid huge spans
	if (out.length > 2000) {
		out = out.slice(0, 2000);
	}
	return out;
}

export { normalizeSqlPattern };
