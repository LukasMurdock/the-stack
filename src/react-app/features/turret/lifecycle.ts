type SessionState = {
	data: { user: { id: string } } | null;
	isPending: boolean;
	error: unknown;
};

type SessionSource = {
	subscribe: (listener: (state: SessionState) => void) => () => void;
};

// Better Auth's client keeps its atoms in a string-keyed record.
export function sessionSource(
	atoms: Readonly<Record<string, SessionSource>>
): SessionSource {
	const session = atoms.session;
	if (session === undefined) {
		throw new Error("Better Auth's client exposes no session atom.");
	}
	return session;
}

async function stopPreviousCapture(
	previous: { stop: () => Promise<void> } | undefined
): Promise<void> {
	if (!previous) {
		return;
	}
	try {
		await previous.stop();
	} catch {
		// Lifecycle stop is best effort and never interrupts page transitions.
	}
}

// Subscribing mounts Better Auth's session refresh, including cross-tab updates.
// Both React and Astro use this owner; neither starts or stops a recorder itself.
export function observeTurretCapture(source: SessionSource): () => void {
	let userId: string | null = null;
	let generation = 0;
	let capture: { stop: () => Promise<void> } | undefined;
	function stop() {
		generation++;
		const previous = capture;
		capture = undefined;
		// stop() cancels recording and clears context synchronously.
		void stopPreviousCapture(previous);
	}
	async function startCapture(current: number) {
		try {
			// Keep rrweb and capture code out of unauthenticated page startup.
			const mod = await import("./session");
			if (generation !== current) {
				return;
			}
			capture = mod.createTurretSession();
		} catch {
			// Capture startup is best effort and never interrupts the page.
		}
	}
	const unsubscribe = source.subscribe((state) => {
		if (state.isPending) {
			return;
		}
		const nextUserId = state.error ? null : (state.data?.user.id ?? null);
		if (nextUserId === userId) {
			return;
		}
		stop();
		userId = nextUserId;
		if (!userId) {
			return;
		}
		void startCapture(generation);
	});
	return () => {
		unsubscribe();
		userId = null;
		stop();
	};
}
