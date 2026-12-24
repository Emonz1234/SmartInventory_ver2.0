import React from "react";
import { useLanguage } from "./i18n";
import { DataTable } from "./ui.jsx";

export const environmentalAlarm = (row) =>
  /TEMPERATURE|TEMP_HIGH|TEMP_LOW|HIGH_TEMP|LOW_TEMP|HUMID|SMOKE|GAS|ENVIRONMENT|DHT|MQ2|ENV_SENSOR/.test(
    String(row.code || "").toUpperCase(),
  );
export const maintenanceAlarm = (row) =>
  /MAINTENANCE|INSPECTION|REPEATED|RECURRENCE/.test(
    String(row.code || "").toUpperCase(),
  ) || !!row.maintenance_status;
export default function MaintenanceView({ rows, onSelect }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const groups = new Map(),
    since = Date.now() - 30 * 60 * 1000;
  rows
    .filter(
      (row) =>
        !environmentalAlarm(row) &&
        !/COMMUNICATION|OFFLINE|CONNECTION/.test(row.code || "") &&
        Date.parse(row.created_at) >= since,
    )
    .forEach((row) => {
      const key = `${row.source_type}:${row.device_id}:${row.rack_id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    });
  const repeated = [...groups.values()]
    .filter((items) => items.length >= 3)
    .map((items) => ({
      ...items[0],
      code: text(
        "Lỗi lặp lại · nên kiểm tra",
        "Repeated fault · inspection advised",
      ),
      recent_count: items.length,
      maintenance_state: "Warning",
      created_at: items.reduce(
        (last, row) =>
          Date.parse(row.created_at) > Date.parse(last) ? row.created_at : last,
        items[0].created_at,
      ),
    }));
  const explicit = rows.filter((row) => maintenanceAlarm(row) && row.active);
  const display = [...repeated, ...explicit].map(
    (row) => ({
      ...row,
      maintenance_state:
        row.maintenance_state ||
        row.maintenance_status ||
        (row.active ? "Warning" : "Cleared"),
    }),
  );
  return (
    <>
      <p className="muted">
        {text(
          "Giá có từ 3 lỗi thiết bị trong 30 phút sẽ hiện ở đây để kiểm tra. Không tính lỗi mất kết nối và cảnh báo môi trường.",
          "Racks with 3 or more device faults within 30 minutes appear here for inspection. Connection losses and environmental alerts are not counted.",
        )}
      </p>
      <DataTable
        rows={display}
        columns={[
          "location",
          "code",
          "recent_count",
          "maintenance_state",
          "created_at",
          "source_type",
        ]}
        columnLabels={{
          code: text("Lý do", "Reason"),
          recent_count: text("Số lỗi", "Faults"),
          maintenance_state: text("Trạng thái", "Status"),
          created_at: text("Lỗi gần nhất", "Latest fault"),
        }}
        empty={text("Không có giá nào cần kiểm tra.", "No racks need inspection.")}
        onSelect={onSelect}
        actions={(row) => (
          <button className="link" onClick={() => onSelect(row)}>
            {text("Chi tiết", "Details")}
          </button>
        )}
      />
    </>
  );
}
