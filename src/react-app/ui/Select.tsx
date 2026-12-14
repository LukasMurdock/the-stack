import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

const baseSelectClass =
	"h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:h-9 md:text-sm";

export type SelectProps = ComponentProps<"select"> & {
	/** Size the select to its options for side-by-side controls. */
	inline?: boolean;
	/** Opt out of default form styling for compact filter controls. */
	unstyled?: boolean;
};

// Shared native <select> primitive matching Input styling and 16px mobile text
// so iOS Safari does not auto-zoom on focus.
export function Select({
	inline = false,
	unstyled = false,
	className,
	...props
}: SelectProps) {
	return (
		<select
			className={
				unstyled
					? className
					: cn(baseSelectClass, inline && "w-auto", className)
			}
			{...props}
		/>
	);
}
