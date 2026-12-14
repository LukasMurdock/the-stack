import { formatLocalTime, toDate } from "./local-time";
import type { LocalTimePreset } from "./local-time";

export function LocalTime({
	value,
	preset = "datetime",
	className,
}: {
	value: number | string | Date;
	preset?: LocalTimePreset;
	className?: string;
}) {
	const date = toDate(value);
	const iso = Number.isNaN(date.getTime()) ? undefined : date.toISOString();
	return (
		<time dateTime={iso} className={className}>
			{formatLocalTime(date, preset)}
		</time>
	);
}
