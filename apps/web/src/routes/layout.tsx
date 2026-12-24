import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { overviewQuery, sessionQuery, SignedOut, signOut } from "../api";
import { EnvironmentBadge } from "../ui/environment-badge";

export function Layout() {
  const session = useQuery(sessionQuery);
  // Notices a session that ends while the page is open.
  const overview = useQuery({ ...overviewQuery, enabled: session.isSuccess });
  const signedOut = session.error instanceof SignedOut || overview.error instanceof SignedOut;

  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 sm:px-6">
      <header className="flex min-h-16 items-center gap-2">
        <Link to="/" className="text-lg font-semibold tracking-tight">
          CSK Ops
        </Link>
        <EnvironmentBadge />
        {session.data && !signedOut && (
          <div className="ml-auto flex items-center gap-3 text-sm text-quiet">
            <span className="hidden sm:inline">{session.data.name}</span>
            <button type="button" onClick={signOut} className="min-h-11 cursor-pointer hover:text-ink">
              Sign out
            </button>
          </div>
        )}
      </header>
      <main>
        {signedOut ? (
          <SignIn />
        ) : session.isError ? (
          <Message title="CSK Ops doesn't answer">
            <p>Try again in a moment. If it stays like this, look at the logs in Grafana.</p>
          </Message>
        ) : session.isPending ? (
          <p className="py-24 text-center text-quiet">Loading…</p>
        ) : (
          <Outlet />
        )}
      </main>
    </div>
  );
}

const problems: Record<string, string> = {
  refused: "Your account doesn't have access. CSK Ops is for Hub admins and this year's Webmästeriet.",
  failed: "The sign-in didn't work. Try again.",
};

function SignIn() {
  const returnTo = window.location.pathname + window.location.hash;
  const problem = problems[new URLSearchParams(window.location.search).get("sign-in") ?? ""];
  return (
    <Message title="How the CSK apps are doing">
      {problem && (
        <p role="alert" className="mb-6 text-bad">
          {problem}
        </p>
      )}
      {/* A plain link, because the server sends the browser on to Hub. */}
      <a href={`/api/auth/sign-in?${new URLSearchParams({ returnTo })}`} className="button">
        {import.meta.env.DEV ? "Sign in locally" : "Sign in with CSK Hub"}
      </a>
    </Message>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-sm py-24 text-center">
      <h1 className="mb-6 text-2xl font-semibold tracking-tight text-balance">{title}</h1>
      {children}
    </div>
  );
}
