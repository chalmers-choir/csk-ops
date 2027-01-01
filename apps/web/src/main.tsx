import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { browserErrors } from "./browser-errors";
import { AppPage } from "./routes/app";
import { Home } from "./routes/home";
import { Layout } from "./routes/layout";
import { Infrastructure, Tools, Maintenance } from "./routes/operations";
import "./styles.css";

const root = createRootRoute({ component: Layout });
const routeTree = root.addChildren([
  createRoute({ getParentRoute: () => root, path: "/", component: Home }),
  createRoute({ getParentRoute: () => root, path: "/infrastructure", component: Infrastructure }),
  createRoute({ getParentRoute: () => root, path: "/tools", component: Tools }),
  createRoute({ getParentRoute: () => root, path: "/maintenance", component: Maintenance }),
  createRoute({ getParentRoute: () => root, path: "/$app", component: AppPage }),
]);
const router = createRouter({ routeTree, scrollRestoration: true });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!, {
  onCaughtError: browserErrors.report,
  onUncaughtError: browserErrors.report,
}).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
