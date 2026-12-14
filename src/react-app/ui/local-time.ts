export type LocalTimePreset = "datetime" | "date" | "time";

export function toDate(value: number | string | Date): Date {
	return new Date(value);
}

export function formatLocalTime(
	value: number | string | Date,
	preset: LocalTimePreset = "datetime"
): string {
	const date = toDate(value);
	if (Number.isNaN(date.getTime())) {
		return "";
	}
	if (preset === "date") {
		return date.toLocaleDateString();
	}
	if (preset === "time") {
		return date.toLocaleTimeString();
	}
	return date.toLocaleString();
}
