import { z } from "zod";

export type AdminDateValue = string | number | Date | null | undefined;

export function formatAdminDate(value: AdminDateValue): string {
	if (value === null || value === undefined || value === "") {
		return "-";
	}
	try {
		const parsedDate = z.date().safeParse(value);
		if (parsedDate.success) {
			return parsedDate.data.toLocaleString();
		}
		const parsedNumber = z.number().safeParse(value);
		if (parsedNumber.success) {
			return new Date(parsedNumber.data).toLocaleString();
		}
		const parsedString = z.string().safeParse(value);
		if (parsedString.success) {
			const ms = Date.parse(parsedString.data);
			if (!Number.isNaN(ms)) {
				return new Date(ms).toLocaleString();
			}
			return parsedString.data;
		}
		return "-";
	} catch {
		return "-";
	}
}
