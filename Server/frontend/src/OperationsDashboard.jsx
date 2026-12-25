import { formatNumber as displayNumber } from "./i18n";
import { t as localeTemplate } from "./i18n";
import { formatDateTime } from "./i18n";
import { systemText } from './i18n';
import React, { useEffect, useState } from "react";
import { useLanguage, errorText } from "./i18n";
import { StatusBadge, Icon, LoadingState, ErrorState, shortLocation } from "./ui.jsx";
import { LOW_OR_OUT } from "./Inventory.jsx";
import { deviceStatus } from "./DeviceViews.jsx";

export default function OperationsDashboard({
  api,
  source,
  can,
  navigate,
  version,
  grants,
}) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const [data, setData] = useState(null),
    [errors, setErrors] = useState({}),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    setData(null);
    const load = async () => {
      const endpoints = { summary: "dashboard" };
      if (can("inventory.view")) endpoints.inventory = "inventory-overview";
      if (can("ipc.view")) endpoints.devices = "ipcs";
      if (can("cabinet.view")) endpoints.racks = "rack-status";
      if (can("cabinet.view") || can("inventory.view")) endpoints.operations = "operations?pending=true";
      if (can("alarm.view")) endpoints.alarms = "alarms?active=true";
      const results = await Promise.allSettled(
        Object.values(endpoints).map((path) =>
          api(`${path}${path.includes("?") ? "&" : "?"}source_type=${source}`),
        ),
      );
      if (!live) return;
      const next = {},
        failures = {};
      Object.keys(endpoints).forEach((key, index) => {
        const result = results[index];
        if (result.status === "fulfilled") next[key] = result.value;
        else failures[key] = result.reason;
      });
      setData(next);
      setErrors(failures);
    };
    void load();
    const timer = setInterval(load, 10000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, source, version, reload, grants]);
  if (!data) return <LoadingState />;
  const devices = data.devices || data.inventory?.devices || [],
    racks = data.racks || [];
  const alarms = data.alarms || [],
    low = (data.inventory?.products || []).filter(
      (p) => p.stock_status !== "Normal" && p.is_active !== false,
    );
  const offline = devices.filter((d) => !d.online),
    pending = devices.filter((d) => d.synchronized === false);
  const blockers = (data.operations || []).filter(
    (op) => !["confirmed", "failed", "cancelled"].includes(op.state),
  );
  const environmental = (alarm) =>
    /TEMPERATURE|TEMP_HIGH|TEMP_LOW|HIGH_TEMP|LOW_TEMP|HUMID|SMOKE|GAS|ENVIRONMENT|DHT|MQ2|ENV_SENSOR/.test(
      String(alarm.code || "").toUpperCase(),
    );
  const environmentCount = data.alarms
    ? alarms.filter(environmental).length
    : null;
  // The API withholds device faults without ipc.view, so zero would be misleading.
  const faultCount = data.alarms && can("ipc.view")
    ? alarms.filter((alarm) => !environmental(alarm)).length
    : null;
  const cabinets = [
    ...racks
      .reduce((groups, rack) => {
        const key = `${rack.source_type}:${rack.ipc_id}:${rack.cabinet_id}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(rack);
        return groups;
      }, new Map())
      .values(),
  ];
  const abnormal =
    Number(faultCount) > 0 ||
    Number(environmentCount) > 0 ||
    offline.length > 0 ||
    pending.length > 0 ||
    low.length > 0 ||
    blockers.length > 0;
  const unknown = Object.keys(errors).length > 0;
  const go = (page, filters = {}) => navigate(page, filters);
  const activityUnit = (row) => row.unit ?? data.inventory?.products?.find(
    (product) => product.id === row.item_id && product.source_type === row.source_type,
  )?.unit;
  const readyCabinets = cabinets.filter((group) =>
    group.every((rack) => deviceStatus(rack) === "Ready"),
  ).length;
  const count = (value, tone = "warning") =>
    value == null ? "unknown" : value > 0 ? tone : "";
  // [label, value, tone, where it opens]; a role never sees a metric it may not read.
  const metrics = [
    [
      text("IPC trực tuyến", "IPC online"),
      data.summary ? `${data.summary.online} / ${data.summary.ipcs}` : "—",
      data.summary ? count(data.summary.ipcs - data.summary.online) : "unknown",
      can("ipc.view") && ["IPC Devices"],
    ],
    [
      text("Giá sẵn sàng", "Racks ready"),
      data.racks
        ? `${racks.filter((rack) => deviceStatus(rack) === "Ready").length} / ${racks.length}`
        : "—",
      data.racks ? "" : "unknown",
      can("cabinet.view") && ["Racks"],
      can("cabinet.view"),
    ],
    [
      text("Lỗi đang hoạt động", "Active errors"),
      faultCount ?? "—",
      count(faultCount, "danger"),
      ["Alarms"],
      can("alarm.view") && can("ipc.view"),
    ],
    [
      text("Cảnh báo môi trường", "Environmental alerts"),
      environmentCount ?? "—",
      count(environmentCount),
      ["Alarms", { ui_mode: "environment" }],
      can("alarm.view"),
    ],
    [
      text("Bản ghi chờ đồng bộ", "Records pending sync"),
      data.inventory?.pending_sync ?? "—",
      count(data.inventory?.pending_sync),
      can("ipc.view") ? ["Sync"] : ["Transactions"],
      can("inventory.view"),
    ],
    [
      text("Cảnh báo tồn kho", "Stock warnings"),
      data.inventory ? low.length : "—",
      count(data.inventory && low.length),
      ["Inventory", { stock_status: LOW_OR_OUT }],
      can("inventory.view"),
    ],
  ].filter(([, , , , visible = true]) => visible);
  const shownAlarms = alarms.slice(0, 3);
  const actions = [
    ["Stock Operations", "inventory.move", text("Nhập hàng", "Receive stock"), "inbound", { kind: "PUT" }],
    ["Stock Operations", "inventory.move", text("Xuất hàng", "Issue stock"), "outbound", { kind: "PICK" }],
    ["Inventory", "inventory.view", text("Tra cứu hàng / vị trí", "Find products / locations"), "search"],
  ].filter(([, permission]) => can(permission));
  return (
    <div className="operations-dashboard">
      <div className="kpi-strip">
        {metrics.map(([label, value, tone, target]) => {
          const Tag = target ? "button" : "div";
          return (
            <Tag
              key={label}
              className={`kpi ${tone}`}
              onClick={target ? () => go(...target) : undefined}
            >
              <span>{label}</span>
              <strong>{value}</strong>
            </Tag>
          );
        })}
      </div>
      {Object.keys(errors).length > 0 && (
        <ErrorState retry={() => setReload((v) => v + 1)}>
          {text("Không tải được: ", "Could not load: ")}
          {Object.keys(errors)
            .map((key) => ({
              summary: text("số liệu chung", "summary"),
              inventory: text("hàng hóa", "inventory"),
              devices: text("IPC", "IPCs"),
              racks: text("giá", "racks"),
              operations: text("thao tác đang chờ", "pending operations"),
              alarms: text("cảnh báo", "alerts"),
            })[key])
            .join(", ")}
        </ErrorState>
      )}
      <section className="dashboard-attention">
        <header className="panel-heading">
          <h2>{text("Cần chú ý", "Needs attention")}</h2>
          <StatusBadge
            value={
              Number(faultCount) > 0
                ? "Error"
                : unknown
                  ? "Unconfirmed"
                  : abnormal
                    ? "Warning"
                    : "Ready"
            }
          />
        </header>
        {unknown && (
          <p className="attention-row warning">
            {text(
              "Chưa xác minh đủ trạng thái.",
              "Some status could not be verified.",
            )}
          </p>
        )}
        {blockers.length > 0 && (
          <p>
            {text(
              "Thao tác đang chờ chặn lệnh mới trên IPC đó. Kiểm tra kết quả thực tế và xác nhận trước khi gửi lại.",
              "A pending operation blocks new commands on its IPC. Inspect the actual outcome and confirm it before sending another.",
            )}
          </p>
        )}
        {/* Every unfinished operation blocks its IPC, so none may be left out. */}
        {blockers.map((op) => (
          <article key={op.id} className="attention-row warning">
            <div>
              <strong>
                {text("Thao tác đang chờ", "Pending operation")}:{" "}
                {systemText(op.kind, "kind")} · {op.device_id}
              </strong>{" "}
              <StatusBadge value={op.state} />{" "}
              <StatusBadge value={op.execution_state} />
              {op.error && <p className="error">{errorText(op.error)}</p>}
              <small>
                {[
                  op.rack__cabinet__name,
                  op.rack__name || localeTemplate("Rack {0}", op.rack_id),
                  op.item__name && `${op.item__name} × ${op.quantity}`,
                  formatDateTime(op.created_at),
                  op.requested_by__username,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            <button
              className="secondary"
              onClick={() =>
                go(can("cabinet.view", op.source_type) ? "Racks" : "Stock Operations", {
                  operation_id: op.id,
                  source_type: op.source_type,
                })
              }
            >
              {text("Kiểm tra thao tác", "Review operation")}
            </button>
          </article>
        ))}
        {shownAlarms.map((a) => (
          <article key={a.id} className="attention-row danger">
            <div>
              <strong>
                {systemText(a.code, "alarm")} · {a.device_id || text("Thiết bị", "Device")}
              </strong>
              <small>
                {[
                  (a.location && shortLocation(a.location)) || (a.rack_index && localeTemplate("Rack {0}", a.rack_index)),
                  formatDateTime(a.created_at),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            <button
              className="secondary"
              onClick={() =>
                go("Alarms", {
                  alert_id: a.id,
                  source_type: a.source_type,
                  ...(environmental(a) ? { ui_mode: "environment" } : {}),
                })
              }
            >
              {text("Xem cảnh báo", "Review alert")}
            </button>
          </article>
        ))}
        {alarms.length > shownAlarms.length && (
          <button
            className="link"
            onClick={() => go("Alarms", can("ipc.view") ? {} : { ui_mode: "environment" })}
          >
            {text(
              `Còn ${alarms.length - shownAlarms.length} cảnh báo khác`,
              `${alarms.length - shownAlarms.length} more alerts`,
            )}{" "}
            →
          </button>
        )}
        {offline.map((d) => (
          <article key={d.id} className="attention-row warning">
            <div>
              <strong>
                {d.name || d.id} · {text("Mất kết nối", "Offline")}
              </strong>
              <small>
                {text(
                  "Không thể gửi lệnh. Kiểm tra nguồn điện và kết nối tại IPC.",
                  "Commands are unavailable. Check IPC power and connectivity.",
                )}
              </small>
            </div>
            {can("ipc.view", d.source_type) && (
              <button
                className="secondary"
                onClick={() =>
                  go("IPC Devices", {
                    device_id: d.id,
                    source_type: d.source_type,
                  })
                }
              >
                {text("Xem thiết bị", "View device")}
              </button>
            )}
          </article>
        ))}
        {(pending.length > 0 || data.inventory?.pending_sync > 0) && (
          <article className="attention-row warning">
            <div>
              <strong>
                {[
                  data.inventory?.pending_sync > 0 &&
                    `${data.inventory.pending_sync} ${text("bản ghi chờ đồng bộ", "records pending sync")}`,
                  pending.map((d) => d.name || d.id).join(", "),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </strong>
              <small>
                {pending.length > 0
                  ? text(
                      "IPC chưa xác nhận đồng bộ. Kiểm tra trước khi gửi lệnh.",
                      "IPC synchronization is not confirmed. Review before issuing commands.",
                    )
                  : text(
                      "Kiểm tra IPC và giao dịch cần đối soát.",
                      "Review IPC synchronization and unresolved transactions.",
                    )}
              </small>
            </div>
            {(can("ipc.view") || can("inventory.view")) && (
              <button
                className="secondary"
                onClick={() => go(can("ipc.view") ? "Sync" : "Transactions")}
              >
                {text("Kiểm tra đồng bộ", "Review sync")}
              </button>
            )}
          </article>
        )}
        {low.length > 0 && (
          <article className="attention-row warning">
            <div>
              <strong>
                {low.length} {text("sản phẩm sắp hết hoặc hết hàng", "products low or out of stock")}
              </strong>
              <small>
                {low
                  .slice(0, 3)
                  .map((p) => `${p.name}: ${displayNumber(p.quantity)} ${p.unit}`)
                  .join(" · ")}
                {low.length > 3 && " …"}
              </small>
            </div>
            <button className="secondary" onClick={() => go("Inventory", { stock_status: LOW_OR_OUT })}>
              {text("Xem hàng hóa", "View products")}
            </button>
          </article>
        )}
        {!abnormal && !unknown && (
          <p className="empty">
            {text("Không có mục cần xử lý.", "No items need attention.")}
          </p>
        )}
      </section>
      <div className="dashboard-side">
        {actions.length > 0 && <section className="dashboard-actions">
          <h2>{text("Thao tác nhanh", "Quick actions")}</h2>
          {actions.map(([page, , label, icon, filters]) => (
            <button className="secondary" key={label} onClick={() => go(page, filters)}>
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </section>}
        <section className="dashboard-devices">
          <header className="panel-heading">
            <h2>{text("Trạng thái thiết bị", "Device status")}</h2>
            {data.racks && (
              <small>
                {text("Nhóm tủ sẵn sàng", "Cabinet groups ready")}: {readyCabinets} / {cabinets.length}
              </small>
            )}
          </header>
          {devices.slice(0, 5).map((d) => (
            <button
              className="device-line secondary"
              key={d.id}
              disabled={!can("ipc.view", d.source_type)}
              onClick={() =>
                go("IPC Devices", {
                  device_id: d.id,
                  source_type: d.source_type,
                })
              }
            >
              <strong>{d.name || d.id}</strong>
              <StatusBadge value={d.source_type} />
              <StatusBadge
                value={
                  alarms.some((a) => a.device_id === d.id)
                    ? "Error"
                    : deviceStatus(d)
                }
              />
            </button>
          ))}
          {devices.length > 5 && can("ipc.view") && (
            <button className="link" onClick={() => go("IPC Devices")}>
              {text(`Xem tất cả ${devices.length} IPC`, `View all ${devices.length} IPCs`)} →
            </button>
          )}
          {!devices.length && (
            <p className="empty">
              {text("Không có thiết bị được phép xem.", "No accessible devices.")}
            </p>
          )}
        </section>
      </div>
      {data.inventory && (
        <section className="dashboard-activity">
          <header className="panel-heading">
            <h2>{text("Hoạt động gần đây", "Recent activity")}</h2>
            <button className="link" onClick={() => go("Transactions")}>
              {text("Xem lịch sử →", "View history →")}
            </button>
          </header>
          <div className="activity-scroll">
            <table>
              <thead><tr>
                {["product", "kind", "location", "status", "time"].map((column) => (
                  <th key={column} scope="col">{localeTemplate(`dashboardActivity.${column}`)}</th>
                ))}
              </tr></thead>
              <tbody>
                {data.inventory.transactions.slice(0, 5).map((row, index) => (
                  <tr key={`${row.id}-${index}`}>
                    <td>
                      <button
                        className="link"
                        onClick={() => go("Transactions", { transaction_id: row.id, source_type: row.source_type })}
                      >
                        {row.product || "—"}
                      </button>{" "}
                      × {displayNumber(row.quantity)} {activityUnit(row)}
                    </td>
                    <td>{row.kind === "PUT" ? localeTemplate("Receive stock") : row.kind === "PICK" ? localeTemplate("Issue stock") : row.kind ? systemText(row.kind) : "—"}</td>
                    <td>
                      {[row.cabinet || row.ipc_id, row.rack].filter(Boolean).join(" / ") || "—"}
                      {row.source_type && ` · ${systemText(row.source_type)}`}
                    </td>
                    <td><StatusBadge value={row.operation_status} /></td>
                    <td>{formatDateTime(row.created_at)}</td>
                  </tr>
                ))}
                {!data.inventory.transactions.length && <tr><td colSpan={5} className="empty">{localeTemplate("dashboardActivity.empty")}</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
