import { Component, lazy, Suspense, type ReactNode } from "react";
import { Navigate, useParams } from "react-router";
import pages from "virtual:vestry/custom-pages";
import { mayOpenPage } from "../../core/custom-pages.js";
import { ErrorState, Loading, NotFoundState } from "../components/ui.js";
import { useVestry } from "../context.js";

/** Each page's component, loaded when it's first opened. */
const components = Object.fromEntries(
  Object.entries(pages).map(([key, load]) => [key, lazy(load)]),
);

/** A page of the site's own (`customPages` in the config), at `/pages/<key>`. */
export function CustomPage() {
  const { config, client } = useVestry();
  const { page: key = "" } = useParams();
  const page = Object.hasOwn(config.customPages ?? {}, key)
    ? config.customPages![key]
    : undefined;
  if (!page) return <NotFoundState title="Page not found" />;
  if (!client.user || !mayOpenPage(page, client.user))
    return <Navigate to="/" replace />;
  const Page = components[key];
  return (
    <PageBoundary key={key} label={page.label}>
      <Suspense fallback={<Loading label={`Loading ${page.label}…`} />}>
        <Page />
      </Suspense>
    </PageBoundary>
  );
}

/** Keeps a page that fails from taking the control panel down with it. */
class PageBoundary extends Component<
  { label: string; children: ReactNode },
  { error: unknown }
> {
  state = { error: undefined as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    if (this.state.error === undefined) return this.props.children;
    return (
      <ErrorState
        title={`${this.props.label} couldn't be shown`}
        error={this.state.error}
        onRetry={() => window.location.reload()}
      />
    );
  }
}
