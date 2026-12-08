import { useEffect, useState } from "react";
import { AccountPage } from "./auth/AccountPage";
import { useAuth, type AuthState } from "./auth/session";
import { insideTauri } from "./lib/api";
import { supabase } from "./lib/supabase";
import { NavContext } from "./nav";
import { PacksContext, usePacks } from "./packs/usePacks";
import { initRecorder, useRecorder } from "./observe/recorder";
import { DishTool } from "./tools/dish/DishTool";
import { ACCOUNT_ID, DEFAULT_TOOL_ID, DISH_CALCULATOR_ID, LIVE_TOOL_ID, PACKS_ID, TOOL_GROUPS } from "./tools/registry";
import { UpdateModal } from "./update/UpdateModal";
import { useUpdater, useUpdaterSource, type Updater } from "./update/useUpdater";
import { sidebarView } from "./update/view";

const remote = supabase !== null;

function AccountButton({ auth, active, onOpen }: { auth: AuthState; active: boolean; onOpen: () => void }) {
  let name: string;
  let sub: string;
  if (auth.status === "signedIn") {
    name = auth.fullName;
    sub = `${auth.role === "admin" ? "Admin" : "Member"} · account`;
  } else if (auth.status === "signedOut") {
    name = "Sign in";
    sub = "To upload and see the team's observations";
  } else if (auth.status === "loading") {
    name = "Checking session…";
    sub = "";
  } else {
    name = "Server not configured";
    sub = "Sign-in and the team's observations are off";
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

/** Quiet notice under the tools: an installed data pack has a newer version on the server. */
function DataUpdateEntry({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="updater data-update">
      <button type="button" className="update-pill" onClick={onOpen}>
        Data update
      </button>
    </div>
  );
}

/** Quiet line above the account entry: running version, manual check, and the update pill. */
function UpdateEntry({ updater }: { updater: Updater }) {
  const view = sidebarView(updater.state, updater.upToDate);
  return (
    <div className="updater">
      <div className="updater-row">
        {updater.currentVersion && <span className="updater-version">Version {updater.currentVersion}</span>}
        {view.pill && (
          <button type="button" className="update-pill" onClick={updater.open}>
            {view.pill}
          </button>
        )}
      </div>
      <button type="button" className="updater-check" disabled={!view.canCheck} onClick={updater.checkNow}>
        {view.checking ? "Checking for updates…" : "Check for updates"}
      </button>
      <p className="updater-status" role="status">
        {view.status}
      </p>
    </div>
  );
}

export function App() {
  const [activeId, setActiveId] = useState(DEFAULT_TOOL_ID);
  const auth = useAuth();
  const recorder = useRecorder();
  const updater = useUpdater(useUpdaterSource());
  const packs = usePacks();
  const active = TOOL_GROUPS.flatMap((group) => group.tools).find((tool) => tool.id === activeId);
  const ActiveTool = remote && activeId === ACCOUNT_ID ? AccountPage : activeId === DISH_CALCULATOR_ID ? DishTool : active?.component;
  const activeLayout = ActiveTool === active?.component ? active?.layout : undefined;

  // Recording state is tracked independently of the open page.
  useEffect(() => {
    if (insideTauri()) void initRecorder().catch(() => undefined);
  }, []);

  return (
    <NavContext.Provider value={setActiveId}>
      <PacksContext.Provider value={packs}>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-name">PAU Radio Telescope</span>
            <span className="brand-sub">HI 21 cm · 4 m dish</span>
          </div>

          <nav aria-label="Tools">
            {TOOL_GROUPS.map((group) => (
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

          {packs.dataUpdate && <DataUpdateEntry onOpen={() => setActiveId(PACKS_ID)} />}
          {updater.enabled && <UpdateEntry updater={updater} />}

          {remote ? (
            <AccountButton auth={auth} active={activeId === ACCOUNT_ID} onOpen={() => setActiveId(ACCOUNT_ID)} />
          ) : (
            <LocalStorageNote />
          )}
        </aside>

        <main className={activeLayout === "workspace" ? "main main-workspace" : "main"}>{ActiveTool ? <ActiveTool /> : null}</main>
      </div>
      {updater.enabled && <UpdateModal updater={updater} />}
      </PacksContext.Provider>
    </NavContext.Provider>
  );
}
