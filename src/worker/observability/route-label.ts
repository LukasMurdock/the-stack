import { z } from "zod";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

const routeLabelSchema = z.string().brand<"RouteLabel">();
export type RouteLabel = z.infer<typeof routeLabelSchema>;

// Only registered route patterns and fixed boundary labels can become metric dimensions.
function label(path: string): RouteLabel {
	return routeLabelSchema.parse(path);
}

export const PAGE_ROUTE_LABEL = label("/astro/*");

export function apiRouteLabel(context: Context): RouteLabel {
	let path = "/api/*";
	for (const route of matchedRoutes(context)) {
		if (route.method !== "ALL") {
			path = route.path;
		}
	}
	return label(path);
}
