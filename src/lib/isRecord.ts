// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- Callers narrow individual fields after checking arbitrary input.
export function isRecord(value: unknown): value is Record<string, unknown> {
	return Object.prototype.toString.call(value) === "[object Object]";
}
