// One URL per Server console page; `mode` mirrors filters.ui_mode for pages with several views.
export const routes = [
  { path: "/dashboard", page: "Dashboard" },
  { path: "/inventory/products", page: "Inventory" },
  { path: "/inventory/categories", page: "Categories" },
  { path: "/inventory/stock-operations", page: "Stock Operations" },
  { path: "/inventory/transactions", page: "Transactions" },
  { path: "/inventory/overview", page: "Warehouse Overview" },
  { path: "/inventory/storage-map", page: "Storage Map" },
  { path: "/devices/structure", page: "IPC Devices" },
  { path: "/devices/cabinets", page: "Cabinets" },
  { path: "/devices/racks", page: "Racks" },
  { path: "/devices/maintenance", page: "Alarms", mode: "maintenance" },
  { path: "/environment/overview", page: "Environment", mode: "overview" },
  { path: "/environment/sensors", page: "Environment", mode: "sensors" },
  { path: "/environment/alerts", page: "Alarms", mode: "environment" },
  { path: "/environment/history", page: "Environment", mode: "history" },
  { path: "/monitoring/alerts", page: "Alarms" },
  { path: "/monitoring/sync", page: "Sync" },
  { path: "/monitoring/audit-logs", page: "Audit Logs" },
  { path: "/access/users", page: "Users" },
  { path: "/access/roles", page: "Roles & Permissions" },
  { path: "/settings", page: "Settings" },
];

const defaultMode = (page) => (page === "Environment" ? "overview" : "");

export function routePath(page, mode) {
  const wanted = mode || defaultMode(page);
  const match =
    routes.find((r) => r.page === page && (r.mode || "") === wanted) ||
    routes.find((r) => r.page === page);
  return match ? match.path : "/";
}

export function routeFromPath(pathname = window.location.pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  return routes.find((r) => r.path === path) || null;
}

// The filters a route opens with: only its view mode, never stale page filters.
export const routeFilters = (route) => (route?.mode ? { ui_mode: route.mode } : {});
