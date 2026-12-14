import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

type CopyState = "idle" | "copied" | "failed";

const RESET_MS = 2000;

function copyButtonLabel(state: CopyState, idleLabel: string): string {
	if (state === "copied") {
		return "Copied";
	}
	if (state === "failed") {
		return "Copy failed";
	}
	return idleLabel;
}

function copyStatusAnnouncement(state: CopyState, noun: string): string {
	if (state === "copied") {
		return `${noun} copied`;
	}
	if (state === "failed") {
		return `Couldn't copy ${noun}. Select the text to copy it manually.`;
	}
	return "";
}

// Copies `value` and reports the outcome visibly and to screen readers.
// Clipboard writes can reject (permissions, insecure context, unfocused
// document), so failure is surfaced instead of silently ignored.
function CopyButton(props: { value: string; label: string; noun: string }) {
	const [state, setState] = useState<CopyState>("idle");
	const resetTimer = useRef<number | null>(null);

	useEffect(
		() => () => {
			if (resetTimer.current !== null) {
				window.clearTimeout(resetTimer.current);
			}
		},
		[]
	);

	async function copy() {
		let next: CopyState;
		try {
			if (!navigator.clipboard?.writeText) {
				throw new Error("Clipboard API unavailable");
			}
			await navigator.clipboard.writeText(props.value);
			next = "copied";
		} catch {
			next = "failed";
		}
		setState(next);
		if (resetTimer.current !== null) {
			window.clearTimeout(resetTimer.current);
		}
		resetTimer.current = window.setTimeout(
			() => setState("idle"),
			RESET_MS
		);
	}

	return (
		<>
			<Button
				type="button"
				variant={state === "failed" ? "destructive" : "outline"}
				size="xs"
				onClick={() => void copy()}
			>
				{copyButtonLabel(state, props.label)}
			</Button>
			<span role="status" className="sr-only">
				{copyStatusAnnouncement(state, props.noun)}
			</span>
		</>
	);
}

export { CopyButton };
