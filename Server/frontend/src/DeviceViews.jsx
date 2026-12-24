import { formatNumber as displayNumber } from "./i18n";
import { t as localeTemplate } from "./i18n";
import { t as localeText } from "./i18n";
import { formatDateTime } from "./i18n";
import React, { useEffect, useState } from "react";
import { useLanguage, systemText } from "./i18n";
import { Icon, StatusBadge, DetailDrawer, TechnicalDetails } from "./ui.jsx";
import { FaultDetails, hasFaults } from "./FaultDiagnosis.jsx";

export function deviceStatus(device) {
  // IPCSIM reports which cabinet groups its Simulation answers for.
  if (!device.online || device.simulation_connected === false) return "Offline";
  if (
    Number(device.active_errors) > 0 ||
    device.fault ||
    device.is_obstructed ||
    device.is_skewed ||
    device.is_overload_motor ||
    device.smoke ||
    ["FAULT", "ERROR"].includes(
      String(device.status || device.state).toUpperCase(),
    ) ||
    Number(device.state) === -2 ||
    (device.simulation_fault &&
      (!device.simulation_fault.online ||
        ["ERROR", "RECOVERING", "STOPPED", "COMMUNICATION_LOST"].includes(
          device.simulation_fault.system_state,
        )))
  )
    return "Error";
  if (
    device.serial_connected === false ||
    device.synchronized === false ||
    device.configuration_status?.startsWith("pending")
  )
    return "Warning";
  if (
    device.is_hard_locked ||
    device.is_moving ||
    device.is_endpoint === false ||
    ["MOVING", "OPENING", "CLOSING"].includes(device.state)
  )
    return "Busy";
  if (device.cabinet_id && !device.last_update) return "Unconfirmed";
  if (device.cabinet_group_count != null && device.active_errors == null)
    return "Online";
  return device.serial_connected === true && device.synchronized === true
    ? "Ready"
    : "Online";
}

const ordered = (rows) =>
  [...rows].sort((a, b) =>
    String(
      a.cabinet_index ?? a.rack_index ?? a.address ?? a.code ?? a.name ?? a.id,
    ).localeCompare(
      String(
        b.cabinet_index ??
          b.rack_index ??
          b.address ??
          b.code ??
          b.name ??
          b.id,
      ),
      undefined,
      { numeric: true },
    ),
  );
const groupBy = (rows, key) =>
  rows.reduce((map, row) => {
    const value = key(row);
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(row);
    return map;
  }, new Map());
const nodeStatus = (row) =>
  (row.maintenance_status &&
    !["NORMAL", "NONE", "READY"].includes(
      String(row.maintenance_status).toUpperCase(),
    )) ||
  String(row.status).toUpperCase() === "MAINTENANCE"
    ? "Maintenance"
    : deviceStatus(row);
