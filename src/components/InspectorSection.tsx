import { useEffect, useState, type ReactNode } from "react";

/** Collapsible block of the workspace inspector. */
export function InspectorSection({
  title,
  defaultOpen = true,
  reveal = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  /** Opens the section whenever it turns true (an error inside), without remounting what is being edited. */
  reveal?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen || reveal);
  useEffect(() => {
    if (reveal) setOpen(true);
  }, [reveal]);
  return (
    <section className="inspector-section">
      <button type="button" className="inspector-section-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{title}</span>
        <span className="inspector-chevron" aria-hidden="true">
          {open ? "−" : "+"}
        </span>
      </button>
      {open && <div className="inspector-section-body">{children}</div>}
    </section>
  );
}
