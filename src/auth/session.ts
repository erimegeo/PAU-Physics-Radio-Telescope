/**
 * Session state. Components read it with `useAuth()`; sign-in and sign-out go through the functions here.
 *
 * A team member signs in with an access code only; the code determines the account (`shared/access-code.mjs`).
 */

import type { Session, User } from "@supabase/supabase-js";
import { useSyncExternalStore } from "react";
import { codeProblem, credentialsFor } from "../../shared/access-code.mjs";
import { supabase } from "../lib/supabase";
import { authErrorMessage } from "./messages";

export type Role = "member" | "admin";

export type AuthState =
  /** No server configuration (`.env.local` is missing). */
  | { status: "unconfigured" }
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; userId: string; fullName: string; role: Role };

let state: AuthState = supabase ? { status: "loading" } : { status: "unconfigured" };
const listeners = new Set<() => void>();
let started = false;
/** Id of the user whose profile has been loaded; not fetched again for the same user. */
let profileLoadedFor: string | null = null;

function publish(next: AuthState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Name shown until the profile is read. The account's email is a digest derived from the code and is not shown. */
function fallbackName(user: User): string {
  const fromMetadata = user.user_metadata?.full_name;
  if (typeof fromMetadata === "string" && fromMetadata.trim() !== "") return fromMetadata.trim();
  return "Team member";
}

async function loadProfile(userId: string) {
  if (!supabase) return;
  const { data, error } = await supabase.from("profiles").select("full_name, role").eq("id", userId).maybeSingle();
  // The user may have changed or signed out before the response arrived.
  if (error || !data || state.status !== "signedIn" || state.userId !== userId) return;
  profileLoadedFor = userId;
  publish({ ...state, fullName: data.full_name as string, role: data.role === "admin" ? "admin" : "member" });
}

function applySession(session: Session | null) {
  if (!session) {
    profileLoadedFor = null;
    publish({ status: "signedOut" });
    return;
  }
  const user = session.user;
  const same = state.status === "signedIn" && state.userId === user.id ? state : null;
  publish({
    status: "signedIn",
    userId: user.id,
    fullName: same?.fullName ?? fallbackName(user),
    role: same?.role ?? "member",
  });
  // Do not call back into the client from inside the auth event (deadlock risk); read the profile on the next tick.
  if (profileLoadedFor !== user.id) setTimeout(() => void loadProfile(user.id), 0);
}

function start() {
  if (started || !supabase) return;
  started = true;
  supabase.auth.onAuthStateChange((_event, session) => applySession(session));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

export function useAuth(): AuthState {
  return useSyncExternalStore(subscribe, () => state);
}

/** Signs in with an access code. Returns the error message, or `null` on success. */
export async function signIn(code: string): Promise<string | null> {
  if (!supabase) return "No server is configured.";
  const problem = codeProblem(code);
  if (problem) return problem;
  const { error } = await supabase.auth.signInWithPassword(await credentialsFor(code));
  return error ? authErrorMessage(error) : null;
}

export async function signOut(): Promise<string | null> {
  if (!supabase) return null;
  const { error } = await supabase.auth.signOut({ scope: "local" });
  return error ? authErrorMessage(error) : null;
}
