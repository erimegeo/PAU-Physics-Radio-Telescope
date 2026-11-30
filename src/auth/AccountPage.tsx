import { useState, type FormEvent } from "react";
import { TextField } from "../components/Field";
import { serverHost } from "../lib/supabase";
import { signIn, signOut, useAuth } from "./session";

function SignInForm() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    const message = await signIn(code);
    setBusy(false);
    if (message) setFailure(message);
  };

  return (
    <form className="panel form narrow" onSubmit={submit} noValidate>
      <h2>Sign in</h2>
      <TextField
        id="account-code"
        label="Access code"
        kind="password"
        autoComplete="current-password"
        value={code}
        onChange={setCode}
        hint="Spaces, dashes and letter case are ignored."
      />
      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}
      <button type="submit" className="btn primary" disabled={busy || code.trim() === ""}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <p className="field-hint">
        Access codes are issued by the team admin; there is no sign-up in the app. If you have no code or lost it,
        ask your team admin.
      </p>
    </form>
  );
}

export function AccountPage() {
  const auth = useAuth();
  const [failure, setFailure] = useState<string | null>(null);

  return (
    <div className="tool">
      <header className="tool-head">
        <h1>{auth.status === "signedIn" ? auth.fullName : "Team account"}</h1>
        <p className="lead">
          Signed in, you can upload your observations to the team's shared records and browse everyone's uploads. The
          antenna tools and local observation work without signing in.
        </p>
      </header>

      {auth.status === "unconfigured" && (
        <p className="banner" role="status">
          This build has no remote database. To enable sign-in and shared records, fill in <code>.env</code> in the
          project folder and rebuild the app.
        </p>
      )}

      {auth.status === "loading" && <p className="muted">Checking session…</p>}

      {auth.status === "signedOut" && <SignInForm />}

      {auth.status === "signedIn" && (
        <section className="panel narrow" aria-labelledby="account-info-title">
          <h2 id="account-info-title">Account</h2>
          <dl className="facts">
            <div>
              <dt>Name</dt>
              <dd>{auth.fullName}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>{auth.role === "admin" ? "Admin" : "Member"}</dd>
            </div>
            {serverHost && (
              <div>
                <dt>Server</dt>
                <dd>
                  <code>{serverHost}</code>
                </dd>
              </div>
            )}
          </dl>
          <p className="field-hint">
            Your name and access code are managed by the team admin. If you think someone else has your code, ask for a
            new one; the old code stops working immediately.
          </p>
          {failure && (
            <p className="banner error" role="alert">
              {failure}
            </p>
          )}
          <button type="button" className="btn" onClick={async () => setFailure(await signOut())}>
            Sign out
          </button>
        </section>
      )}
    </div>
  );
}
