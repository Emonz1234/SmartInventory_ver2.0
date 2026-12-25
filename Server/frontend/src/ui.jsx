import { formatNumber as displayNumber } from "./i18n";
import { formatDateTime } from "./i18n";
import {
  t as uiText,
  errorText,
  statusText,
  useLanguage,
  fieldText,
} from "./i18n";
import { formatNumber, systemText } from "./i18n";
import React, { createContext, useContext, useState, useRef, useEffect, useId } from "react";
import { createPortal } from "react-dom";

export function Icon({ name = "grid" }) {
  const paths = {
    grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    box: "M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10",
    device: "M4 3h16v14H4z M8 21h8 M12 17v4",
    climate: "M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0 M12 8v9",
    activity: "M2 12h5l3-8 4 16 3-8h5",
    users:
      "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-3a7 7 0 0 1 14 0v3 M17 4a4 4 0 0 1 0 8 M19 15a6 6 0 0 1 3 6",
    list: "M8 5h13 M8 12h13 M8 19h13 M3 5h1 M3 12h1 M3 19h1",
    settings: "M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6",
    collapse: "M9 4H3v16h6 M21 12H11 M15 8l-4 4 4 4",
    product: "M4 7l8-4 8 4v10l-8 4-8-4z M4 7l8 4 8-4 M12 11v10 M8 5l8 4",
    categories: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M17.5 14l4 7h-8z",
    "stock-transfer": "M3 7h17 M16 3l4 4-4 4 M21 17H4 M8 13l-4 4 4 4",
    receipt: "M5 3h14v18l-3-2-4 2-4-2-3 2z M8 7h8 M8 11h8 M8 15h5",
    hierarchy: "M9 3h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 8v4 M6 16v-4h12v4",
    wrench: "M14 5a6 6 0 0 0-7 7l-4 4a3 3 0 0 0 4 4l4-4a6 6 0 0 0 8-7l-4 4-4-4 4-4z",
    sensor: "M9 9h6v6H9z M9 3a9 9 0 0 0-6 6 M15 3a9 9 0 0 1 6 6 M3 15a9 9 0 0 0 6 6 M21 15a9 9 0 0 1-6 6 M7 7l-1 1 M17 7l1 1 M7 17l-1-1 M17 17l1-1",
    "environment-alert": "M4 17h16l-2-4V9a6 6 0 0 0-12 0v4z M10 21h4 M12 7v4 M12 14h.01",
    "chart-history": "M3 3v18h18 M6 15l4-5 4 3 6-7 M16 6h4v4",
    alert: "M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3z M12 9v4 M12 17h.01",
    sync: "M20 7a8 8 0 0 0-14-2L3 8 M3 3v5h5 M4 17a8 8 0 0 0 14 2l3-3 M16 16h5v5",
    clipboard: "M8 5H5v16h14V5h-3 M8 3h8v4H8z M8 11h8 M8 15h8 M8 18h5",
    user: "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M4 21v-2a8 8 0 0 1 16 0v2",
    plus: "M12 5v14 M5 12h14",
    inbound: "M12 3v12 M7 10l5 5 5-5 M4 20h16",
    outbound: "M12 15V3 M7 8l5-5 5 5 M4 20h16",
    search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14 M16 16l5 5",
    filter: "M3 5h18l-7 8v6l-4 2v-8z",
    close: "M6 6l12 12 M18 6L6 18",
    edit: "M4 20h4L19 9l-4-4L4 16z M13 7l4 4",
    trash: "M4 7h16 M9 7V4h6v3 M6 7l1 14h10l1-14 M10 11v6 M14 11v6",
    details: "M12 5C6 5 2 12 2 12s4 7 10 7 10-7 10-7-4-7-10-7 M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
    shield: "M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6",
  };
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] || paths.grid} />
    </svg>
  );
}
export function StatusBadge({ value, className = "" }) {
  useLanguage();
  if (value === null || value === undefined || value === "")
    return <span className="muted">—</span>;
  const text = String(value);
  const label = systemText(text);
  const icon = {
    Error: "✕",
    Critical: "✕",
    Fault: "✕",
    Warning: "⚠",
    Offline: "○",
    Unconfirmed: "○",
    Pending: "◷",
    Syncing: "◷",
    Maintenance: "⚒",
    Ready: "●",
    Online: "●",
    Normal: "●",
    Synced: "●",
    Cleared: "●",
  }[text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()];
  return (
    <span
      className={
        "inv-chip ui-status " +
        text.toLowerCase().replaceAll(" ", "-") +
        " " +
        (label.length <= 28 ? "compact-status " : "") +
        className
      }
    >
      {icon && (
        <span className="status-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {label}
    </span>
  );
}
export function SourceBadge({ source }) {
  useLanguage();
  return source ? <StatusBadge value={source} /> : null;
}
export function TableDateTime({ value }) {
  useLanguage();
  const full = formatDateTime(value);
  if (full === "—") return full;
  return (
    <time className="table-date-time" dateTime={String(value)} title={full}>
      <span>
        {formatDateTime(value, {
          hour: undefined,
          minute: undefined,
          second: undefined,
        })}
      </span>
      <span className="muted">
        {formatDateTime(value, {
          year: undefined,
          month: undefined,
          day: undefined,
        })}
      </span>
    </time>
  );
}

/** Cabinet names already start with their IPC, so "IPC01 / IPC01 - Group 1" says it twice. */
export const shortLocation = (value) =>
  value.replace(/(^|→ )(\S+) \/ (?=\2 - )/g, "$1");
function TableLocation({ value }) {
  if (typeof value !== "string") return value ?? "—";
  return (
    <span className="table-location">
      {shortLocation(value).split(/(\s*\/\s*|\s*→\s*)/).map((part, index) =>
        index % 2 ? (
          <React.Fragment key={index}>
            {part}
            <wbr />
          </React.Fragment>
        ) : (
          <span className="location-segment" key={index}>
            {part}
          </span>
        ),
      )}
    </span>
  );
}
export function EmptyState({
  children = "Không có dữ liệu phù hợp với bộ lọc.",
}) {
  useLanguage();
  return <div className="empty">{uiText(children)}</div>;
}
export function LoadingState({ children = "Đang tải…" }) {
  useLanguage();
  return (
    <div className="loading-state" role="status">
      <span className="status-dot" />
      {uiText(children)}
    </div>
  );
}
export function ErrorState({ children, retry }) {
  useLanguage();
  return (
    <div className="error" role="alert">
      {uiText(children)}
      {retry && (
        <button className="secondary" onClick={retry}>
          {" "}
          {uiText("Thử lại")}{" "}
        </button>
      )}
    </div>
  );
}
export function KpiCard({ label, value }) {
  useLanguage();
  return (
    <article>
      <span>{uiText(label)}</span>
      <strong>{uiText(value)}</strong>
    </article>
  );
}
export function PageHeader({ title, group, children }) {
  return (
    <header className="page-header">
      <div className="page-title">
        {group && <p className="page-group">{group}</p>}
        <h1>{title}</h1>
      </div>
      <div className="page-tools">{children}</div>
    </header>
  );
}
/** The page header's slot for the buttons of the page below it. */
export const HeaderSlot = createContext(null);
export function HeaderActions({ children }) {
  const slot = useContext(HeaderSlot);
  return slot && createPortal(children, slot);
}
export function TechnicalDetails({ children, title }) {
  const language = useLanguage();
  return (
    <details className="technical-details">
      <summary>
        {title ||
          (language === "en" ? "Technical information" : "Thông tin kỹ thuật")}
      </summary>
      <div>{children}</div>
    </details>
  );
}
export function DetailDrawer({ title, children, onClose }) {
  const language = useLanguage(),
    ref = useRef(null),
    opener = useRef(document.activeElement);
  useEffect(() => {
    ref.current.show();
    ref.current.querySelector("button")?.focus();
    return () => opener.current?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      className="detail-drawer"
      aria-label={title}
      onCancel={onClose}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="drawer-heading">
        <h2>{title}</h2>
        <button className="secondary" onClick={onClose}>
          {language === "en" ? "Close" : "Đóng"} ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function SearchBar({
  value,
  onChange,
  placeholder = "Tìm trong bảng…",
}) {
  useLanguage();
  return (
    <input
      type="search"
      aria-label={uiText("Tìm trong bảng")}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={uiText(placeholder)}
    />
  );
}
/** Main filters stay visible; `more` opens below them. `count` is how many of `more` are active,
    and `onClear` is given only while something is filtered. */
export function FilterPanel({ children, more, count, onClear, tools }) {
  const english = useLanguage() === "en";
  const [open, setOpen] = useState(false);
  return (
    <div className="filter-panel">
      <div className="filter-row">
        {children}
        <button
          type="button"
          className="secondary"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name="filter" />
          {english ? "Filters" : "Bộ lọc"}
          {count > 0 && <span className="filter-count">{count}</span>}
        </button>
        {onClear && (
          <button type="button" className="secondary" onClick={onClear}>
            <Icon name="close" />
            {english ? "Clear filters" : "Xóa lọc"}
          </button>
        )}
        {tools}
      </div>
      {open && <div className="filter-more">{more}</div>}
    </div>
  );
}
export function FilterBar({ children }) {
  return <div className="filter-bar">{children}</div>;
}
// Native modal dialogs provide focus trapping and inert background content.
export function Modal({
  title,
  children,
  onClose,
  busy = false,
  className = "",
}) {
  const ref = useRef(null),
    opener = useRef(document.activeElement),
    titleId = useId();
  useEffect(() => {
    const node = ref.current;
    node.showModal();
    return () => {
      node.close();
      if (opener.current?.isConnected)
        opener.current.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`role-modal ${className}`}
      aria-labelledby={titleId}
      aria-busy={busy}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget || busy) return;
        const box = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom
        )
          onClose();
      }}
    >
      <header className="role-modal-heading">
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="secondary"
          aria-label={uiText("Close dialog")}
          disabled={busy}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({ message, onCancel, onConfirm }) {
  useLanguage();
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="confirm-title"
      onCancel={onCancel}
    >
      <h2 id="confirm-title">{uiText("Xác nhận thao tác")}</h2>
      <p>{uiText(message)}</p>
      <div className="actions">
        <button className="secondary" onClick={onCancel} autoFocus>
          {" "}
          {uiText("Hủy")}{" "}
        </button>
        <button className="success-action" onClick={onConfirm}>{uiText("Xác nhận")}</button>
      </div>
    </dialog>
  );
}
export function ConfirmButton({ message, onClick, children, ...props }) {
  useLanguage();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button {...props} onClick={() => setOpen(true)}>
        {uiText(children)}
      </button>
      {open && (
        <ConfirmDialog
          message={uiText(message)}
          onCancel={() => setOpen(false)}
          onConfirm={() => {
            setOpen(false);
            if (!props.disabled) onClick();
          }}
        />
      )}
    </>
  );
}
export function Pagination({ page, total, size, onChange }) {
  useLanguage();
  const count = Math.max(1, Math.ceil(total / size));
  if (count === 1) return null;
  return (
    <div className="pagination">
      <span>
        {total} {uiText("kết quả · Trang")} {page + 1}/{count}
      </span>
      <div>
        <button
          className="secondary"
          disabled={!page}
          onClick={() => onChange(page - 1)}
        >
          {" "}
          {uiText("Trước")}{" "}
        </button>
        <button
          className="secondary"
          disabled={page + 1 >= count}
          onClick={() => onChange(page + 1)}
        >
          {" "}
          {uiText("Sau")}{" "}
        </button>
      </div>
    </div>
  );
}
export function DataTable({
  rows = [],
  columns,
  onSelect,
  actions,
  renderValue = (value) =>
    value == null
      ? "—"
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value),
  columnLabels = {},
  empty = "Chưa có dữ liệu.",
}) {
  useLanguage();
  const [query, setQuery] = useState(""),
    [sort, setSort] = useState(null),
    [page, setPage] = useState(0);
  const [size, setSize] = useState(10);
  const filtered = rows.filter((r) =>
    columns.some((c) =>
      JSON.stringify(r[c] ?? "")
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
    ),
  );
  const sorted = sort
    ? [...filtered].sort((a, b) => {
        const av = a[sort.key],
          bv = b[sort.key];
        const order =
          typeof av === "number" && typeof bv === "number"
            ? av - bv
            : String(av ?? "").localeCompare(String(bv ?? ""), undefined, {
                numeric: true,
              });
        return order * sort.direction;
      })
    : [...filtered].sort(
        (a, b) =>
          (a.source_type === "SIMULATION" ? 1 : 0) -
          (b.source_type === "SIMULATION" ? 1 : 0),
      );
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(sorted.length / size) - 1),
  );
  const label = (c) => columnLabels[c] || fieldText(c);
  const numeric = (c) => rows.some((row) => typeof row[c] === "number");
  const columnClass = (c) => `column-${c}${numeric(c) ? " numeric-cell" : ""}`;
  const value = (r, c) => {
    if (c === "location" && typeof r[c] === "string")
      return <TableLocation value={r[c]} />;
    if (["kind", "action", "resource"].includes(c) && r[c])
      return systemText(r[c], c);
    if (c === "code" && ("severity" in r || "active" in r))
      return systemText(r[c], "alarm");
    if (c === "is_active" && typeof r[c] === "boolean")
      return (
        <StatusBadge
          className="account-status"
          value={r[c] ? "Active" : "Inactive"}
        />
      );
    if (c === "role_names" && Array.isArray(r[c]))
      return r[c].join(", ") || "—";
    if (["error", "error_message", "sync_error", "message"].includes(c) && r[c])
      return errorText(r[c]);
    if (c === "source_type") return <SourceBadge source={r[c]} />;
    if (c === "active" && typeof r[c] === "boolean")
      return <StatusBadge value={r[c] ? "Active" : "Cleared"} />;
    if (
      ["online", "mqtt_connected", "serial_connected", "synchronized"].includes(
        c,
      ) &&
      typeof r[c] === "boolean"
    )
      return (
        <StatusBadge
          value={
            r[c]
              ? c === "synchronized"
                ? "Synced"
                : c === "online"
                  ? "Online"
                  : "Connected"
              : c === "synchronized"
                ? "Pending"
                : c === "online"
                  ? "Offline"
                  : "Disconnected"
          }
        />
      );
    if (
      [
        "state",
        "status",
        "severity",
        "result",
        "kind",
        "execution_state",
        "operation_status",
        "sync_status",
      ].includes(c) &&
      typeof r[c] === "string"
    )
      return <StatusBadge value={r[c]} />;
    if (r[c] && typeof r[c] === "object")
      return (
        <details className="raw-detail">
          <summary>{uiText("Chi tiết")}</summary>
          {renderValue(r[c])}
        </details>
      );
    if (
      (c.startsWith("last_") || c.endsWith("_at")) &&
      r[c] &&
      !Number.isNaN(Date.parse(r[c]))
    )
      return <TableDateTime value={r[c]} />;
    return typeof r[c] === "number" &&
      !["id", "rack_id", "device_id", "address", "cabinet_id"].includes(c)
      ? formatNumber(r[c])
      : renderValue(r[c]);
  };
  if (!rows.length) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className="data-table">
      <FilterBar>
        <SearchBar
          value={query}
          onChange={(v) => {
            setQuery(v);
            setPage(0);
          }}
        />
        <label className="table-page-size">
          {uiText("Rows per page:")}
          <select
            value={size}
            onChange={(event) => {
              setSize(Number(event.target.value));
              setPage(0);
            }}
          >
            {[5, 10, 20, 50].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <span className="muted">
          {displayNumber(filtered.length)} {uiText("kết quả")}
        </span>
      </FilterBar>
      {sorted.length ? (
        <div className="table-scroll">
          <table
            className="server-data-table"
            style={{
              "--table-column-count": columns.length + (actions ? 1 : 0),
            }}
          >
            <colgroup>
              {columns.map((c) => (
                <col key={c} className={`column-${c}`} />
              ))}
              {actions && <col className="column-actions" />}
            </colgroup>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th
                    key={c}
                    scope="col"
                    className={columnClass(c)}
                    aria-sort={
                      sort?.key === c
                        ? sort.direction === 1
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      className="sort-button"
                      onClick={() => {
                        setSort({
                          key: c,
                          direction: sort?.key === c ? -sort.direction : 1,
                        });
                        setPage(0);
                      }}
                    >
                      <span className="sort-label">{uiText(label(c))}</span>
                      <span aria-hidden="true">
                        {sort?.key === c
                          ? sort.direction === 1
                            ? "↑"
                            : "↓"
                          : "↕"}
                      </span>
                    </button>
                  </th>
                ))}
                {actions && (
                  <th scope="col" className="column-actions">
                    {uiText("Actions")}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {sorted
                .slice(current * size, (current + 1) * size)
                .map((r, i) => (
                  <tr key={r.id ?? i}>
                    {columns.map((c) => (
                      <td key={c} className={columnClass(c)}>
                        {c === columns[0] && onSelect ? (
                          <button
                            className={
                              c === "username" ? "link username-link" : "link"
                            }
                            onClick={() => onSelect(r)}
                          >
                            {value(r, c)}
                          </button>
                        ) : (
                          value(r, c)
                        )}
                      </td>
                    ))}
                    {actions && (
                      <td className="column-actions">
                        <div className="actions table-actions">
                          {actions(r)}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState />
      )}
      <Pagination
        page={current}
        total={filtered.length}
        size={size}
        onChange={setPage}
      />
    </div>
  );
}
