import type { RouteLabel } from "../../src/worker/observability/route-label";

export function testRouteLabel(path: string): RouteLabel {
	// SAFETY: test callers declare fixed endpoint patterns independently of request URLs.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Brands test fixture route patterns with RouteLabel's private symbol.
	return path as RouteLabel;
}
