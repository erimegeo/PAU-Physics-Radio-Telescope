import { useState, type ReactNode } from "react";

/** Full-height page: thin toolbar, plots filling the rest, collapsible inspector on the right. */
export function Workspace({
  toolbar,
  inspector,
  children,
}: {
  toolbar: ReactNode;
  inspector: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div className={open ? "workspace" : "workspace inspector-collapsed"}>
      <div className="workspace-toolbar">{toolbar}</div>
      <div className="workspace-plots">{children}</div>
      <aside className="workspace-inspector">
        <button
          type="button"
          className="inspector-toggle"
          aria-expanded={open}
          aria-label={open ? "Collapse inspector" : "Expand inspector"}
          onClick={() => setOpen(!open)}
        >
          {open ? "›" : "‹"}
        </button>
        {open && <div className="workspace-inspector-body">{inspector}</div>}
      </aside>
    </div>
  );
}
