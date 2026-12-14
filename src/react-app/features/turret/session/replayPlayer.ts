export type RrwebPlayerInstance = {
	getMetaData?: () => { startTime: number; totalTime?: number };
	goto: (offset: number, play?: boolean) => void;
	$destroy?: () => void;
};

export function jumpReplayToTimestamp(
	player: RrwebPlayerInstance | null,
	timestampMs: number
): void {
	if (!player) {
		return;
	}
	const meta = player.getMetaData?.();
	if (!meta || !Number.isFinite(meta.startTime)) {
		return;
	}
	const totalTime =
		meta.totalTime !== undefined && Number.isFinite(meta.totalTime)
			? meta.totalTime
			: Infinity;
	const offset = Math.max(
		0,
		Math.min(totalTime, timestampMs - meta.startTime)
	);
	player.goto(offset, false);
}
