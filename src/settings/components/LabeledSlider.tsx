import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { type ComponentProps, useLayoutEffect, useRef } from "react";

type Props = ComponentProps<typeof Slider> & { label: string };

/** The generated Slider drops `aria-label` before the thumb, which is the
 *  element with the slider role. */
export function LabeledSlider({ label, className, ...props }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current
      ?.querySelector('[role="slider"]')
      ?.setAttribute("aria-label", label);
  }, [label]);
  return (
    <div ref={ref} className={cn("w-full", className)}>
      <Slider {...props} />
    </div>
  );
}
