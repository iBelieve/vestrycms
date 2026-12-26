/**
 * `vestrycms/panel`: what a site's custom pages (`customPages` in the
 * config) are built from, so that they look and behave like the rest of the
 * control panel.
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useParams } from "react-router";
import { useToast } from "./components/ui.js";
import { useVestry } from "./context.js";

export { TopBar, type Crumb } from "./components/Layout.js";
export { Icon } from "./components/Icon.js";
export {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Loading,
  Menu,
  Modal,
  NotFoundState,
  Segment,
  Spinner,
  Toggle,
  useToast,
} from "./components/ui.js";
export { useVestry } from "./context.js";
export { cx, formatDate } from "./lib/utils.js";
export {
  Link,
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router";
export type { PublicUser } from "../core/roles.js";

/** The custom page being shown: its key, its config and its address. */
export function usePage() {
  const { config } = useVestry();
  const { page: key = "" } = useParams();
  return { key, label: config.customPages![key].label, base: `/pages/${key}` };
}

/** Reads `path` from the page's own API, and keeps it until something changes. */
export function usePageQuery<T>(path: string): UseQueryResult<T> {
  const { api } = useVestry();
  const { key } = usePage();
  return useQuery({
    queryKey: ["pages", key, path],
    queryFn: () => api.page<T>(key, path),
  });
}

/**
 * Sends a change to the page's own API, then reads again what the page
 * shows. A failure is shown as a toast.
 */
export function usePageMutation<Input, Result = unknown>(
  request: (input: Input) => { path: string; method?: string; body?: unknown },
  { success }: { success?: string } = {},
): UseMutationResult<Result, Error, Input> {
  const { api } = useVestry();
  const { key } = usePage();
  const toast = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => {
      const { path, ...init } = request(input);
      return api.page<Result>(key, path, { method: "POST", ...init });
    },
    onSuccess: async () => {
      if (success) toast("success", success);
      await queryClient.invalidateQueries({ queryKey: ["pages", key] });
    },
    onError: (e) => toast("error", e.message),
  });
}
