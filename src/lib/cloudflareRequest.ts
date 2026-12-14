import { z } from "zod";

const stringField = z.string();

export function getRequestLocation(request: Request) {
	const cf = request.cf;
	const country = stringField.safeParse(cf?.country);
	const colo = stringField.safeParse(cf?.colo);
	return {
		country: country.success ? country.data : undefined,
		colo: colo.success ? colo.data : undefined,
	};
}
