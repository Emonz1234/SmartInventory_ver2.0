import AccountManagement from "./AccountManagement.jsx";
import { t as localeTemplate } from "./i18n";
import { t as localeText } from "./i18n";
import { formatDateTime } from "./i18n";
import {
  t as uiText,
  errorText,
  statusText,
  useLanguage,
  LanguageSelector,
  fieldText,
  recordError,
  systemText,
} from "./i18n";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import serverIcon from "./server-icon.svg";
import "./style.css";
import "./server-layout.css";
import "./server-tables.css";
import "./server-theme.css";
import "./inventory-product-filter.css";
import "./server-overview.css";
import EnvironmentViews, { MeasurementHistory } from "./EnvironmentViews.jsx";
import { RecordBrowser, SettingsPanel } from "./RecordViews.jsx";
import MaintenanceView, {
  environmentalAlarm,
  maintenanceAlarm,
} from "./MaintenanceView.jsx";
import Inventory from "./Inventory.jsx";
import { routeFilters, routeFromPath, routePath } from "./routes.js";
import OperationsDashboard from "./OperationsDashboard.jsx";
import StockWizard from "./StockWizard.jsx";
import Navigation, { menuEntry } from "./Navigation.jsx";
import { Categories, WarehouseOverview } from "./CatalogManagement.jsx";
import { DeviceTree, RackFilters, IPCDeviceTree, deviceStatus } from "./DeviceViews.jsx";
import RackCommands from "./RackCommands.jsx";
import { FaultDetails } from "./FaultDiagnosis.jsx";
import RoleManagement from "./RoleManagement.jsx";
import {
  SourceBadge,
  DataTable,
  PageHeader,
  HeaderSlot,
  HeaderActions,
  Icon,
  KpiCard,
  LoadingState,
  ConfirmButton,
  StatusBadge,
  DetailDrawer,
  TechnicalDetails,
  shortLocation,
} from "./ui.jsx";

