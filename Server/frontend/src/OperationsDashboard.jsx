import { formatNumber as displayNumber } from "./i18n";
import { t as localeTemplate } from "./i18n";
import { formatDateTime } from "./i18n";
import { systemText } from './i18n';
import React, { useEffect, useState } from "react";
import { useLanguage, errorText } from "./i18n";
import { StatusBadge, Icon, LoadingState, ErrorState, TableDateTime } from "./ui.jsx";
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
  const faultCount = data.alarms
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
  const overviewMetrics = [
          [
            text("IPC trực tuyến / tổng", "IPC online / total"),
            data.summary
              ? `${data.summary.online} / ${data.summary.ipcs}`
              : "—",
          ],
          [
            text("Tủ khả dụng", "Available cabinets"),
            data.racks
              ? `${cabinets.filter((group) => group.every((r) => deviceStatus(r) === "Ready")).length} / ${cabinets.length}`
              : "—",
          ],
          [
            text("Rack khả dụng", "Available racks"),
            data.racks
              ? `${racks.filter((r) => deviceStatus(r) === "Ready").length} / ${racks.length}`
              : "—",
          ],
          [text("Lỗi đang hoạt động", "Active errors"), faultCount ?? "—"],
          [
            text("Cảnh báo môi trường", "Environmental alerts"),
            environmentCount ?? "—",
          ],
          [
            text("Bản ghi chờ đồng bộ", "Records pending sync"),
            data.inventory?.pending_sync ?? "—",
          ],
          [
            text("Cảnh báo tồn kho", "Stock warnings"),
            data.inventory ? low.length : "—",
          ],
        ];
  return (
    <div className="operations-dashboard">
      <section
        className={`system-health ${Number(faultCount) > 0 ? "danger" : unknown || abnormal ? "warning" : "healthy"}`}
        aria-label={text("Sức khỏe hệ thống", "System health")}
      >
        <div className="overview-health-heading">
        <div>
          <span className="eyebrow">
            {text("SỨC KHỎE HỆ THỐNG", "SYSTEM HEALTH")}
          </span>
          <h2>
            {unknown
              ? text(
                  "Chưa xác minh đủ trạng thái",
                  "Some status could not be verified",
                )
              : abnormal
                ? text("Có mục cần kiểm tra", "Attention required")
                : text(
                    "Không có cảnh báo trong dữ liệu được phép xem",
                    "No warnings in your accessible data",
                  )}
          </h2>
          <p>
            {text(
              "Trạng thái theo nguồn đang chọn. Thiết bị chỉ sẵn sàng khi kết nối và đồng bộ đầy đủ.",
              "Status for the selected source. Devices are ready only when connected and synchronized.",
            )}
          </p>
        </div>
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
        </div>
        <div className="overview-health-metrics">
          {overviewMetrics.slice(4).map(([label, value]) => (
            <article key={label} className={`health-metric ${typeof value !== "number" ? "unconfirmed" : value > 0 ? "warning" : "ready"}`}><span>{label}</span><strong>{value}</strong></article>
          ))}
        </div>
      </section>
      {Object.entries(errors).map(([key, error]) => (
        <ErrorState key={key} retry={() => setReload((v) => v + 1)}>
          {text(
            "Không tải được một phần trạng thái. Vui lòng thử lại.",
            "Some status could not be loaded. Please try again.",
          )}
        </ErrorState>
      ))}
      <div className="metrics operational-metrics">
        {overviewMetrics.slice(0, 4).map(([label, value], index) => (
          <article key={label}>
            <div className="overview-kpi-copy"><span>{label}</span><strong>{value}</strong></div>
            <span className="overview-kpi-icon" aria-hidden="true"><Icon name={["device", "box", "grid", "activity"][index]} /></span>
          </article>
        ))}
      </div>
      <section className="dashboard-quick-actions">
        <h2>{text("Thao tác nhanh", "Quick actions")}</h2>
        <div className="quick-actions">
          {[
            [
              "Stock Operations",
              "inventory.move",
              text("Nhập hàng", "Receive stock"),
              "PUT",
            ],
            [
              "Stock Operations",
              "inventory.move",
              text("Xuất hàng", "Issue stock"),
              "PICK",
            ],
            [
              "Inventory",
              "inventory.view",
              text("Tra cứu hàng / vị trí", "Find products / locations"),
            ],
            ["IPC Devices", "ipc.view", text("Xem thiết bị", "View devices")],
            ["Alarms", "alarm.view", text("Xem cảnh báo", "View alerts")],
          ]
            .filter(([, permission]) => can(permission))
            .map(([page, , label, kind]) => (
              <button
                className="secondary"
                key={label}
                onClick={() => go(page, kind ? { kind } : {})}
              >
                {label}
              </button>
            ))}
        </div>
      </section>
      <div className="dashboard-columns">
        <section className="dashboard-attention">
          <h2>{text("Cần chú ý", "Needs attention")}</h2>
          <div className="attention-list">
            {blockers.slice(0, 2).map((op) => (
              <article key={op.id} className="attention-item">
                <div>
                  <strong>
                    {text("Thao tác đang chờ", "Pending operation")}: {op.kind}{" "}
                    · {op.device_id}
                  </strong>
                  <p>
                    {text(
                      "Đang chặn lệnh mới trên IPC này. Kiểm tra kết quả thực tế và xác nhận thao tác trước khi gửi lại.",
                      "Blocks new commands on this IPC. Inspect the actual outcome and confirm this operation before sending another.",
                    )}
                  </p>
                  <small>
                    {op.rack__cabinet__name || ""} /{" "}
                    {op.rack__name || localeTemplate("Rack {0}", op.rack_id)}{" "}
                    {op.item__name
                      ? ` · ${op.item__name} × ${op.quantity}`
                      : ""}
                  </small>
                  <p>
                    <StatusBadge value={op.state} />{" "}
                    <StatusBadge value={op.execution_state} />{" "}
                    <StatusBadge value={op.source_type} />
                  </p>
                  {op.error && <p className="error">{errorText(op.error)}</p>}
                  <small>
                    {formatDateTime(op.created_at)} ·{" "}
                    {op.requested_by__username || ""}
                  </small>
                </div>
                <button
                  className="secondary"
                  onClick={() =>
                    go(can('cabinet.view', op.source_type) ? "Racks" : "Stock Operations", {
                      operation_id: op.id,
                      source_type: op.source_type,
                    })
                  }
                >
                  {text("Kiểm tra thao tác", "Review operation")}
                </button>
              </article>
            ))}

            {alarms.slice(0, 4).map((a) => (
              <article key={a.id} className="attention-item danger">
                <div>
                  <strong>
                    {a.device_id || text("Thiết bị", "Device")} · {systemText(a.code, 'alarm')}
                  </strong>
                  <p>
                    {text(
                      "Có cảnh báo đang hoạt động. Kiểm tra vị trí và thiết bị trước khi vận hành.",
                      "Active alert. Inspect the location and device before operating.",
                    )}
                  </p>
                  <small>
                    {a.location ||
                      (a.rack_index ? localeTemplate("Rack {0} · ", a.rack_index) : "")}
                    {formatDateTime(a.created_at)}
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
            {offline.slice(0, 3).map((d) => (
              <article key={d.id} className="attention-item">
                <div>
                  <strong>
                    {d.name || d.id} · {text("Mất kết nối", "Offline")}
                  </strong>
                  <p>
                    {text(
                      "Không thể gửi lệnh. Kiểm tra nguồn điện và kết nối tại IPC.",
                      "Commands are unavailable. Check IPC power and connectivity.",
                    )}
                  </p>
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
            {low.slice(0, 3).map((p) => (
              <article
                key={`${p.id}-${p.source_type}`}
                className="attention-item"
              >
                <div>
                  <strong>
                    {p.name} <StatusBadge value={p.source_type} />
                  </strong>
                  <p>
                    {text("Tồn kho thấp / hết hàng", "Low / out of stock")} ·{" "}
                    {displayNumber(p.quantity)} {p.unit}
                  </p>
                </div>
                <button
                  className="secondary"
                  onClick={() =>
                    go("Inventory", {
                      product_id: p.id,
                      source_type: p.source_type,
                    })
                  }
                >
                  {text("Xem hàng hóa", "View product")}
                </button>
              </article>
            ))}
            {!!data.inventory?.pending_sync && (
              <article className="attention-item">
                <div>
                  <strong>
                    {data.inventory.pending_sync}{" "}
                    {text("bản ghi chờ đồng bộ", "records pending sync")}
                  </strong>
                  <p>
                    {text(
                      "Kiểm tra IPC và giao dịch cần đối soát.",
                      "Review IPC synchronization and unresolved transactions.",
                    )}
                  </p>
                </div>
                <button
                  className="secondary"
                  onClick={() => go(can("ipc.view") ? "Sync" : "Transactions")}
                >
                  {text("Kiểm tra đồng bộ", "Review sync")}
                </button>
              </article>
            )}
            {pending.length > 0 && can("ipc.view") && (
              <article className="attention-item">
                <div>
                  <strong>
                    {pending.map((d) => d.name || d.id).join(", ")}
                  </strong>
                  <p>
                    {text(
                      "IPC chưa xác nhận đồng bộ. Kiểm tra trước khi gửi lệnh.",
                      "IPC synchronization is not confirmed. Review before issuing commands.",
                    )}
                  </p>
                </div>
                <button className="secondary" onClick={() => go("Sync")}>
                  {text("Kiểm tra đồng bộ", "Review sync")}
                </button>
              </article>
            )}
            {!abnormal && !unknown && (
              <p className="empty">
                {text("Không có mục cần xử lý.", "No items need attention.")}
              </p>
            )}
          </div>
        </section>
        <section className="dashboard-devices">
          <h2>{text("Trạng thái thiết bị", "Device status")}</h2>
          <div className="device-cards">
            {devices.slice(0, 4).map((d) => (
              <button
                className="device-card secondary"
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
                <small>{d.id}</small>
                <span>
                  <StatusBadge value={d.source_type} />{" "}
                  <StatusBadge
                    value={
                      alarms.some((a) => a.device_id === d.id)
                        ? "Error"
                        : deviceStatus(d)
                    }
                  />
                </span>
              </button>
            ))}
            {devices.length > 4 && can("ipc.view") && (
              <button className="link" onClick={() => go("IPC Devices")}>
                {text("Xem tất cả IPC", "View all IPCs")} →
              </button>
            )}
            {!devices.length && (
              <p className="empty">
                {text(
                  "Không có thiết bị được phép xem.",
                  "No accessible devices.",
                )}
              </p>
            )}
          </div>
        </section>
      </div>
      {data.inventory && (
        <section className="dashboard-recent-activity">
          <div className="section-heading">
            <h2>{text("Hoạt động gần đây", "Recent activity")}</h2>
            <button className="link" onClick={() => go("Transactions")}>
              {text("Xem lịch sử →", "View history →")}
            </button>
          </div>
          <div className="recent-activity-scroll" tabIndex={0} role="region" aria-label={text("Hoạt động gần đây", "Recent activity")}>
            <table className="recent-activity-table">
              <colgroup>
                {["index", "product", "kind", "quantity", "location", "status", "time"].map(column => <col key={column} className={`recent-${column}`} />)}
              </colgroup>
              <thead><tr>
                {["index", "product", "kind", "quantity", "location", "status", "time"].map(column => <th key={column} scope="col" className={column === "quantity" ? "numeric-cell" : undefined}>{localeTemplate(`dashboardActivity.${column}`)}</th>)}
              </tr></thead>
              <tbody>
                {data.inventory.transactions.slice(0, 5).map((row, index) => (
                  <tr key={`${row.id}-${index}`} onClick={() => go("Transactions", {transaction_id: row.id, source_type: row.source_type})}>
                    <td className="recent-index" data-label={localeTemplate("dashboardActivity.index")}>{index + 1}</td>
                    <td data-label={localeTemplate("dashboardActivity.product")}><button className="link recent-product">{row.product || "—"}</button></td>
                    <td data-label={localeTemplate("dashboardActivity.kind")}>{row.kind === "PUT" ? localeTemplate("Receive stock") : row.kind === "PICK" ? localeTemplate("Issue stock") : row.kind ? systemText(row.kind) : "—"}</td>
                    <td className="numeric-cell" data-label={localeTemplate("dashboardActivity.quantity")}>{displayNumber(row.quantity)}{row.quantity != null && row.quantity !== "" && activityUnit(row) ? ` ${activityUnit(row)}` : ""}</td>
                    <td data-label={localeTemplate("dashboardActivity.location")}>
                      <div className="recent-location" title={[row.ipc_id, row.cabinet, row.rack].filter(Boolean).join(" / ") || "—"}>
                        <span>{[row.ipc_id, row.cabinet].filter(Boolean).join(" / ") || "—"}</span>
                        {row.rack && <span>{row.rack}</span>}
                        <small className="muted">{row.source_type ? systemText(row.source_type) : "—"}</small>
                      </div>
                    </td>
                    <td data-label={localeTemplate("dashboardActivity.status")}><StatusBadge value={row.operation_status} /></td>
                    <td data-label={localeTemplate("dashboardActivity.time")}><TableDateTime value={row.created_at} /></td>
                  </tr>
                ))}
                {!data.inventory.transactions.length && <tr><td colSpan={7} className="empty">{localeTemplate("dashboardActivity.empty")}</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
