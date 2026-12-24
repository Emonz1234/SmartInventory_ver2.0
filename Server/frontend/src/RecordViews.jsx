import { formatDateTime } from "./i18n";
import React, { useState } from "react";
import { useLanguage, fieldText, systemText, errorText } from "./i18n";
import {
  DataTable,
  DetailDrawer,
  FilterPanel,
  TechnicalDetails,
  StatusBadge,
  Modal,
} from "./ui.jsx";

export function RecordBrowser({ rows, kind }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const [selected, setSelected] = useState(null),
    [filters, setFilters] = useState({});
  const columns =
    kind === "transactions"
      ? [
          "created_at",
          "kind",
          "product",
          "quantity",
          "location",
          "source_type",
          "actor",
          "result",
        ]
      : [
          "created_at",
          "actor",
          "action",
          "resource",
          "object",
          "source_type",
          "result",
        ];
  const labels = {
    created_at: text("Thời gian", "Time"),
    kind: text("Nghiệp vụ", "Transaction"),
    product: text("Sản phẩm", "Product"),
    quantity: text("Số lượng", "Quantity"),
    location: text("Vị trí", "Location"),
    actor: text("Người thực hiện", "Actor"),
    resource: text("Phân hệ", "Module"),
    object: text("Đối tượng", "Object"),
    source_type: text("Nguồn", "Source"),
    action: text("Hành động", "Action"),
    result: text("Kết quả", "Result"),
  };
  const value = (row, key) =>
    ["source_type", "result"].includes(key) ? (
      <StatusBadge value={row[key]} />
    ) : key === "created_at" ? (
      formatDateTime(row[key])
    ) : ['kind', 'action', 'resource'].includes(key) ? systemText(row[key], key) : (
      (row[key] ?? "—")
    );
  // The first keys stay visible; the rest open with the Filters button.
  const [mainKeys, moreKeys] =
    kind === "transactions"
      ? [["kind", "product", "result"], ["actor", "location"]]
      : [["resource", "action", "result"], ["actor"]];
  const select = (key) => (
    <label key={key}>
      {labels[key]}
      <select
        value={filters[key] || ""}
        onChange={(event) =>
          setFilters({ ...filters, [key]: event.target.value })
        }
      >
        <option value="">{text("Tất cả", "All")}</option>
        {[...new Set(rows.map((row) => row[key]).filter(Boolean))].map((val) => (
          <option key={val} value={val}>
            {['kind', 'action', 'resource'].includes(key) ? systemText(val, key) : key === 'result' ? systemText(val) : val}
          </option>
        ))}
      </select>
    </label>
  );
  const visible = rows.filter((row) =>
    Object.entries(filters).every(
      ([key, val]) =>
        !val ||
        (key === "from"
          ? new Date(row.created_at) >= new Date(val)
          : key === "to"
            ? new Date(row.created_at) <= new Date(val)
            : String(row[key]) === val),
    ),
  );
  return (
    <>
      <FilterPanel
        count={[...moreKeys, "from", "to"].filter((key) => filters[key]).length}
        onClear={Object.values(filters).some(Boolean) && (() => setFilters({}))}
        more={
          <>
            {moreKeys.map(select)}
            {["from", "to"].map((key) => (
              <label key={key}>
                {key === "from" ? text("Từ", "From") : text("Đến", "To")}
                <input
                  type="datetime-local"
                  value={filters[key] || ""}
                  onChange={(event) =>
                    setFilters({ ...filters, [key]: event.target.value })
                  }
                />
              </label>
            ))}
          </>
        }
      >
        {mainKeys.map(select)}
      </FilterPanel>
      <div className={kind === "transactions" ? "transaction-history" : "audit-history"}>
      <DataTable
        rows={visible}
        columns={columns}
        columnLabels={labels}
        renderValue={(val) => (val == null ? "—" : String(val))}
        onSelect={setSelected}
        actions={(row) => (
          <button className="link" onClick={() => setSelected(row)}>
            {text("Chi tiết", "Details")}
          </button>
        )}
      />
      </div>
      {selected && (
        <DetailDrawer
          title={
            kind === "transactions"
              ? text("Chi tiết giao dịch", "Transaction details")
              : text("Hoạt động", "Activity")
          }
          onClose={() => setSelected(null)}
        >
          <dl>
            {columns.map((key) => (
              <div key={key}>
                <dt>{labels[key] || fieldText(key)}</dt>
                <dd>{value(selected, key)}</dd>
              </div>
            ))}
          </dl>
          {selected.note && <p>{selected.note}</p>}
          <TechnicalDetails>
            <pre>{JSON.stringify(selected, null, 2)}</pre>
          </TechnicalDetails>
        </DetailDrawer>
      )}
    </>
  );
}

const CABINET_COUNT = "simulation_cabinet_count";

