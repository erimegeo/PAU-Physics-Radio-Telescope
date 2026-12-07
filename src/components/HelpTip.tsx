import { useId, useRef, type MouseEvent, type ReactNode } from "react";

/**
 * "?" button that opens a short explanation. The box is a native popover: it sits in the top layer,
 * so a toolbar's overflow does not clip it, and Escape or a click elsewhere closes it.
 */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const id = `help-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const popRef = useRef<HTMLDivElement>(null);

  // Placed before it opens: below the button in the upper half of the window, above it otherwise.
  const place = (event: MouseEvent<HTMLButtonElement>) => {
    const pop = popRef.current;
    if (!pop) return;
    const box = event.currentTarget.getBoundingClientRect();
    const below = box.top < window.innerHeight / 2;
    pop.style.top = below ? `${box.bottom + 6}px` : "auto";
    pop.style.bottom = below ? "auto" : `${window.innerHeight - box.top + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(box.left - 12, window.innerWidth - POP_WIDTH - 8))}px`;
  };

  return (
    <>
      <button type="button" className="help-tip" popoverTarget={id} aria-label={label} title={label} onClick={place}>
        ?
      </button>
      <div id={id} ref={popRef} popover="auto" className="help-pop">
        {children}
      </div>
    </>
  );
}

/** Width of the box in CSS (`.help-pop`). */
const POP_WIDTH = 320;
