import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { overviewQuery, providersQuery, sessionQuery, SignedOut, signOut } from "../api";
import { EnvironmentBadge } from "../ui/environment-badge";
import { PrefetchDiagnostics } from "../ui/prefetch";

export function Layout() {
  const session = useQuery(sessionQuery);
  // Notices a session that ends while the page is open.
  const overview = useQuery({ ...overviewQuery, enabled: session.isSuccess });
  const signedOut = session.error instanceof SignedOut || overview.error instanceof SignedOut;
  // Both session and provider configuration are needed for signed-out UI.
  // Providers are public, so load them alongside the session instead of flashing an empty sign-in page.
  const providers = useQuery({ ...providersQuery, enabled: session.isPending || signedOut });

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
      <header className="flex min-h-16 items-center gap-2">
        <Link to="/" className="text-lg font-semibold tracking-tight">
          CSK Ops
        </Link>
        <EnvironmentBadge />
        {session.data && !signedOut && (
          <div className="ml-auto flex items-center gap-3 text-sm text-quiet">
            <span>
              <span className="hidden sm:inline">{session.data.name} · </span>
              {session.data.role === "operator" ? "Operator" : "Read-only"}
            </span>
            <button type="button" onClick={signOut} className="min-h-11 cursor-pointer hover:text-ink">
              Sign out
            </button>
          </div>
        )}
      </header>
      {session.data && !signedOut && (
        <>
          <Navigation operator={session.data.role === "operator"} />
          {session.data.role === "operator" && (
            <PrefetchDiagnostics overview={overview.data} stale={overview.isError} />
          )}
        </>
      )}
      <main>
        {signedOut ? (
          providers.isPending ? (
            <InitialLoading />
          ) : (
            <SignIn />
          )
        ) : session.isError ? (
          <Message title="CSK Ops doesn't answer">
            <p>Try again in a moment. If it stays like this, look at the logs in Grafana.</p>
          </Message>
        ) : session.isPending ? (
          <InitialLoading />
        ) : (
          <Outlet />
        )}
      </main>
    </div>
  );
}

function Navigation({ operator }: { operator: boolean }) {
  const { pathname } = useLocation();
  const items = [
    { to: "/", title: "Applications" },
    { to: "/infrastructure", title: "Infrastructure" },
    ...(operator
      ? [
          { to: "/tools", title: "Tools" },
          { to: "/maintenance", title: "Maintenance" },
        ]
      : []),
  ] as const;
  return (
    <nav aria-label="Main navigation" className="mb-6 flex flex-wrap gap-1 border-b">
      {items.map(({ to, title }) => {
        const active = to === "/" ? !["/infrastructure", "/tools", "/maintenance"].includes(pathname) : pathname === to;
        return (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact: true }}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-11 items-center border-b-2 px-2 text-sm font-medium sm:px-4 ${active ? "border-accent text-accent" : "border-transparent text-quiet hover:text-ink"}`}
          >
            {title}
          </Link>
        );
      })}
    </nav>
  );
}

const problems: Record<string, string> = {
  refused: "Your account doesn't have access to CSK Ops.",
  failed: "The sign-in didn't work. Try again.",
};

function SignIn() {
  const providers = useQuery(providersQuery);
  const returnTo = window.location.pathname + window.location.hash;
  const problem = problems[new URLSearchParams(window.location.search).get("sign-in") ?? ""];
  return (
    <Message title="How the CSK apps are doing">
      {problem && (
        <p role="alert" className="mb-6 text-bad">
          {problem}
        </p>
      )}
      {providers.isError && <p>Sign-in options are unavailable. Try again in a moment.</p>}
      <div className="flex flex-col gap-3">
        {providers.data?.github && (
          <a href={`/api/auth/github/sign-in?${new URLSearchParams({ returnTo })}`} className="button">
            Sign in with GitHub (operator)
          </a>
        )}
        {providers.data?.hub && (
          <a href={`/api/auth/sign-in?${new URLSearchParams({ returnTo })}`} className="button">
            Sign in with CSK Hub (read-only)
          </a>
        )}
        {providers.data?.local && (
          <a href={`/api/auth/sign-in?${new URLSearchParams({ returnTo })}`} className="button">
            Sign in locally
          </a>
        )}
      </div>
    </Message>
  );
}

function InitialLoading() {
  return (
    <p role="status" className="initial-loading py-24 text-center text-quiet">
      Loading…
    </p>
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