function Aggregate({ rows, fallback }) {
  const statuses = rows.map(nodeStatus);
  const status =
    ["Error", "Warning", "Maintenance", "Offline", "Unconfirmed", "Busy"].find(
      (value) => statuses.includes(value),
    ) ||
    fallback ||
    (statuses.length && statuses.every((value) => value === "Ready")
      ? "Ready"
      : "Online");
  const count = statuses.filter((value) => value === status).length;
  return (
    <span className="device-node-status">
      <StatusBadge value={status} />
      {count > 0 &&
        ["Error", "Warning", "Maintenance", "Offline"].includes(status) && (
          <small>{displayNumber(count)} / {displayNumber(rows.length)}</small>
        )}
    </span>
  );
}
/** One row of the IPC → cabinet group → rack tree. Every level uses the same columns. */
function TreeCells({ name, note, status, groups, racks, action }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  return (
    <>
      <span className="device-node-name">
        <strong>{name}</strong>
        {note && <small>{note}</small>}
      </span>
      <span className="device-node-status">{status}</span>
      <span>
        {groups != null &&
          text(
            `${displayNumber(groups)} nhóm tủ`,
            `${displayNumber(groups)} group${groups === 1 ? "" : "s"}`,
          )}
      </span>
      <span>
        {racks != null &&
          text(
            `${displayNumber(racks)} giá`,
            `${displayNumber(racks)} rack${racks === 1 ? "" : "s"}`,
          )}
      </span>
      <span className="device-node-action">{action}</span>
    </>
  );
}
function CabinetBranches({ rows, groups = [], onSelect, text, api, can }) {
  const [expanded, setExpanded] = useState(new Set()),
    [selected, setSelected] = useState(null),
    [query, setQuery] = useState("");
  const cabinets = groupBy(rows, (row) => String(row.cabinet_id));
  const all = groups.length
    ? ordered(groups)
    : ordered(
        [...cabinets].map(([id, items]) => ({
          id,
          name: items[0].cabinet,
          code: items[0].cabinet_code,
          cabinet_index: items[0].cabinet_index,
        })),
      );
  return (
    <div className="device-children">
      <input
        type="search"
        aria-label={text("Tìm nhóm tủ / giá", "Search cabinet groups / racks")}
        placeholder={text("Tìm nhóm tủ / giá", "Search cabinet groups / racks")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {all
        .filter(
          (cabinet) =>
            !query ||
            JSON.stringify([
              cabinet.name,
              cabinet.code,
              cabinet.cabinet_index,
              ...(cabinets.get(String(cabinet.id)) || []).map((rack) => [
                rack.name,
                rack.code,
                rack.rack_index,
              ]),
            ])
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .map((cabinet) => {
          const racks = ordered(cabinets.get(String(cabinet.id)) || []);
          return (
            <details
              className="cabinet-tree"
              key={cabinet.id}
              onToggle={(event) => {
                if (event.target === event.currentTarget) {
                  const open = event.currentTarget.open;
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (open) next.add(cabinet.id);
                    else next.delete(cabinet.id);
                    return next;
                  });
                }
              }}
            >
              <summary>
                <TreeCells
                  name={
                    cabinet.name ||
                    cabinet.code ||
                    localeTemplate("Cabinet {0}", cabinet.cabinet_index ?? cabinet.id)
                  }
                  racks={racks.length}
                  status={
                    <Aggregate
                      rows={racks}
                      fallback={
                        cabinet.configuration_status?.startsWith("pending")
                          ? "Warning"
                          : racks.length
                            ? undefined
                            : "Unconfirmed"
                      }
                    />
                  }
                  action={
                    <button
                      className="link device-detail-link"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setSelected({ ...cabinet, racks });
                      }}
                    >
                      {api && hasFaults(racks, text)
                        ? text("Chi tiết lỗi", "Fault details")
                        : text("Chi tiết", "Details")}
                    </button>
                  }
                />
              </summary>
              {expanded.has(cabinet.id) && (
                <div className="device-rack-list">
                  {racks.map((rack) => (
                    <button
                      type="button"
                      className="device-rack-row secondary"
                      key={rack.id}
                      onClick={() => onSelect(rack)}
                    >
                      <TreeCells
                        name={
                          rack.name ||
                          localeTemplate("Rack {0}", rack.rack_index ?? rack.address ?? rack.id)
                        }
                        note={
                          rack.last_update
                            ? formatDateTime(rack.last_update)
                            : text("Chưa có dữ liệu", "No telemetry yet")
                        }
                        status={<StatusBadge value={nodeStatus(rack)} />}
                        action={<span aria-hidden="true">→</span>}
                      />
                    </button>
                  ))}
                  {!racks.length && (
                    <p className="muted">
                      {text("Chưa có giá.", "No racks configured.")}
                    </p>
                  )}
                </div>
              )}
            </details>
          );
        })}
      {selected && (
        <DetailDrawer
          title={selected.name || selected.code || "Cabinet"}
          onClose={() => setSelected(null)}
        >
          <p>{selected.racks[0]?.ipc_id || selected.device_id}</p>
          <Aggregate rows={selected.racks} />
          {api && selected.racks.length > 0 && (
            <FaultDetails key={selected.id} racks={selected.racks} api={api} can={can} />
          )}
          <p>
            {displayNumber(selected.racks.length)} {text("giá", "racks")} · {text("Khả dụng", "Available")}:{" "}
            {
              displayNumber(selected.racks.filter((row) => deviceStatus(row) === "Ready")
                .length)
            }
          </p>
          <div className="cabinet-rack-preview">
            {selected.racks.map((rack) => (
              <button
                className="secondary"
                key={rack.id}
                onClick={() => {
                  setSelected(null);
                  onSelect(rack);
                }}
              >
                {rack.name || localeTemplate("Rack {0}", rack.rack_index)}
                <StatusBadge value={nodeStatus(rack)} />
              </button>
            ))}
          </div>
          <TechnicalDetails>
            <pre>{JSON.stringify(selected, null, 2)}</pre>
          </TechnicalDetails>
        </DetailDrawer>
      )}
    </div>
  );
}
function SourceSections({ sources, children, text, empty }) {
  return (
    <div className="device-tree">
      {[
        "REAL",
        "SIMULATION",
        ...sources.filter((source) => !["REAL", "SIMULATION"].includes(source)),
      ]
        .filter((source) => sources.includes(source))
        .map((source) => (
          <section className="device-source" key={source}>
            <h3>{localeText(source === "REAL" ? "REAL SYSTEM" : source)}</h3>
            {children(source)}
          </section>
        ))}
      {!sources.length && (
        <p className="empty">
          {empty || text("Không có thiết bị phù hợp.", "No matching devices.")}
        </p>
      )}
    </div>
  );
}
function RackIPCBranch({ ipc, racks, onSelect, text }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="ipc-tree"
      onToggle={(event) => {
        if (event.target === event.currentTarget)
          setExpanded(event.currentTarget.open);
      }}
    >
      <summary>
        <TreeCells
          name={ipc}
          status={<Aggregate rows={racks} />}
          groups={new Set(racks.map((row) => row.cabinet_id)).size}
          racks={racks.length}
        />
      </summary>
      {expanded && (
        <CabinetBranches rows={racks} onSelect={onSelect} text={text} />
      )}
    </details>
  );
}
/** IPC and cabinet group choices for the rack list, from the groups the user may view. */
export function RackFilters({ api, source, filters, onChange }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const [groups, setGroups] = useState([]),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api(`cabinet-groups?source_type=${source}`)
      .then((rows) => {
        if (!live) return;
        setGroups(rows);
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [api, source]);
  const { ipc_id: ipc = "", cabinet_id: cabinet = "" } = filters;
  // The active filter is always listed, even before its group has loaded.
  const ipcs = [...new Set([...groups.map((g) => g.ipc_id), ipc].filter(Boolean))].sort(
    (a, b) => a.localeCompare(b, undefined, { numeric: true }),
  );
  const cabinets = ordered(groups.filter((g) => !ipc || g.ipc_id === ipc));
  if (cabinet && !cabinets.some((g) => String(g.id) === String(cabinet)))
    cabinets.unshift({ id: cabinet, name: `#${cabinet}` });
  return (
    <div className="filter-row">
      <label>
        {localeText("IPC")}
        <select
          value={ipc}
          onChange={(event) =>
            onChange(event.target.value ? { ipc_id: event.target.value } : {})
          }
        >
          <option value="">{text("Tất cả", "All")}</option>
          {ipcs.map((id) => (
            <option key={id} value={id}>{id}</option>
          ))}
        </select>
      </label>
      <label>
        {text("Nhóm tủ", "Cabinet group")}
        <select
          value={cabinet}
          onChange={(event) =>
            onChange({
              ...(ipc && { ipc_id: ipc }),
              ...(event.target.value && { cabinet_id: event.target.value }),
            })
          }
        >
          <option value="">{text("Tất cả", "All")}</option>
          {cabinets.map((group) => (
            <option key={group.id} value={group.id}>{group.name || group.code}</option>
          ))}
        </select>
      </label>
      {Object.values(filters).some(Boolean) && (
        <button type="button" className="secondary" onClick={() => onChange({})}>
          <Icon name="close" />
          {text("Xóa lọc", "Clear filters")}
        </button>
      )}
      {failed && (
        <p className="error" role="alert">
          {text("Không tải được danh sách nhóm tủ.", "Could not load the cabinet groups.")}
        </p>
      )}
    </div>
  );
}
export function DeviceTree({ rows, onSelect }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const sources = [...new Set(rows.map((row) => row.source_type || "UNKNOWN"))];
  return (
    <SourceSections sources={sources} text={text}>
      {(source) =>
        [
          ...groupBy(
            rows.filter((row) => (row.source_type || "UNKNOWN") === source),
            (row) => row.ipc_id || "Unassigned",
          ),
        ]
          .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
          .map(([ipc, racks]) => (
            <RackIPCBranch
              key={ipc}
              ipc={ipc}
              racks={racks}
              onSelect={onSelect}
              text={text}
            />
          ))
      }
    </SourceSections>
  );
}
function IPCNode({ device, api, can, onSelect, onRackSelect, text, onStatus }) {
  const [expanded, setExpanded] = useState(false),
    [snapshot, setSnapshot] = useState({
      groups: [],
      racks: [],
      loaded: false,
    }),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0);
  const allowed = can("cabinet.view", device.source_type);
  const groupCount = device.cabinet_group_count ?? snapshot.groups.length;
  useEffect(() => {
    if (!expanded || !allowed) return;
    let alive = true;
    const load = async () => {
      try {
        const params = new URLSearchParams({
          source_type: device.source_type,
          ipc_id: device.id,
        });
        const [groups, racks] = await Promise.all([
          api(`cabinet-groups?${params}`),
          api(`rack-status?${params}`),
        ]);
        if (alive) {
          setSnapshot({ groups, racks, loaded: true });
          onStatus?.(
            [
              "Error",
              "Warning",
              "Maintenance",
              "Offline",
              "Unconfirmed",
              "Busy",
            ].find(
              (value) =>
                deviceStatus(device) === value ||
                racks.some((row) => nodeStatus(row) === value),
            ) || deviceStatus(device),
          );
          setError(false);
        }
      } catch {
        if (alive) setError(true);
      }
    };
    load();
    const timer = setInterval(load, 10000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [expanded, allowed, device.id, device.source_type, api, retry]);
  return (
    <details
      className="ipc-tree"
      onToggle={(event) => {
        if (event.target === event.currentTarget)
          setExpanded(event.currentTarget.open);
      }}
    >
      <summary>
        <TreeCells
          name={device.id || device.name}
          note={[
            device.name !== device.id && device.name,
            Array.isArray(device.simulation_groups) &&
              text(
                `Simulation: ${device.simulation_groups.length}/${groupCount} nhóm tủ kết nối`,
                `Simulation: ${device.simulation_groups.length}/${groupCount} groups connected`,
              ),
          ]
            .filter(Boolean)
            .join(" · ")}
          status={
            <>
              <StatusBadge value={deviceStatus(device)} />
              {error ? (
                <StatusBadge value="Unconfirmed" />
              ) : (
                snapshot.racks.some((row) => !["Ready", "Online"].includes(nodeStatus(row))) && (
                  <Aggregate rows={snapshot.racks} />
                )
              )}
            </>
          }
          groups={groupCount}
          racks={device.racks ?? snapshot.racks.length}
          action={
            <button
              type="button"
              className="link device-detail-link"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onSelect(device);
              }}
            >
              {text("Chi tiết", "Details")}
            </button>
          }
        />
      </summary>
      {!allowed ? (
        <p className="muted">
          {text(
            "Không có quyền xem nhóm tủ và giá.",
            "Cabinet/Rack access is not permitted.",
          )}
        </p>
      ) : error ? (
        <p role="alert" className="error">
          {text("Không tải được thiết bị.", "Could not load devices.")}{" "}
          <button
            className="link"
            onClick={() => setRetry((value) => value + 1)}
          >
            {text("Thử lại", "Retry")}
          </button>
        </p>
      ) : !snapshot.loaded ? (
        <p role="status" className="muted">
          {text("Đang tải nhóm tủ và giá…", "Loading Cabinets/Racks…")}
        </p>
      ) : (
        <CabinetBranches
          rows={snapshot.racks}
          groups={snapshot.groups}
          onSelect={onRackSelect}
          text={text}
          api={api}
          can={can}
        />
      )}
    </details>
  );
}
export function IPCDeviceTree({ rows, api, can, onSelect, onRackSelect }) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState(""),
    [problem, setProblem] = useState(false),
    [childStatuses, setChildStatuses] = useState({});
  const statusOf = (row) =>
    childStatuses[`${row.source_type}:${row.id}`] || deviceStatus(row);
  const visible = rows.filter(
    (row) =>
      (!query ||
        `${row.id} ${row.name}`.toLowerCase().includes(query.toLowerCase())) &&
      (!status || statusOf(row) === status) &&
      (!problem ||
        ["Error", "Warning", "Offline", "Unconfirmed", "Maintenance"].includes(
          statusOf(row),
        )),
  );
  const sources = [
    ...new Set(visible.map((row) => row.source_type || "UNKNOWN")),
  ];
  return (
    <>
      <div className="filter-row">
        <input
          type="search"
          aria-label={text("Tìm IPC", "Search IPC")}
          placeholder={text("Tìm IPC", "Search IPC")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label={text("Trạng thái thiết bị", "Device status")}
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">{text("Tất cả trạng thái", "All statuses")}</option>
          {[
            "Online",
            "Ready",
            "Offline",
            "Warning",
            "Error",
            "Busy",
            "Unconfirmed",
          ].map((value) => (
            <option key={value} value={value}>{systemText(value)}</option>
          ))}
        </select>
        <label className="filter-check">
          <input
            type="checkbox"
            checked={problem}
            onChange={(event) => setProblem(event.target.checked)}
          />
          {text("Chỉ thiết bị cần chú ý", "Problems only")}
        </label>
      </div>
      <SourceSections
        sources={sources}
        text={text}
        empty={!rows.length && text("Chưa có IPC nào được đăng ký.", "No IPC is registered yet.")}
      >
        {(source) =>
          ordered(
            visible.filter((row) => (row.source_type || "UNKNOWN") === source),
          ).map((device) => (
            <IPCNode
              key={`${source}:${device.id}`}
              device={device}
              api={api}
              can={can}
              onSelect={onSelect}
              onRackSelect={onRackSelect}
              text={text}
              onStatus={(status) =>
                setChildStatuses((previous) =>
                  previous[`${device.source_type}:${device.id}`] === status
                    ? previous
                    : {
                        ...previous,
                        [`${device.source_type}:${device.id}`]: status,
                      },
                )
              }
            />
          ))
        }
      </SourceSections>
    </>
  );
}
