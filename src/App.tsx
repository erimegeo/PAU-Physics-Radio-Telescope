import { useEffect, useState } from "react";
import { AccountPage } from "./auth/AccountPage";
import { useAuth, type AuthState } from "./auth/session";
import { insideTauri } from "./lib/api";
import { supabase } from "./lib/supabase";
import { NavContext } from "./nav";
import { initRecorder, useRecorder } from "./observe/recorder";
import { ACCOUNT_ID, DEFAULT_TOOL_ID, LIVE_TOOL_ID, TOOL_GROUPS } from "./tools/registry";

/** Pages that only make sense with a remote database. They are hidden in a local-only build. */
const REMOTE_ONLY_TOOLS = new Set(["records"]);
const remote = supabase !== null;

const groups = TOOL_GROUPS.map((group) => ({
  ...group,
  tools: group.tools.filter((tool) => remote || !REMOTE_ONLY_TOOLS.has(tool.id)),
})).filter((group) => group.tools.length > 0);

function AccountButton({ auth, active, onOpen }: { auth: AuthState; active: boolean; onOpen: () => void }) {
  let name: string;
  let sub: string;
  if (auth.status === "signedIn") {
    name = auth.fullName;
    sub = `${auth.role === "admin" ? "Admin" : "Member"} · account`;
  } else if (auth.status === "signedOut") {
    name = "Sign in";
    sub = "To upload and see shared records";
  } else if (auth.status === "loading") {
    name = "Checking session…";
    sub = "";
  } else {
    name = "Server not configured";
    sub = "Sign-in and shared records are off";
  }
  return (
    <button type="button" className="account" aria-current={active ? "page" : undefined} onClick={onOpen}>
      <span className="account-name">{name}</span>
      {sub && <span className="account-sub">{sub}</span>}
    </button>
  );
}

function LocalStorageNote() {
  return (
    <div className="storage-note" role="note">
      <strong>Local storage</strong>
      <span>This build has no remote database. Observations are stored on this computer only.</span>
    </div>
  );
}

export function App() {
  const [activeId, setActiveId] = useState(DEFAULT_TOOL_ID);
  const auth = useAuth();
  const recorder = useRecorder();
  const active = groups.flatMap((group) => group.tools).find((tool) => tool.id === activeId);
  const ActiveTool = remote && activeId === ACCOUNT_ID ? AccountPage : active?.component;

  // A running recording is tracked whichever page is open.
  useEffect(() => {
    if (insideTauri()) void initRecorder().catch(() => undefined);
  }, []);

  return (
    <NavContext.Provider value={setActiveId}>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-name">PAU Radio Telescope</span>
            <span className="brand-sub">HI 21 cm · 3 m dish</span>
          </div>

          <nav aria-label="Tools">
            {groups.map((group) => (
              <div className="nav-group" key={group.title}>
                <p className="nav-title">{group.title}</p>
                <ul>
                  {group.tools.map((tool) => (
                    <li key={tool.id}>
                      <button
                        type="button"
                        className="nav-item"
                        aria-current={tool.id === activeId ? "page" : undefined}
                        disabled={!tool.component}
                        title={tool.summary}
                        onClick={() => setActiveId(tool.id)}
                      >
                        <span>{tool.title}</span>
                        {!tool.component && <span className="soon">Soon</span>}
                        {tool.id === LIVE_TOOL_ID && recorder.recording && (
                          <span className="soon">
                            <span className="live-dot" aria-hidden="true" />
                            Recording
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>

          {remote ? (
            <AccountButton auth={auth} active={activeId === ACCOUNT_ID} onOpen={() => setActiveId(ACCOUNT_ID)} />
          ) : (
            <LocalStorageNote />
          )}
        </aside>

        <main className="main">{ActiveTool ? <ActiveTool /> : null}</main>
      </div>
    </NavContext.Provider>
  );
}
