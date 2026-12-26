// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { openPanel } from "./harness.js";
import { defineConfig } from "../../src/config/index.js";
import { PageError, type PageHandler } from "../../src/core/custom-pages.js";

const config = defineConfig({
  name: "Test Site",
  repo: { owner: "o", name: "r", branch: "main" },
  navigation: [{ label: "Content", items: [] }],
  customPages: {
    orders: {
      label: "Orders",
      icon: "shopping-cart",
      component: "src/admin/orders.tsx",
      api: "src/admin/orders-api.ts",
      badge: true,
    },
    broken: { label: "Broken", component: "src/admin/broken.tsx" },
  },
});

function ordersApi() {
  const orders = ["first"];
  const handler: PageHandler = async ({ request, path }) => {
    if (path[0] === "badge") return { count: orders.length };
    if (path[0] !== "orders") return null;
    if (request.method === "GET") return { orders };
    const { name } = (await request.json()) as { name: string };
    if (!name) throw new PageError("Name the order.");
    orders.push(name);
    return { ok: true };
  };
  return { orders: () => Promise.resolve({ default: handler }) };
}

it("shows a site's page, with its own routes, API and sidebar badge", async () => {
  const user = userEvent.setup();
  await openPanel(config, {
    url: "/pages/orders",
    api: { pageHandlers: ordersApi() },
  });
  expect(await screen.findByRole("heading", { name: "Orders" })).toBeTruthy();
  expect(await screen.findByRole("link", { name: "first" })).toBeTruthy();
  // Listed though `navigation` doesn't name it, with how many wait.
  expect(await screen.findByRole("link", { name: "Orders 1" })).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Add" }));
  const second = await screen.findByRole("link", { name: "second" });
  expect(await screen.findByText("Added.")).toBeTruthy();
  await screen.findByRole("link", { name: "Orders 2" });

  await user.click(screen.getByRole("button", { name: "Add nothing" }));
  expect(await screen.findByText("Name the order.")).toBeTruthy();

  await user.click(second);
  expect(await screen.findByText("Order second")).toBeTruthy();
});

it("keeps the panel up when a page fails", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await openPanel(config, { url: "/pages/broken" });
  expect(await screen.findByText("Broken couldn't be shown")).toBeTruthy();
  expect(screen.getByText("Out of paper")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Dashboard" })).toBeTruthy();
  log.mockRestore();
});

it("says so when there is no such page", async () => {
  await openPanel(config, { url: "/pages/nothing" });
  await waitFor(() => expect(screen.getByText("Page not found")).toBeTruthy());
});
