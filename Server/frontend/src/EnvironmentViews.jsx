import { formatNumber as displayNumber } from "./i18n";
import { formatNumber } from "./i18n";
import { t as localeTemplate } from "./i18n";
import { t as localeText } from "./i18n";
import { formatDateTime } from "./i18n";
import React, { useState } from "react";
import { useLanguage, systemText } from "./i18n";
import {
  StatusBadge,
  DataTable,
  DetailDrawer,
  TechnicalDetails,
  shortLocation,
} from "./ui.jsx";

const metrics = [
  ["temperature", "Nhiệt độ", "Temperature", "°C"],
  ["humidity", "Độ ẩm", "Humidity", "%"],
  ["smoke", "Khói", "Smoke", ""],
  ["weight", "Tải trọng", "Load", "kg"],
  ["gas", "Khí", "Gas", ""],
];
const reading = (row, key) => row.values?.[key] ?? row[key];
const validNumber = (value) =>
  value !== null &&
  value !== undefined &&
  value !== "" &&
  Number.isFinite(Number(value));
/** Metrics some row has a reading for; not every device has every sensor. */
const measured = (rows) =>
  metrics.filter(([key]) => rows.some((row) => validNumber(reading(row, key))));
function readingStatus(row) {
  const keys = ["temperature", "humidity", "smoke"];
  const limit = (key) => row.current_thresholds?.[key];
  const checked = (key) => validNumber(reading(row, key)) && validNumber(limit(key));
  if (
    keys.some(
      (key) =>
        checked(key) &&
        (key === "smoke"
          ? Number(reading(row, key)) > Number(limit(key))
          : Number(reading(row, key)) >= Number(limit(key))),
    )
  )
    return [true, 1, "1"].includes(reading(row, "smoke")) ? "Error" : "Warning";
  return keys.every(checked) ? "Normal" : "Unconfirmed";
}
export function MeasurementHistory({ rows, metric, onMetric }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const groups = new Map();
  rows.forEach((row) => {
    const key = `${row.source_type}:${row.device_id}:${row.rack_id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  const [location, setLocation] = useState("");
  const selected = groups.has(location) ? location : [...groups.keys()][0];
  const points = (groups.get(selected) || [])
    .filter(
      (row) =>
        validNumber(reading(row, metric)) &&
        Number.isFinite(Date.parse(row.created_at)),
    )
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const values = points.map((row) => Number(reading(row, metric))),
    min = Math.min(...values),
    max = Math.max(...values);
  const first = points.length ? Date.parse(points[0].created_at) : 0,
    last = points.length ? Date.parse(points.at(-1).created_at) : 0;
  const plot = points
    .map(
      (row) =>
        `${40 + ((Date.parse(row.created_at) - first) / Math.max(1, last - first)) * 720},${180 - ((Number(reading(row, metric)) - min) / Math.max(1, max - min)) * 140}`,
    )
    .join(" ");
  return (
    <div className="measurement-history">
      <div className="filter-bar">
        <label>
          {text("Loại dữ liệu", "Metric")}
          <select
            value={metric}
            disabled={!onMetric}
            onChange={(event) => onMetric?.(event.target.value)}
          >
            {metrics.filter((entry) => entry[0] === metric || measured(rows).includes(entry)).map(([key, vi, en]) => (
              <option key={key} value={key}>
                {text(vi, en)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {text("Vị trí cảm biến", "Sensor location")}
          <select
            value={selected || ""}
            onChange={(event) => setLocation(event.target.value)}
          >
            {[...groups].map(([key, entries]) => (
              <option key={key} value={key}>
                {(entries[0].location && shortLocation(entries[0].location)) ||
                  `${entries[0].device_id} / Rack ${entries[0].rack_index ?? entries[0].rack_id}`}{" "}
                · {systemText(entries[0].source_type)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!points.length ? (
        <p className="empty">
          {text("Không có số đo phù hợp.", "No matching readings.")}
        </p>
      ) : (
        <>
          <div className="environment-kpis">
            {[
              [text("Nhỏ nhất", "Minimum"), min],
              [text("Lớn nhất", "Maximum"), max],
              [
                text("Trung bình", "Average"),
                values.reduce((a, b) => a + b, 0) / values.length,
              ],
            ].map(([label, val]) => (
              <article key={label}>
                <span>{label}</span>
                <strong>
                  {formatNumber(val, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}{" "}
                  {metrics.find(([key]) => key === metric)?.[3]}
                </strong>
              </article>
            ))}
          </div>
          <svg
            className="measurement-chart"
            viewBox="0 0 800 230"
            role="img"
            aria-label={`${metric} · ${localeTemplate('{0} readings', points.length)} · ${metrics.find(([key]) => key === metric)?.[3] || ""}`}
          >
            <line
              x1="40"
              y1="180"
              x2="760"
              y2="180"
              stroke="currentColor"
              opacity=".25"
            />
            <text x="4" y="45">
              {formatNumber(max, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
            </text>
            <text x="4" y="180">
              {formatNumber(min, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
            </text>
            <polyline
              points={plot}
              fill="none"
              stroke="var(--primary)"
              strokeWidth="3"
            />
            {points.map((row, index) => (
              <circle
                key={row.id ?? index}
                cx={
                  40 +
                  ((Date.parse(row.created_at) - first) /
                    Math.max(1, last - first)) *
                    720
                }
                cy={
                  180 -
                  ((Number(reading(row, metric)) - min) /
                    Math.max(1, max - min)) *
                    140
                }
                r="3"
                fill="var(--primary)"
              >
                <title>
                  {formatDateTime(row.created_at)}:{" "}
                  {reading(row, metric)}
                </title>
              </circle>
            ))}
            <text x="40" y="215">
              {formatDateTime(first)}
            </text>
            <text x="760" y="215" textAnchor="end">
              {formatDateTime(last)}
            </text>
          </svg>
        </>
      )}
      <TechnicalDetails title={text("Số đo chi tiết", "Raw readings")}>
        <DataTable
          rows={points.map((row) => ({
            ...row,
            [metric]: reading(row, metric),
          }))}
          columns={["created_at", "location", "source_type", metric]}
        />
      </TechnicalDetails>
    </div>
  );
}
export default function EnvironmentViews({ rows, mode }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const [sensor, setSensor] = useState(null),
    [type, setType] = useState("");
  const valid = (value) =>
    value != null && value !== "" && Number.isFinite(Number(value));
  const latest = new Map();
  [...rows]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .forEach((row) => {
      const key = `${row.source_type}:${row.device_id}:${row.rack_id}`;
      if (!latest.has(key)) latest.set(key, row);
    });
  const readings = [...latest.values()],
    devices = [
      ...new Set(readings.map((row) => `${row.source_type}:${row.device_id}`)),
    ];
  const metric = (row, key) => row.values?.[key] ?? row[key];
  if (mode === "sensors") {
    const sensors = readings.flatMap((row) =>
      metrics
        .filter(([key]) => (!type || type === key) && validNumber(metric(row, key)))
        .map(([key, vi, en, unit]) => ({
          ...row,
          id: `${row.id}:${key}`,
          reading_id: row.id,
          sensor_key: key,
          sensor_name: text(vi, en),
          current: key === "smoke"
            ? Number(metric(row, key)) ? text("Có khói", "Detected") : text("Không có khói", "No smoke")
            : `${formatNumber(metric(row, key))} ${unit}`,
        })),
    );
    return (
      <div className="environment-sensors">
        <div className="filter-bar">
          <label>
            {text("Loại cảm biến", "Sensor type")}
            <select
              value={type}
              onChange={(event) => setType(event.target.value)}
            >
              <option value="">{text("Tất cả", "All")}</option>
              {measured(readings).map(([key, vi, en]) => (
                <option key={key} value={key}>
                  {text(vi, en)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <DataTable
          rows={sensors}
          columns={[
            "sensor_name",
            "location",
            "current",
            "created_at",
            "source_type",
          ]}
          columnLabels={{
            sensor_name: text("Cảm biến", "Sensor"),
            current: text("Số đo gần nhất", "Latest reading"),
            created_at: text("Thời gian đo", "Measured at"),
          }}
          empty={text(
            "Chưa có số đo. Số đo sẽ hiện khi IPC kết nối và gửi dữ liệu cảm biến.",
            "No readings yet. They appear once an IPC connects and sends sensor data.",
          )}
          onSelect={setSensor}
        />
        {sensor && (
          <DetailDrawer
            title={sensor.sensor_name}
            onClose={() => setSensor(null)}
          >
            <p>{sensor.location ? shortLocation(sensor.location) : sensor.device_id}</p>
            <strong>{sensor.current}</strong>
            {sensor.sensor_key !== "smoke" && sensor.current_thresholds?.[sensor.sensor_key] != null && (
              <p>
                {text("Ngưỡng cảnh báo hiện tại", "Current alert limit")}:{" "}
                {sensor.current_thresholds[sensor.sensor_key]}{" "}
                {metrics.find(([key]) => key === sensor.sensor_key)?.[3]}
              </p>
            )}
            <MeasurementHistory
              rows={rows.filter(
                (row) =>
                  row.rack_id === sensor.rack_id &&
                  row.device_id === sensor.device_id &&
                  row.source_type === sensor.source_type,
              )}
              metric={sensor.sensor_key}
            />
            <TechnicalDetails>
              <pre>{JSON.stringify(sensor, null, 2)}</pre>
            </TechnicalDetails>
          </DetailDrawer>
        )}
      </div>
    );
  }
  return (
    <div className="environment-views">
      {mode === "overview" && (
        <div className="environment-kpis">
          {[
            ["temperature", text("Nhiệt độ", "Temperature"), "°C"],
            ["humidity", text("Độ ẩm", "Humidity"), "%"],
          ].map(([key, label, unit]) => {
            const values = readings
              .map((row) => metric(row, key))
              .filter(valid)
              .map(Number);
            return (
              <article key={key}>
                <span>{label}</span>
                <strong>
                  {values.length
                    ? `${formatNumber(values.reduce((a, b) => a + b, 0) / values.length, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}`
                    : "—"}
                </strong>
                <small>
                  {text(
                    "Trung bình các số đo gần nhất",
                    "Average of latest readings",
                  )}
                </small>
              </article>
            );
          })}
          <article>
            <span>{text("Phát hiện khói", "Smoke detected")}</span>
            <strong>
              {
                readings.some((row) => validNumber(metric(row, "smoke"))) ? displayNumber(readings.filter((row) =>
                  [true, 1, "1"].includes(metric(row, "smoke")),
                ).length) : "—"
              }
            </strong>
            <small>
              {text("Theo số đo đã nhận", "From received readings")}
            </small>
          </article>
        </div>
      )}
      {devices.map((key) => {
        const entries = readings.filter(
          (row) => `${row.source_type}:${row.device_id}` === key,
        );
        const abnormal = entries.filter((row) =>
          ["Error", "Warning"].includes(readingStatus(row)),
        ).length;
        return (
          <details className="environment-device" key={key}>
            <summary>
              {entries[0].device_id || text("Chưa xác định IPC", "Unknown IPC")}{" "}
              <StatusBadge value={entries[0].source_type} />{" "}
              <small>{displayNumber(entries.length)}{" "}{text("giá", "racks")}</small>
              {abnormal > 0 && (
                <>
                  {" "}
                  <StatusBadge value="Warning" />{" "}
                  <small>{displayNumber(abnormal)} {text("giá vượt ngưỡng", "racks over the limit")}</small>
                </>
              )}
            </summary>
            <div className="environment-sensor-grid">
              {entries.map((row) => (
                <article key={row.id ?? row.rack_id}>
                  <h3>
                    {(row.location && shortLocation(row.location)) ||
                      localeTemplate("Rack {0}", row.rack_index ?? row.rack_id ?? "—")}
                  </h3>
                  <StatusBadge value={readingStatus(row)} />
                  {[
                    ["temperature", text("Nhiệt độ", "Temperature"), "°C"],
                    ["humidity", text("Độ ẩm", "Humidity"), "%"],
                    ["smoke", text("Khói", "Smoke"), ""],
                  ].map(([key, label, unit]) => (
                    <div className="environment-sensor-value" key={key}>
                      <span>{label}</span>
                      <strong>
                        {key === "smoke"
                          ? !validNumber(metric(row, key))
                            ? "—"
                            : [true, 1, "1"].includes(metric(row, key))
                              ? text("Có khói", "Detected")
                              : text("Không có khói", "No smoke")
                          : valid(metric(row, key))
                            ? `${formatNumber(metric(row, key), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}`
                            : "—"}
                      </strong>
                    </div>
                  ))}
                  <small>
                    {text("Đo lúc", "Measured at")}{" "}
                    {row.created_at
                      ? formatDateTime(row.created_at)
                      : "—"}
                  </small>
                </article>
              ))}
            </div>
          </details>
        );
      })}
      {!readings.length && (
        <p className="empty">
          {text(
            "Chưa có số đo phù hợp. Số đo sẽ hiện khi IPC kết nối và gửi dữ liệu cảm biến.",
            "No matching readings. They appear once an IPC connects and sends sensor data.",
          )}
        </p>
      )}
    </div>
  );
}