export function SettingsPanel({ data, submit, isAdmin = false }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const groups = [
    ["general", "Chung", "General"],
    ["inventory", "Kho hàng", "Inventory"],
    ["devices", "Thiết bị", "Devices"],
    ["environment", "Môi trường", "Environment"],
    ["alerts", "Cảnh báo", "Alerts"],
    ["sync", "Đồng bộ", "Sync"],
    ["technical", "Kết nối kỹ thuật", "Technical connections"],
  ];
  const [tab, setTab] = useState("environment"),
    [busy, setBusy] = useState(false),
    [draft, setDraft] = useState({}),
    [error, setError] = useState(""),
    [pendingCount, setPendingCount] = useState(null),
    [password, setPassword] = useState(""),
    [confirmError, setConfirmError] = useState("");
  const cancelCount = () => {
    setPendingCount(null);
    setPassword("");
    setConfirmError("");
  };
  const classify = (key) =>
    /temperature|humidity|smoke/.test(key)
      ? "environment"
      : /mqtt|serial|heartbeat|timeout/.test(key)
        ? "technical"
        : /sync|retry/.test(key)
          ? "sync"
          : /stock|inventory/.test(key)
            ? "inventory"
            : /alarm|notification|severity/.test(key)
              ? "alerts"
              : /cabinet|rack|device/.test(key)
                ? "devices"
                : "general";
  const entries = Object.entries(data).filter(([key]) => classify(key) === tab);
  return (
    <>
      <div className="settings-tabs" role="tablist">
        {groups.map(([key, vi, en]) => (
          <button
            className={tab === key ? "active" : "secondary"}
            role="tab"
            aria-selected={tab === key}
            key={key}
            onClick={() => {
              setTab(key);
              setError("");
            }}
          >
            {text(vi, en)}
          </button>
        ))}
      </div>
      {!entries.length ? (
        <p className="empty">
          {text(
            "Chưa có cấu hình được máy chủ cung cấp trong nhóm này.",
            "No settings are supplied by the server for this group.",
          )}
        </p>
      ) : (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            try {
              for (const [key] of entries)
                if (
                  key !== CABINET_COUNT &&
                  draft[key] !== undefined &&
                  Number(draft[key]) !== Number(data[key])
                )
                  await submit({ key, value: Number(draft[key]) });
              // The cabinet count is only saved after the Admin re-enters their password.
              if (
                draft[CABINET_COUNT] !== undefined &&
                Number(draft[CABINET_COUNT]) !== Number(data[CABINET_COUNT])
              )
                setPendingCount(Number(draft[CABINET_COUNT]));
              else setDraft({});
            } catch (error) {
              setError(error);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="settings-fields">
            {entries.map(([key, val]) => {
              const editable = ["temperature_max", "humidity_max"].includes(
                key,
              );
              if (key === CABINET_COUNT)
                return (
                  <label key={key}>
                    {text("Số tủ Simulation (IPCSIM)", "Simulation cabinets (IPCSIM)")}
                    {isAdmin ? (
                      <input
                        type="number"
                        min="1"
                        max="22"
                        step="1"
                        required
                        value={draft[key] ?? val ?? ""}
                        onChange={(event) =>
                          setDraft({ ...draft, [key]: event.target.value })
                        }
                      />
                    ) : (
                      <span>{val ?? text("Chưa cấu hình", "Not configured")}</span>
                    )}
                  </label>
                );
              return (
                <label key={key}>
                  {fieldText(key)}
                  {editable ? (
                    <input
                      type="number"
                      min="0"
                      max={key === "humidity_max" ? 100 : 200}
                      step="any"
                      required
                      value={draft[key] ?? val}
                      onChange={(event) =>
                        setDraft({ ...draft, [key]: event.target.value })
                      }
                    />
                  ) : (
                    <span>{String(val)}</span>
                  )}
                </label>
              );
            })}
          </div>
          {tab === "environment" && (
            <p className="muted">
              {text(
                "Ngưỡng áp dụng từ mẫu telemetry tiếp theo.",
                "Thresholds apply to the next telemetry sample.",
              )}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {errorText(error)}
            </p>
          )}
          {entries.some(
            ([key]) =>
              ["temperature_max", "humidity_max"].includes(key) ||
              (isAdmin && key === CABINET_COUNT),
          ) && (
            <div className="actions environment-settings-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setDraft({})}
              >
                {text("Khôi phục", "Reset")}
              </button>
              <button className="success-action" disabled={busy}>{text("Lưu", "Save")}</button>
            </div>
          )}
        </form>
      )}
      {pendingCount !== null && (
        <Modal
          title={text("Xác nhận bằng mật khẩu Admin", "Confirm with Admin password")}
          busy={busy}
          onClose={cancelCount}
        >
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setConfirmError("");
              try {
                await submit({ key: CABINET_COUNT, value: pendingCount, password });
                setDraft({});
                cancelCount();
              } catch (error) {
                setConfirmError(error);
                setPassword("");
              } finally {
                setBusy(false);
              }
            }}
          >
            <p>
              {text("Số tủ Simulation mới", "New number of Simulation cabinets")}:{" "}
              <strong>{pendingCount}</strong>
            </p>
            <label>
              {text("Mật khẩu Admin", "Admin password")}
              <input
                autoFocus
                required
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {confirmError && (
              <p className="error" role="alert">
                {errorText(confirmError)}
              </p>
            )}
            <div className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={cancelCount}>
                {text("Huỷ", "Cancel")}
              </button>
              <button className="success-action" disabled={busy}>
                {text("Xác nhận", "Confirm")}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