async function api(path, method = "GET", data) {
  const csrf = document.cookie
    .split("; ")
    .find((x) => x.startsWith("csrftoken="))
    ?.split("=")[1];
  const response = await fetch("/api/" + path, {
    method,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-CSRFToken": decodeURIComponent(csrf || ""),
    },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const value = await response.json();
  if (!response.ok) {
    const error = new Error(
      value.error || `Request failed (${response.status})`,
    );
    error.response = { data: value, status: response.status };
    if (response.status === 401 || response.status === 403)
      window.dispatchEvent(new Event("server-permissions-changed"));
    throw recordError(error);
  }
  return value;
}
const key = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
const pages = [
  ["Dashboard", "dashboard", "dashboard.view"],
  ["IPC Devices", "ipcs", "ipc.view"],
  ["Cabinets", "rack-status", "cabinet.view"],
  ["Racks", "rack-status", "cabinet.view"],
  ["Sync", "ipcs", "ipc.view"],
  ["Stock Operations", "inventory-overview", "inventory.move"],
  ["Environment", "environment", "environment.view"],
  ["Alarms", "alarms", "alarm.view"],
  ["Inventory", "goods", "inventory.view"],
  ["Warehouse Overview", "inventory-overview", "inventory.view"],
  ["Categories", "categories", "inventory.view"],
  ["Storage Map", "storage-locations", "inventory.view"],
  ["Transactions", "inventory-transactions", "inventory.view"],
  ["Audit Logs", "audit-logs", "audit.view"],
  ["Users", "users", "user.view"],
  ["Roles & Permissions", "roles", "role.manage"],
  ["Settings", "settings", "system.manage"],
];
// These pages list the whole system, whatever the data source.
const SOURCELESS = ["Users", "Roles & Permissions", "Settings"];
const Badge = SourceBadge;
function Value({ value }) {
  useLanguage();
  if (value === null || value === undefined || value === "")
    return <span className="muted">—</span>;
  if (typeof value === "boolean")
    return (
      <span className={value ? "positive" : "muted"}>
        {value ? uiText("Yes") : uiText("No")}
      </span>
    );
  if (Array.isArray(value))
    return (
      <>
        {value.map((v, i) => (
          <div key={i}>
            <Value value={v} />
          </div>
        ))}
      </>
    );
  if (typeof value === "object")
    return (
      <span className="detail-value">
        {Object.entries(value).map(([k, v]) => (
          <span key={k}>
            <b>{fieldText(k)}:</b>{" "}
            {["error", "error_message", "message", "sync_error"].includes(k) ? (
              errorText(v)
            ) : [
                "state",
                "status",
                "kind",
                "severity",
                "execution_state",
                "operation_status",
                "sync_status",
              ].includes(k) ? (
              statusText(v)
            ) : (
              <Value value={v} />
            )}
            {" · "}
          </span>
        ))}
      </span>
    );
  return String(value);
}
function Table(props) {
  useLanguage();
  return (
    <DataTable {...props} renderValue={(value) => <Value value={value} />} />
  );
}
function Form({
  fields,
  submit,
  initial = {},
  label = "Lưu",
  disabled = false,
}) {
  useLanguage();
  const [working, setWorking] = useState(false),
    [formError, setFormError] = useState("");
  return (
    <form
      className="server-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const el = e.currentTarget;
        const formData = new FormData(el);
        const data = Object.fromEntries(formData);
        for (const f of fields) {
          if (f.multiple) data[f.name] = formData.getAll(f.name).map(Number);
          if (f.type === "number")
            data[f.name] = data[f.name] === "" ? null : Number(data[f.name]);
          if (f.type === "boolean") data[f.name] = data[f.name] === "true";
          if (f.type === "json") {
            try {
              data[f.name] = JSON.parse(data[f.name]);
            } catch {
              el.querySelector(`[name="${f.name}"]`).setCustomValidity(
                "JSON không hợp lệ",
              );
              el.reportValidity();
              return;
            }
          }
        }
        setWorking(true);
        setFormError("");
        try {
          await submit(data);
        } catch (error) {
          setFormError(error);
        } finally {
          setWorking(false);
        }
      }}
    >
      {formError && (
        <p className="error" role="alert">
          {errorText(formError)}
        </p>
      )}
      <fieldset disabled={disabled || working}>
        {fields.map((f) => (
          <label
            key={f.name}
            className={!f.optional ? "required-field" : undefined}
          >
            {f.label ? uiText(f.label) : fieldText(f.name)}
            {f.options ? (
              <select
                name={f.name}
                multiple={f.multiple}
                defaultValue={initial[f.name] ?? (f.multiple ? [] : "")}
                required={!f.optional}
              >
                {f.name === "role" && <option value="">{uiText("Roles")}</option>}
                {(f.optional || f.empty) && !f.multiple && <option value="">{f.empty ? uiText(f.empty) : "—"}</option>}
                {f.options.map((o) => (
                  <option
                    key={typeof o === "object" ? o.value : o}
                    value={typeof o === "object" ? o.value : o}
                  >
                    {typeof o === "object" ? o.label : uiText(o)}
                  </option>
                ))}
              </select>
            ) : f.type === "json" || f.type === "textarea" ? (
              <textarea
                name={f.name}
                multiple={f.multiple}
                defaultValue={
                  typeof initial[f.name] === "object"
                    ? JSON.stringify(initial[f.name], null, 2)
                    : (initial[f.name] ?? "")
                }
                required={!f.optional}
                onChange={(e) => e.target.setCustomValidity("")}
              />
            ) : (
              <input
                name={f.name}
                type={f.type || "text"}
                min={f.type === "number" ? 0 : undefined}
                defaultValue={initial[f.name] ?? (f.multiple ? [] : "")}
                required={!f.optional}
                autoComplete={f.type === "password" ? "new-password" : "off"}
              />
            )}
          </label>
        ))}
        <button type="submit" className={label === "Lưu" ? "success-action" : undefined}>
          {working ? uiText("Đang lưu…") : uiText(label)}
        </button>
      </fieldset>
    </form>
  );
}
/** ISO time as a datetime-local value. */
const localDateTime = (iso) =>
  new Date(Date.parse(iso) - new Date(iso).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
const field = (name) => ({ name });
const number = (name, optional = false) => ({ name, type: "number", optional });
function App() {
  const language = useLanguage();
  const text = (vi, en) => (language === "en" ? en : vi);
  // Pages reached from another page; the others take their name from the menu.
  const pageLabels = {
    Dashboard: text("Tổng quan", "Overview"),
    Racks: text("Giá", "Racks"),
    "Warehouse Overview": text("Tổng quan kho", "Warehouse overview"),
    "Storage Map": text("Vị trí kho", "Storage map"),
  };
  const [session, setSession] = useState(null),
    [page, setPage] = useState(() => {
      const linked = routeFromPath();
      if (linked) return linked.page;
      try {
        const saved = JSON.parse(
          sessionStorage.getItem("server.navigation") || "{}",
        );
        return pages.some((entry) => entry[0] === saved.page)
          ? saved.page
          : "Dashboard";
      } catch {
        return "Dashboard";
      }
    }),
    [source, setSource] = useState("ALL");
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(null),
    [filters, setFilters] = useState(() => {
      try {
        const saved = JSON.parse(
          sessionStorage.getItem("server.navigation") || "{}",
        );
        const linked = routeFromPath();
        // A link opens its own view; saved filters only survive a reload of that same view.
        if (linked && (saved.page !== linked.page ||
            (saved.filters?.ui_mode || "") !== (routeFilters(linked).ui_mode || "")))
          return routeFilters(linked);
        return saved.filters || {};
      } catch {
        return {};
      }
    }),
    [version, setVersion] = useState(0);
  const [headerSlot, setHeaderSlot] = useState(null);
  const [lookup, setLookup] = useState({}),
    [master, setMaster] = useState("shelves"),
    [edit, setEdit] = useState(false),
    [editorOpen, setEditorOpen] = useState(false);
  useEffect(() => {
    if (session?.authenticated)
      sessionStorage.setItem(
        "server.navigation",
        JSON.stringify({ page, filters }),
      );
  }, [page, filters, session]);
  // Each page owns a URL: menu navigation pushes history, redirects (permissions, login) replace it.
  const pushRoute = useRef(false);
  useEffect(() => {
    if (!session?.authenticated) return;
    const path = routePath(page, filters.ui_mode);
    if (window.location.pathname !== path)
      window.history[pushRoute.current ? "pushState" : "replaceState"](null, "", path);
    pushRoute.current = false;
  }, [page, filters.ui_mode, session]);
  const navigateRef = useRef(null);
  useEffect(() => {
    const back = () => {
      const route = routeFromPath();
      if (route) navigateRef.current(route.page, routeFilters(route), false);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const seq = useRef(0);
  const detailSequence = useRef(0);
  const can = (permission, scope = source) =>
    ["user.view", "user.manage", "role.manage", "system.manage"].includes(
      permission,
    )
      ? session?.grants?.[permission]?.includes("ALL")
      : scope === "ALL"
        ? ["REAL", "SIMULATION", "ALL"].some((s) =>
            session?.grants?.[permission]?.includes(s),
          )
        : session?.grants?.[permission]?.some(
            (s) => s === scope || s === "ALL",
          );
  const canAll = (p) => session?.grants?.[p]?.includes("ALL");
  useEffect(() => {
    api("session")
      .then(setSession)
      .catch((e) => setError(e));
  }, []);
  useEffect(() => {
    if (!session?.authenticated) return;
    let live = true;
    const refreshSession = () => api("session").then((next) => {
      if (live) setSession((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    }).catch((e) => { if (live) setError(e); });
    const timer = setInterval(refreshSession, 10000);
    window.addEventListener("focus", refreshSession);
    window.addEventListener("server-permissions-changed", refreshSession);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", refreshSession);
      window.removeEventListener("server-permissions-changed", refreshSession);
    };
  }, [session?.authenticated]);
  useEffect(() => {
    setData(null);
    setSelection(null);
    setEditorOpen(false);
    if (!session?.authenticated) return;
    const current = pages.find((p) => p[0] === page);
    const target = can(current[2], "ALL")
      ? current
      : pages.find((p) => can(p[2], "ALL"));
    if (target) {
      if (target[0] !== page) {
        setPage(target[0]);
        setFilters({});
      }
      const scopes = session.grants[target[2]];
      if (!scopes.includes("ALL") && scopes.length === 1)
        setSource(scopes[0]);
    }
  }, [session]);
  useEffect(() => {
    if (session?.authenticated && page === 'Alarms' && !can('ipc.view') && filters.ui_mode !== 'environment')
      setFilters((previous) => ({ ...previous, ui_mode: 'environment' }));
  }, [session, page, source, filters.ui_mode]);
  useEffect(() => {
    if (!session?.authenticated || !can(pages.find((p) => p[0] === page)[2]))
      return;
    const current = ++seq.current;
    let alive = true;
    const load = async () => {
      try {
        if (
          page === "Inventory" ||
          page === "Stock Operations" ||
          page === "Dashboard"
        ) {
          setData({});
          return;
        }
        const endpoint = pages.find((p) => p[0] === page)[1];
        const params = new URLSearchParams({
          source_type: source,
          ...Object.fromEntries(
            Object.entries(filters).filter(
              ([key, v]) => !key.startsWith("ui_") && v !== "",
            ),
          ),
        });
        const result = await api(endpoint + "?" + params);
        if (alive && current === seq.current) {
          setData(result);
          if (
            ["Cabinets", "Racks", "Storage Map", "IPC Devices"].includes(page)
          ) {
            setSelection((previous) =>
              previous
                ? result.find((row) => row.id === previous.id) || null
                : null,
            );
          }
          setError("");
        }
      } catch (e) {
        if (alive && current === seq.current) setError(e);
      }
    };
    setData(null);
    setLookup({});
    if (page === "Users" && session.grants["user.manage"]?.includes("ALL")) {
      api("roles")
        .then((roles) => {
          if (alive) setLookup({ roles });
        })
        .catch((e) => {
          if (alive) setError(e);
        });
    }
    load();
    const timer = setInterval(load, 10000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [session, page, source, filters, version]);
  async function act(fn) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await fn();
      setNotice("Đã lưu thành công.");
      setVersion((v) => v + 1);
      return result;
    } catch (e) {
      setError(e);
      throw e;
    } finally {
      setBusy(false);
    }
  }
  async function open(row) {
    const detailRequest = ++detailSequence.current;
    setLookup({});
    setSelection(row);
    setEdit(false);
    if (page === "IPC Devices") {
      const requests = [];
      if (can("cabinet.view", row.source_type))
        requests.push([
          "groups",
          `cabinet-groups?source_type=${row.source_type}&ipc_id=${encodeURIComponent(row.id)}`,
        ]);
      if (can("alarm.view", row.source_type))
        requests.push([
          "alarms",
          `alarms?source_type=${row.source_type}&active=true`,
        ]);
      const result = await Promise.allSettled(
        requests.map(([, path]) => api(path)),
      );
      const details = {};
      requests.forEach(([name], index) => {
        if (result[index].status === "fulfilled")
          details[name] = result[index].value;
        else details[name + "Error"] = result[index].reason;
      });
      if (detailRequest === detailSequence.current) setLookup(details);
    }
  }

  function navigate(p, f = {}, push = true) {
    pushRoute.current = push && routePath(p, f.ui_mode) !== window.location.pathname;
    ++detailSequence.current;
    setError("");
    setData(null);
    setPage(p);
    // Under ALL the filter itself narrows the page; the selector stays on ALL.
    if (source !== "ALL" && ["REAL", "SIMULATION"].includes(f.source_type))
      setSource(f.source_type);
    setFilters(f);
    setSelection(null);
    setEditorOpen(false);
    setEdit(false);
    setLookup({});
    setNotice("");
  }
  navigateRef.current = navigate;
  async function mutate(endpoint, method, d) {
    return act(() => api(endpoint, method, d));
  }
  if (!session)
    return (
      <main className="login">
        <LanguageSelector />
        <h1>Smart Inventory</h1>
        <p>{errorText(error) || uiText("Đang kết nối máy chủ…")}</p>
      </main>
    );
  if (!session.authenticated)
    return (
      <main className="login">
        <LanguageSelector />
        <img className="app-icon" src={serverIcon} alt="" />
        <p className="eyebrow">{uiText("SMART INVENTORY / CONTROL CENTER")}</p>
        <h1>{uiText("Đăng nhập")}</h1>
        <p className="muted">
          {uiText("Quản lý thiết bị và hàng hóa tập trung.")}
        </p>
        {error && (
          <p role="alert" className="error">
            {errorText(error)}
          </p>
        )}
        <Form
          fields={[field("username"), { name: "password", type: "password" }]}
          label={uiText("Đăng nhập")}
          submit={(d) =>
            act(async () => {
              const s = await api("session", "POST", d);
              setSession(s);
              const linked = routeFromPath();
              const first = [
                ...pages.filter((p) => p[0] === linked?.page),
                ...pages,
              ].find(
                (p) =>
                  s.grants[p[2]]?.length &&
                  (!["user.view", "role.manage", "system.manage"].includes(
                    p[2],
                  ) ||
                    s.grants[p[2]].includes("ALL")),
              );
              if (first) {
                setPage(first[0]);
                setFilters(first[0] === linked?.page ? routeFilters(linked) : {});
              }
            })
          }
        />
      </main>
    );
  const rows = (Array.isArray(data) ? data : [])
    .filter(
      (row) =>
        page !== "Alarms" ||
        filters.alert_id ||
        (filters.ui_mode === "environment"
          ? environmentalAlarm(row)
          : filters.ui_mode === "maintenance"
            ? true
            : !environmentalAlarm(row) && !maintenanceAlarm(row)),
    )
    .filter(
      (row) =>
        (!filters.device_id ||
          (page === "IPC Devices" ? row.id : row.device_id) ===
            filters.device_id) &&
        (!filters.ui_severity || row.severity === filters.ui_severity) &&
        (!filters.ui_location || row.location === filters.ui_location) &&
        (!filters.ui_alarmtype || row.code === filters.ui_alarmtype) &&
        (!filters.alert_id || String(row.id) === String(filters.alert_id)) &&
        (!filters.transaction_id ||
          String(row.request_key || row.id) === String(filters.transaction_id)),
    );
  const permission = pages.find((p) => p[0] === page)[2];
  const { group, entry } = menuEntry(page, filters.ui_mode);
  const pageName = entry ? text(entry.vi, entry.en) : pageLabels[page];
  return (
    <HeaderSlot.Provider value={headerSlot}>
    <Navigation
      session={session}
      page={page}
      source={source}
      filters={filters}
      labels={pageLabels}
      pages={pages}
      can={can}
      api={api}
      navigate={navigate}
      logout={() =>
        act(async () => setSession(await api("session", "DELETE"))).catch(
          () => {},
        )
      }
    >
      <main className={page === "Dashboard" ? "server-overview" : undefined}>
        <PageHeader
          title={pageName}
          group={group && text(group[1], group[0])}
        >
          {!SOURCELESS.includes(page) && <label className="source-filter">
            {uiText("Nguồn dữ liệu")}
            <select
              className={`source-${source.toLowerCase()}`}
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setData(null);
                setLookup({});
                setSelection(null);
                setFilters({});
              }}
            >
              <option value="ALL">{text("Thực tế và mô phỏng", "Real and simulation")}</option>
              <option value="REAL">{text("Chỉ dữ liệu thực tế", "Real data only")}</option>
              <option value="SIMULATION">{text("Chỉ dữ liệu mô phỏng", "Simulation only")}</option>
            </select>
          </label>}
          <button
            className="secondary"
            onClick={() => setVersion((v) => v + 1)}
          >
            <Icon name="sync" />
            {uiText("Làm mới")}
          </button>
          <div className="page-actions" ref={setHeaderSlot} />
        </PageHeader>
        {error && (
          <div role="alert" className="error">
            <strong>
              {text(
                "Không thể cập nhật màn hình",
                "Could not update this page",
              )}
              : {pageName}
            </strong>
            <p>{errorText(error)}</p>
            {data !== null && <p>
              {text(
                "Dữ liệu hiện tại có thể chưa mới nhất. Kiểm tra kết nối rồi thử lại.",
                "Displayed data may be stale. Check connectivity and retry.",
              )}
            </p>}
            <button
              className="secondary"
              onClick={() => setVersion((v) => v + 1)}
            >
              {text("Thử lại", "Retry")}
            </button>
          </div>
        )}
        {notice && (
          <p role="status" className="notice">
            {uiText(notice)}
          </p>
        )}
        {busy && <p role="status">{uiText("Đang xử lý…")}</p>}
        {!can(permission) && (
          <p className="empty">
            {can(permission, "ALL")
              ? uiText("Bạn không có quyền xem nguồn đã chọn. Hãy đổi bộ lọc nguồn.")
              : text(
                  "Vai trò của bạn không có quyền mở trang này. Hãy chọn trang khác trong menu.",
                  "Your role cannot open this page. Choose another page from the menu.",
                )}
          </p>
        )}
        {data === null && !error && can(permission) && <LoadingState />}
        {/* A failed first load is an error, not an empty page. */}
        {can(permission) && (data !== null || !error) && (
          <>
            {page === "Dashboard" && can("dashboard.view") && (
              <OperationsDashboard
                api={api}
                source={source}
                can={can}
                navigate={navigate}
                version={version}
                grants={session.grants}
              />
            )}
            {page === "Categories" && (
              <Categories api={api} source={source} session={session} />
            )}
            {page === "Warehouse Overview" && (
              <WarehouseOverview
                api={api}
                source={source}
                navigate={navigate}
              />
            )}
            {page === "Stock Operations" &&
              can("inventory.view") &&
              can("inventory.move") && (
                <StockWizard
                  key={session.username}
                  api={api}
                  source={source}
                  session={session}
                  can={can}
                  navigate={navigate}
                  initialKind={filters.kind || "PUT"}
                  initialProduct={filters.product_id}
                />
              )}
            {page === "Stock Operations" && (
              <section>
                {can('inventory.move') && <OperationPanel source={source} can={can} act={act} version={version} initialId={filters.operation_id} />}
                {can("inventory.move") && (
                  <TechnicalDetails
                    title={text(
                      "Ghi nhận thủ công / chuyển / mượn / trả",
                      "Manual recording / move / borrow / return",
                    )}
                  >
                    <h3>{uiText("Ghi nhận giao dịch kho")}</h3>
                    <p>
                      {" "}
                      {uiText(
                        "Chỉ xác nhận sau khi kiểm tra hàng hóa thực tế. Để chỉnh tồn, mở Inventory → chi tiết sản phẩm → Inventory Adjustment. RETURN phải tham chiếu giao dịch BORROW.",
                      )}{" "}
                    </p>
                    <Form
                      disabled={!can("inventory.move") || busy}
                      fields={[
                        {
                          name: "kind",
                          options: [
                            "INBOUND",
                            "OUTBOUND",
                            "MOVE",
                            "BORROW",
                            "RETURN",
                          ],
                        },
                        number("item_id"),
                        number("quantity"),
                        number("from_location_id", true),
                        number("to_location_id", true),
                        number("borrow_id", true),
                        field("note"),
                      ]}
                      submit={(d) =>
                        mutate("inventory-transactions", "POST", {
                          ...d,
                          request_key: key(),
                        })
                      }
                    />
                  </TechnicalDetails>
                )}
              </section>
            )}
            {page === "Stock Operations" && !can("inventory.view") && (
              <p className="notice">
                {text(
                  "Cần quyền xem hàng hóa để chọn sản phẩm.",
                  "Inventory view permission is required to select a product.",
                )}
              </p>
            )}
            {page === "Sync" && can("ipc.view") && (
              <section>
                <p className="muted">
                  {text(
                    "Đã đồng bộ nghĩa là IPC đã nhận bản dữ liệu mới nhất từ máy chủ, không có nghĩa là giao dịch tại kho đã hoàn tất.",
                    "Synced means the IPC has the latest data from the Server. It does not mean warehouse transactions are complete.",
                  )}
                </p>
                <Table
                  rows={rows}
                  columns={[
                    "name",
                    "source_type",
                    "online",
                    "synchronized",
                    ...(rows.some((row) => row.pending_sync != null) ? ["pending_sync"] : []),
                    "last_sync",
                    "last_seen",
                  ]}
                  columnLabels={{
                    name: "IPC",
                    pending_sync: text("Bản ghi chờ đồng bộ", "Records pending sync"),
                  }}
                  onSelect={(row) =>
                    navigate("IPC Devices", { device_id: row.id })
                  }
                />
              </section>
            )}
            {page === "IPC Devices" && (
              <>
                <section>
                  <IPCDeviceTree
                    rows={rows}
                    api={api}
                    can={can}
                    onSelect={open}
                    onRackSelect={(row) => {
                      navigate("Racks", {
                        source_type: row.source_type,
                        ipc_id: row.ipc_id,
                        cabinet_id: row.cabinet_id,
                      });
                      setSelection(row);
                    }}
                  />
                </section>
                {selection && (
                  <DetailDrawer
                    title={selection.name}
                    onClose={() => setSelection(null)}
                  >
                    <p>
                      <Badge source={selection.source_type} />{" "}
                      <StatusBadge
                        value={
                          lookup.alarms?.some(
                            (a) => a.device_id === selection.id,
                          )
                            ? "Error"
                            : deviceStatus(selection)
                        }
                      />
                    </p>
                    <dl>
                      <div>
                        <dt>
                          {text("Bản ghi chờ đồng bộ", "Records pending sync")}
                        </dt>
                        <dd>{selection.pending_sync ?? "—"}</dd>
                      </div>
                      <div>
                        <dt>{text("Lỗi đang hoạt động", "Active errors")}</dt>
                        <dd>
                          {selection.active_errors ??
                            (lookup.alarms
                              ? lookup.alarms.filter(
                                  (a) => a.device_id === selection.id,
                                ).length
                              : "—")}
                        </dd>
                      </div>
                      <div>
                        <dt>{localeText("IPC")}</dt>
                        <dd>{selection.id}</dd>
                      </div>
                      <div>
                        <dt>{text("Nhóm tủ / Giá", "Cabinet groups / Racks")}</dt>
                        <dd>
                          {selection.cabinet_group_count} / {selection.racks}
                        </dd>
                      </div>
                      <div>
                        <dt>{text("Lần cuối kết nối", "Last seen")}</dt>
                        <dd>
                          {selection.last_seen
                            ? formatDateTime(selection.last_seen)
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt>{text("Đồng bộ", "Synchronization")}</dt>
                        <dd>
                          <StatusBadge
                            value={
                              selection.synchronized ? "Synced" : "Pending"
                            }
                          />
                        </dd>
                      </div>
                    </dl>
                    {lookup.alarmsError && (
                      <p className="error">
                        {text(
                          "Chưa xác minh được cảnh báo của IPC.",
                          "IPC alerts could not be verified.",
                        )}
                      </p>
                    )}
                    {lookup.groupsError && (
                      <p className="error">
                        {text(
                          "Chưa tải được danh sách nhóm tủ.",
                          "Cabinet group list could not be loaded.",
                        )}
                      </p>
                    )}
                    {can("cabinet.view", selection.source_type) && (
                      <Table
                        rows={lookup.groups || []}
                        columns={[
                          "name",
                          "racks",
                        ]}
                        columnLabels={{
                          name: text("Nhóm tủ", "Cabinet group"),
                          racks: text("Số giá", "Racks"),
                        }}
                        onSelect={(r) =>
                          navigate("Cabinets", {
                            cabinet_id: r.id,
                            ipc_id: selection.id,
                          })
                        }
                      />
                    )}
                    {can("ipc.manage", selection.source_type) && (
                      <Form
                        fields={[
                          field("name"),
                          {
                            name: "enabled",
                            type: "boolean",
                            options: ["true", "false"],
                          },
                        ]}
                        initial={selection}
                        submit={(d) =>
                          mutate("ipcs", "PATCH", {
                            ...d,
                            device_id: selection.id,
                          })
                        }
                      />
                    )}
                    <TechnicalDetails>
                      <Table
                        rows={[selection]}
                        columns={[
                          "id",
                          "mqtt_connected",
                          "serial_connected",
                          "last_sync",
                          "enabled",
                        ]}
                      />
                    </TechnicalDetails>
                  </DetailDrawer>
                )}
                {can("ipc.manage") && (
                  <section>
                    <TechnicalDetails title={uiText("Đăng ký IPC")}>
                      <Form
                        fields={[
                          field("device_id"),
                          field("name"),
                          {
                            name: "source_type",
                            options: ["REAL", "SIMULATION"],
                          },
                        ]}
                        initial={{
                          source_type: source === "ALL" ? "REAL" : source,
                        }}
                        submit={(d) =>
                          act(async () => {
                            await api("ipcs", "POST", d);
                          })
                        }
                      />
                    </TechnicalDetails>
                  </section>
                )}
              </>
            )}
            {["Cabinets", "Racks"].includes(page) && (
              <>
                <section>
                  <RackFilters
                    api={api}
                    source={source}
                    filters={filters}
                    onChange={setFilters}
                  />
                  <DeviceTree rows={rows} onSelect={open} />
                </section>
                {selection && (
                  <DetailDrawer
                    title={selection.name}
                    onClose={() => setSelection(null)}
                  >
                    <p className="muted">
                      {selection.ipc_id} / {selection.cabinet}
                    </p>
                    <p>
                      <Badge source={selection.source_type} />{" "}
                      <StatusBadge value={deviceStatus(selection)} />
                    </p>
                    {selection.address != null && (
                      <FaultDetails
                        key={selection.id}
                        racks={[selection]}
                        api={api}
                        can={can}
                      />
                    )}
                    <TechnicalDetails>
                      <dl>
                        {[
                          "temperature",
                          "humidity",
                          "weight",
                          "smoke",
                          "movement_speed",
                          "displacement",
                          "is_hard_locked",
                          "is_endpoint",
                          "is_obstructed",
                          "is_overload_motor",
                          "is_skewed",
                        ].map((k) => (
                          <div key={k}>
                            <dt>{fieldText(k)}</dt>
                            <dd>
                              {[
                                "error",
                                "error_message",
                                "message",
                                "sync_error",
                              ].includes(k) ? (
                                errorText(selection[k])
                              ) : [
                                  "status",
                                  "status",
                                  "kind",
                                  "severity",
                                  "execution_state",
                                ].includes(k) ? (
                                statusText(selection[k])
                              ) : (
                                <Value value={selection[k]} />
                              )}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </TechnicalDetails>
                    <RackCommands
                      key={selection.id}
                      rack={selection}
                      api={api}
                      allowed={can("cabinet.control", selection.source_type)}
                    />
                    <p className="muted">
                      {text(
                        "Lệnh cần được phê duyệt tại IPC trước khi giá di chuyển. Gửi lệnh thành công chưa có nghĩa là giá đã di chuyển.",
                        "The command must be approved at the IPC before the rack moves. A sent command does not mean the rack has moved.",
                      )}
                    </p>
                  </DetailDrawer>
                )}
                <OperationPanel
                  initialId={filters.operation_id}
                  source={source}
                  can={can}
                  act={act}
                  version={version}
                />
                {can("ipc.manage") && (
                  <section>
                    <TechnicalDetails title={uiText("Cấu hình tủ / rack")}>
                      <Form
                        fields={[
                          number("id"),
                          field("name"),
                          { name: "area", optional: true },
                          { name: "description", optional: true },
                        ]}
                        submit={(d) => mutate("cabinets", "PATCH", d)}
                      />
                      <h3>{uiText("Phân công tủ cho IPC")}</h3>
                      <Form
                        fields={[
                          number("cabinet_id"),
                          { name: "device_id", optional: true },
                        ]}
                        submit={(d) => mutate("assignments", "POST", d)}
                      />
                    </TechnicalDetails>
                  </section>
                )}
              </>
            )}
            {page === "Environment" && (
              <section className="environment-panel">
                <Form
                  key={JSON.stringify([filters, data === null])}
                  initial={{
                    ...filters,
                    ...Object.fromEntries(
                      ["from", "to"]
                        .filter((k) => filters[k])
                        .map((k) => [k, localDateTime(filters[k])]),
                    ),
                  }}
                  fields={[
                    {
                      name: "ipc_id",
                      label: "IPC",
                      empty: "Tất cả",
                      optional: true,
                      options: [
                        ...new Set(
                          rows.map((row) => row.device_id).filter(Boolean),
                        ),
                      ],
                    },
                    {
                      name: "cabinet_id",
                      label: "Nhóm tủ",
                      empty: "Tất cả",
                      optional: true,
                      options: [
                        ...new Map(
                          rows
                            .filter((row) => row.cabinet_id)
                            .map((row) => [
                              row.cabinet_id,
                              {
                                value: row.cabinet_id,
                                label:
                                  (row.location && shortLocation(row.location).split(" / ")[0]) ||
                                  row.cabinet_code ||
                                  localeTemplate("Cabinet {0}", row.cabinet_index),
                              },
                            ]),
                        ).values(),
                      ],
                    },
                    {
                      name: "rack_id",
                      label: "field.rack",
                      empty: "Tất cả",
                      optional: true,
                      options: [
                        ...new Map(
                          rows
                            .filter((row) => row.rack_id)
                            .map((row) => [
                              row.rack_id,
                              {
                                value: row.rack_id,
                                label:
                                  (row.location && shortLocation(row.location)) ||
                                  localeTemplate("Rack {0}", row.rack_index ?? row.rack_id),
                              },
                            ]),
                        ).values(),
                      ],
                    },
                    // The other views show the latest readings only.
                    ...(filters.ui_mode === "history"
                      ? ["from", "to"].map((name) => ({
                          name,
                          type: "datetime-local",
                          optional: true,
                        }))
                      : []),
                  ]}
                  label={uiText("Lọc dữ liệu")}
                  submit={(d) => {
                    for (const k of ["from", "to"])
                      if (d[k]) d[k] = new Date(d[k]).toISOString();
                    setFilters((previous) => ({
                      ...Object.fromEntries(
                        Object.entries(previous).filter(([key]) =>
                          key.startsWith("ui_"),
                        ),
                      ),
                      ...Object.fromEntries(
                        Object.entries(d).filter(([, v]) => v),
                      ),
                    }));
                  }}
                />
                {["ipc_id", "cabinet_id", "rack_id", "from", "to"].some((k) => filters[k]) && (
                  <button
                    type="button"
                    className="secondary"
                    style={{ justifySelf: "start" }}
                    onClick={() =>
                      setFilters((previous) =>
                        Object.fromEntries(
                          Object.entries(previous).filter(([k]) => k.startsWith("ui_")),
                        ),
                      )
                    }
                  >
                    <Icon name="close" />
                    {text("Xóa lọc", "Clear filters")}
                  </button>
                )}
                <div className="environment-content">
                {filters.ui_mode !== "history" ? (
                  <EnvironmentViews
                    rows={rows}
                    mode={filters.ui_mode || "overview"}
                  />
                ) : (
                  <MeasurementHistory
                    rows={rows}
                    metric={filters.ui_metric || "temperature"}
                    onMetric={(metric) =>
                      setFilters((previous) => ({
                        ...previous,
                        ui_metric: metric,
                      }))
                    }
                  />
                )}
                </div>
              </section>
            )}
            {page === "Alarms" && (
              <section>
                {/* Maintenance derives its own list from every loaded alert. */}
                {filters.ui_mode !== "maintenance" && <div className="filter-bar alert-filters">
                <label>
                  {uiText("Alarm status")}
                <select
                  aria-label={uiText("Alarm status")}
                  value={filters.active || ""}
                  onChange={(e) =>
                    setFilters((previous) => ({
                      ...previous,
                      active: e.target.value,
                    }))
                  }
                >
                  <option value="">{uiText("Tất cả trạng thái")}</option>
                  <option value="true">{uiText("Active")}</option>
                  <option value="false">{uiText("Cleared")}</option>
                </select>
                </label>
                  {[
                    ["ui_severity", "severity", text("Mức độ", "Severity")],
                    ["ui_location", "location", text("Vị trí", "Location")],
                    [
                      "ui_alarmtype",
                      "code",
                      text("Loại cảnh báo", "Alert type"),
                    ],
                  ].map(([key, field, label]) => (
                    <label key={key}>
                      {label}
                      <select
                        value={filters[key] || ""}
                        onChange={(event) =>
                          setFilters((previous) => ({
                            ...previous,
                            [key]: event.target.value,
                          }))
                        }
                      >
                        <option value="">{text("Tất cả", "All")}</option>
                        {[
                          ...new Set(
                            (Array.isArray(data) ? data : [])
                              .map((row) => row[field])
                              .filter(Boolean),
                          ),
                        ].map((value) => (
                          <option key={value} value={value}>{field === 'severity' ? systemText(value) : field === 'code' ? systemText(value, 'alarm') : value}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>}
                {filters.ui_mode === "maintenance" ? (
                  <MaintenanceView rows={rows} onSelect={setSelection} />
                ) : (
                  <>
                    {" "}
                    <Table
                      rows={rows}
                      columns={[
                        "severity",
                        "code",
                        "location",
                        "source_type",
                        "active",
                        "created_at",
                      ]}
                      columnLabels={{
                        code: text("Loại cảnh báo", "Alert type"),
                        active: text("Trạng thái", "Status"),
                        created_at: text("Thời gian", "Time"),
                      }}
                      empty={
                        ["active", "ui_severity", "ui_location", "ui_alarmtype", "alert_id"].some((k) => filters[k])
                          ? undefined
                          : text(
                              "Chưa có cảnh báo nào. Cảnh báo sẽ hiện ở đây khi thiết bị báo lỗi hoặc số đo vượt ngưỡng.",
                              "No alerts yet. Alerts appear here when a device reports a fault or a reading exceeds its limit.",
                            )
                      }
                      actions={(r) => (
                        <>
                          <button
                            className="secondary"
                            onClick={() => setSelection(r)}
                          >
                            {text("Xem chi tiết", "View details")}
                          </button>
                          {r.acknowledged_at ? (
                            <span className="muted">{text("Đã tiếp nhận", "Acknowledged")}</span>
                          ) : can("alarm.acknowledge", r.source_type) && (
                            <button
                              className="secondary"
                              disabled={busy}
                              onClick={() =>
                                mutate(
                                  `alarms/${r.id}/acknowledge`,
                                  "POST",
                                  {},
                                ).catch(() => {})
                              }
                            >
                              {text("Tiếp nhận cảnh báo", "Acknowledge alert")}
                            </button>
                          )}
                        </>
                      )}
                    />
                  </>
                )}
              </section>
            )}
            {page === "Alarms" && selection && (
              <DetailDrawer
                title={systemText(selection.code, "alarm")}
                onClose={() => setSelection(null)}
              >
                <p>
                  <StatusBadge value={selection.source_type} />{" "}
                  <StatusBadge value={selection.severity} />{" "}
                  <StatusBadge value={selection.active ? "Active" : "Cleared"} />
                </p>
                <p>
                  {(selection.location && shortLocation(selection.location)) ||
                    `${selection.device_id} / Rack ${selection.rack_index ?? "—"}`}
                </p>
                <p>{formatDateTime(selection.created_at)}</p>
                <p>
                  {selection.active
                    ? text(
                        "Cảnh báo đang hoạt động. Kiểm tra khu vực bị ảnh hưởng và xử lý nguyên nhân tại thiết bị. Tiếp nhận cảnh báo không tự xóa lỗi.",
                        "Active alert. Inspect the affected area and resolve the cause at the device. Acknowledging does not clear the fault.",
                      )
                    : text(
                        "Cảnh báo đã kết thúc. Kiểm tra thiết bị trước khi tiếp tục thao tác.",
                        "Alert has cleared. Check the device before continuing.",
                      )}
                </p>
                {can("ipc.view", selection.source_type) && (
                  <button
                    onClick={() =>
                      navigate("IPC Devices", {
                        device_id: selection.device_id,
                      })
                    }
                  >
                    {text("Xem thiết bị", "View device")}
                  </button>
                )}
                <TechnicalDetails>
                  <Value value={selection} />
                </TechnicalDetails>
              </DetailDrawer>
            )}
            {page === "Inventory" && (
              <Inventory
                api={api}
                source={source}
                setSource={setSource}
                session={session}
                can={can}
                version={version}
                navigate={navigate}
                initialProduct={filters.product_id}
                initialStockStatus={filters.stock_status}
              />
            )}
            {page === "Storage Map" && (
              <>
                <section>
                  <p className="legend">
                    {uiText("○ Empty · ● Occupied · ▣ Reserved")}
                  </p>
                  {Object.entries(
                    Object.groupBy(
                      rows,
                      (r) =>
                        `${systemText(r.source_type)} · ${r.area || text('Khu vực chưa đặt tên', 'Unnamed area')} / ${r.cabinet} / ${r.rack} / ${r.shelf}`,
                    ),
                  ).map(([group, locations]) => (
                    <div className="storage-group" key={group}>
                      <h3>{group}</h3>
                      <div className="positions">
                        {locations.map((r) => (
                          <button
                            className={"position " + r.status}
                            key={r.id}
                            onClick={() => setSelection(r)}
                          >
                            <Badge source={r.source_type} />
                            <strong>{r.code}</strong>
                            <span>{uiText(r.status)}</span>
                            <small>#{r.id}</small>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                  {!rows.length && (
                    <p className="empty">
                      {uiText("Chưa cấu hình vị trí lưu trữ.")}
                    </p>
                  )}
                  {selection && (
                    <DetailDrawer
                      title={selection.code}
                      onClose={() => setSelection(null)}
                    >
                      <h3>
                        {selection.code}{" "}
                        <Badge source={selection.source_type} />
                      </h3>
                      <Table
                        rows={selection.goods}
                        columns={["item_id", "item__name", "quantity"]}
                      />
                      <button
                        disabled={
                          !can("inventory.update", selection.source_type) ||
                          busy
                        }
                        onClick={() =>
                          mutate("storage-locations", "PATCH", {
                            id: selection.id,
                            reserved: selection.status !== "reserved",
                          })
                            .then((r) => setSelection(r))
                            .catch(() => {})
                        }
                      >
                        {selection.status === "reserved"
                          ? uiText("Bỏ giữ chỗ")
                          : uiText("Giữ chỗ")}
                      </button>
                    </DetailDrawer>
                  )}
                </section>
                {can("inventory.create") && (
                  <section>
                    <h2>{uiText("Thêm vị trí theo topology")}</h2>
                    <label>
                      {" "}
                      {uiText("Loại")}{" "}
                      <select
                        value={master}
                        onChange={(e) => setMaster(e.target.value)}
                      >
                        <option value="shelves">
                          {uiText("Shelf / Compartment")}
                        </option>
                        <option value="bins">{uiText("Position")}</option>
                      </select>
                    </label>
                    <Form
                      key={master}
                      fields={
                        master === "shelves"
                          ? [number("rack_id"), field("code"), number("level")]
                          : [
                              number("shelf_id"),
                              field("code"),
                              number("capacity"),
                            ]
                      }
                      submit={(d) => mutate(master, "POST", d)}
                    />
                  </section>
                )}
              </>
            )}
            {page === "Transactions" && (
              <section>
                {can("inventory.move") && (
                  <HeaderActions>
                    <button onClick={() => navigate("Stock Operations")}>
                      <Icon name="stock-transfer" />
                      {text("Nhập / xuất hàng", "Receive / issue stock")}
                    </button>
                  </HeaderActions>
                )}
                <RecordBrowser rows={rows} kind="transactions" />
              </section>
            )}
            {page === "Audit Logs" && (
              <section>
                <RecordBrowser rows={rows} kind="audit" />
              </section>
            )}
            {page === "Users" && <AccountManagement rows={rows} roles={lookup.roles || []} session={session} api={api}
              onSaved={(id, saved) => setData(current => saved
                ? current.some(row => row.id === id) ? current.map(row => row.id === id ? saved : row) : [...current, saved]
                : current.filter(row => row.id !== id))} />}
            {page === "Roles & Permissions" && (
              <RoleManagement rows={rows} session={session} api={api} onSaved={saved => {
                setData(current => current.some(row => row.id === saved.id)
                  ? current.map(row => row.id === saved.id ? saved : row)
                  : [...current, saved]);
              }} />
            )}
            {page === "Settings" && data && (
              <section>
                <SettingsPanel
                  data={data}
                  submit={(d) => mutate("settings", "PATCH", d)}
                  isAdmin={session.role === "Admin"}
                />
              </section>
            )}
          </>
        )}
        {["Environment", "Alarms", "Transactions", "Audit Logs"].includes(
          page,
        ) &&
          (Number(filters.offset || 0) > 0 ||
            (Array.isArray(data) && data.length >= 200)) && (
            <div className="toolbar">
              <button
                className="secondary"
                disabled={!Number(filters.offset || 0)}
                onClick={() =>
                  setFilters({
                    ...filters,
                    offset: Math.max(0, Number(filters.offset || 0) - 200),
                  })
                }
              >
                {" "}
                {uiText("Trang trước")}{" "}
              </button>
              <span>
                {" "}
                {uiText("Trang")}{" "}
                {Math.floor(Number(filters.offset || 0) / 200) + 1}
              </span>
              <button
                className="secondary"
                disabled={!Array.isArray(data) || data.length < 200}
                onClick={() =>
                  setFilters({
                    ...filters,
                    offset: Number(filters.offset || 0) + 200,
                  })
                }
              >
                {" "}
                {uiText("Trang sau")}{" "}
              </button>
            </div>
          )}
      </main>
    </Navigation>
    </HeaderSlot.Provider>
  );
}
function permissionLabel(permission, language) {
  const [module, action] = permission.split(".");
  const modules = {
    inventory: ["Kho hàng", "Inventory"],
    ipc: ["IPC", "IPC"],
    cabinet: ["Tủ & rack", "Cabinets & racks"],
    environment: ["Môi trường", "Environment"],
    alarm: ["Cảnh báo", "Alerts"],
    audit: ["Nhật ký", "Activity"],
    user: ["Người dùng", "Users"],
    role: ["Vai trò", "Roles"],
    system: ["Cấu hình", "Settings"],
    dashboard: ["Tổng quan", "Dashboard"],
  };
  const actions = {
    view: ["Xem", "View"],
    manage: ["Quản lý", "Manage"],
    move: ["Nhập / xuất", "Receive / issue"],
    operate: ["Điều khiển", "Operate"],
    acknowledge: ["Tiếp nhận", "Acknowledge"],
    adjust: ["Điều chỉnh tồn", "Adjust stock"],
  };
  Object.assign(actions, {
    create: ["Tạo", "Create"],
    update: ["Cập nhật", "Update"],
    delete: ["Xóa", "Delete"],
    control: ["Điều khiển", "Control"],
  });
  const index = language === "en" ? 1 : 0;
  return `${modules[module]?.[index] || module} · ${actions[action]?.[index] || action}`;
}

function OperationPanel({ source, can, act, version, initialId }) {
  useLanguage();
  const [rows, setRows] = useState([]),
    [error, setError] = useState(""),
    [selected, setSelected] = useState(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      api("operations?source_type=" + source)
        .then((r) => {
          if (live) {
            setRows(r);
            setSelected(
              (previous) =>
                r.find(
                  (row) => String(row.id) === String(previous?.id || initialId),
                ) || null,
            );
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(e);
        });
    setSelected(null);
    load();
    const timer = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [source, version, initialId]);
  return (
    <div className="operation-panel">
      <h2>{uiText("Trạng thái thao tác thiết bị")}</h2>
      {error && <p className="error">{errorText(error)}</p>}
      {selected && (
        <>
          <h3>
            {uiText("Xác nhận kết quả")}: {systemText(selected.kind, "kind")}
            {selected.item__name && ` · ${selected.item__name} × ${selected.quantity}`}
            {selected.rack__name && ` · ${selected.rack__cabinet__name} / ${selected.rack__name}`}
          </h3>
          {!["sent", "uncertain", "expired"].includes(selected.state) ? (
            <p className="muted">{["confirmed", "failed", "cancelled"].includes(selected.state) ? uiText("Lệnh đã có kết quả, không cần xác nhận.") : uiText("Lệnh chưa tới thiết bị. Chờ IPC phản hồi rồi mới xác nhận.")}</p>
          ) : <Form
            disabled={
              !can(
                selected.kind &&
                  ["PUT", "PICK", "ADJUST"].includes(selected.kind)
                  ? "inventory.move"
                  : "cabinet.control",
                selected.source_type,
              )
            }
            fields={[
              field("note"),
              {
                name: "success",
                label: "field.result",
                empty: "Chọn kết quả",
                type: "boolean",
                options: [
                  { value: "true", label: uiText("Thành công") },
                  { value: "false", label: uiText("Không thành công") },
                ],
              },
            ]}
            submit={(d) =>
              act(() => api(`operations/${selected.id}/confirm`, "POST", d))
            }
          />}
        </>
      )}
      {(rows.length > 0 || !error) && <Table
        rows={rows.map((row) => ({
          ...row,
          location: row.rack__name
            ? shortLocation(`${row.device_id} / ${row.rack__cabinet__name} / ${row.rack__name}`)
            : row.device_id,
          goods: row.item__name && `${row.item__name} × ${row.quantity}`,
        }))}
        columns={[
          "created_at",
          "kind",
          ...(rows.some((row) => row.item__name) ? ["goods"] : []),
          "location",
          "source_type",
          "execution_state",
        ]}
        columnLabels={{
          created_at: uiText("Thời gian"),
          kind: uiText("Loại"),
          goods: uiText("dashboardActivity.product"),
          location: uiText("Location"),
          execution_state: uiText("field.status"),
        }}
        empty="Chưa có lệnh nào. Lệnh nhập, xuất hoặc điều khiển giá sẽ hiện ở đây sau khi gửi."
        onSelect={setSelected}
      />}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
