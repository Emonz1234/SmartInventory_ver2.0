import { formatNumber as displayNumber } from "./i18n";
import { formatDateTime } from "./i18n";
import React, { useEffect, useRef, useState } from "react";
import { useLanguage, errorText } from "./i18n";
import { StatusBadge, LoadingState, ErrorState } from "./ui.jsx";

export default function StockWizard({
  api,
  source,
  session,
  can,
  initialKind = "PUT",
  initialProduct,
  navigate,
  embedded = false,
  onWorkflowState,
  onCompleted,
  onFinish,
}) {
  const lang = useLanguage(),
    text = (vi, en) => (lang === "en" ? en : vi);
  const storageKey = `server-stock-workflow:${session.username}`;
  const [workflow, setWorkflow] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      return (
        (saved?.attempted ? saved : null) || {
          kind: initialKind,
          step: 0,
          quantity: 1,
          productId: initialProduct || "",
          source,
        }
      );
    } catch {
      return {
        kind: initialKind,
        step: 0,
        quantity: 1,
        productId: initialProduct || "",
        source,
      };
    }
  });
  const [data, setData] = useState(null),
    [devices, setDevices] = useState([]),
    [error, setError] = useState(null),
    [busy, setBusy] = useState(false),
    [operation, setOperation] = useState(null),
    [checked, setChecked] = useState(false),
    [inspected, setInspected] = useState(false),
    [showSuccess, setShowSuccess] = useState(false),
    [askClose, setAskClose] = useState(false),
    [closeResult, setCloseResult] = useState(null),
    [closing, setClosing] = useState(false);
  const inFlight = useRef(false),
    dialog = useRef(null),
    notifiedCompletion = useRef(null);
  const activeSource = workflow.attempted ? workflow.source : source;
  const update = (patch) => setWorkflow((old) => ({ ...old, ...patch }));
  useEffect(() => {
    if (workflow.attempted)
      sessionStorage.setItem(storageKey, JSON.stringify(workflow));
    else sessionStorage.removeItem(storageKey);
  }, [workflow, storageKey]);
  useEffect(() => {
    if (!workflow.attempted)
      update({ kind: initialKind, productId: initialProduct || "", step: 0 });
  }, [initialKind, initialProduct]);
  useEffect(() => {
    if (!workflow.attempted)
      update({
        source,
        productId: initialProduct || "",
        locationId: "",
        step: 0,
      });
  }, [source]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const value = await api(
          `inventory-overview?source_type=${activeSource}`,
        );
        const ipcs = can("ipc.view", activeSource)
          ? await api(`ipcs?source_type=${activeSource}`)
          : [];
        if (live) {
          setData(value);
          setDevices(ipcs);
        }
      } catch (e) {
        if (live) setError(e);
      }
    };
    void load();
    const timer = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, activeSource]);
  useEffect(() => {
    if (!workflow.commandId) return;
    let live = true;
    const load = async () => {
      try {
        const rows = await api(
          `operations?source_type=${workflow.source}&device_id=${encodeURIComponent(workflow.location.ipc_id)}`,
        );
        const current = rows.find((row) => row.id === workflow.commandId);
        if (live) {
          setOperation(current || null);
          if (current?.state === "confirmed" && workflow.step < 5) {
            update({
              step: 5,
              completedAt: current.execution_updated_at || current.created_at,
            });
            setShowSuccess(true);
          }
          setError(
            current
              ? null
              : new Error(
                  text(
                    "Không tìm thấy lệnh trong cửa sổ lịch sử. Kiểm tra thiết bị trước khi tiếp tục.",
                    "Command is outside the history window. Inspect the device before continuing.",
                  ),
                ),
          );
        }
      } catch (e) {
        if (live) {
          setError(e);
          setOperation(null);
        }
      }
    };
    void load();
    const timer = setInterval(load, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, workflow.commandId, workflow.source]);
  useEffect(() => {
    if (showSuccess && dialog.current && !dialog.current.open)
      dialog.current.showModal();
  }, [showSuccess]);
  useEffect(() => {
    onWorkflowState?.({
      busy,
      attempted: !!workflow.attempted,
      complete: workflow.step === 5,
      dirty:
        workflow.step > 0 ||
        Number(workflow.quantity) !== 1 ||
        !!workflow.locationId ||
        checked,
    });
  }, [workflow, busy, checked, onWorkflowState]);
  useEffect(() => {
    if (
      embedded &&
      workflow.step === 5 &&
      workflow.commandId &&
      notifiedCompletion.current !== workflow.commandId
    ) {
      notifiedCompletion.current = workflow.commandId;
      onCompleted?.();
    }
  }, [embedded, workflow.step, workflow.commandId, onCompleted]);
  const products =
    data?.products.filter(
      (p) => p.is_active !== false && can("inventory.move", p.source_type),
    ) || [];
  const product =
    products.find(
      (p) =>
        String(p.id) === String(workflow.productId) &&
        p.source_type === workflow.source,
    ) ||
    (workflow.source === "ALL"
      ? products.find((p) => String(p.id) === String(workflow.productId))
      : null) ||
    workflow.product;
  const candidates = (data?.locations || []).filter(
    (l) =>
      l.source_type === product?.source_type &&
      (workflow.kind === "PUT"
        ? !l.capacity || l.quantity + Number(workflow.quantity) <= l.capacity
        : l.goods.some(
            (g) =>
              g.item_id === product.id &&
              g.available_quantity >= Number(workflow.quantity),
          )),
  );
  // Only racks/cabinets whose IPC can accept the command right now.
  const locations = candidates.filter(
    (l) =>
      !["FAULT", "BUSY"].includes(l.status) && l.ipc_id && !l.command_blocker,
  );
  const blockerLabels = {
    FAULT: text("rack đang lỗi", "rack fault"),
    BUSY: text("rack đang bận", "rack busy"),
    unassigned: text("chưa gán IPC", "no IPC assigned"),
    offline: text("IPC mất kết nối", "IPC offline"),
    not_synchronized: text("IPC chưa đồng bộ", "IPC not synchronized"),
    serial_disconnected: text("Serial chưa kết nối", "Serial disconnected"),
    hardware_disabled: text("điều khiển phần cứng đang tắt", "hardware control disabled"),
    pending_simulator: text("Simulation chưa hỗ trợ tủ", "cabinet not supported by Simulation"),
    simulation_offline: text("Simulation nhóm tủ chưa kết nối", "cabinet group Simulation not connected"),
    pending_operation: text("IPC còn lệnh chưa xử lý", "IPC has an unresolved command"),
  };
  const hiddenReasons = [
    ...new Set(
      candidates
        .filter((l) => !locations.includes(l))
        .map((l) =>
          ["FAULT", "BUSY"].includes(l.status)
            ? l.status
            : l.command_blocker || "unassigned",
        ),
    ),
  ].map((reason) => blockerLabels[reason] || reason);
  const location =
    locations.find((l) => String(l.id) === String(workflow.locationId)) ||
    (workflow.attempted ? workflow.location : null);
  const device = devices.find((d) => d.id === location?.ipc_id);
  const steps = [
    text("Sản phẩm", "Product"),
    text("Số lượng", "Quantity"),
    text("Vị trí", "Location"),
    text("Xác nhận", "Review"),
    text("IPC thực hiện", "Device execution"),
    text("Hoàn tất", "Complete"),
  ];
  const ready =
    operation?.execution_state === "completed" &&
    ["sent", "uncertain"].includes(operation.state) &&
    !error;
  // Returning releases the command as failed. Only offered once the IPC has
  // rejected/lost it, never while the rack is moving or awaiting a live result.
  const resolved = ["failed", "cancelled"].includes(operation?.state);
  const canReturn =
    resolved ||
    (["uncertain", "expired"].includes(operation?.state) &&
      !["moving", "completed"].includes(operation?.execution_state));
  async function returnToLocation() {
    if (inFlight.current || !canReturn || (!resolved && !inspected)) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!resolved) {
        const result = await api(
          `operations/${workflow.commandId}/confirm`,
          "POST",
          {
            success: false,
            note: [
              text(
                "Không thực hiện; người dùng đã kiểm tra thiết bị và quay lại chọn vị trí.",
                "Not executed; operator inspected the device and returned to location selection.",
              ),
              operation?.error,
            ]
              .filter(Boolean)
              .join(" "),
          },
        );
        if (result.state !== "failed")
          throw new Error(
            text("Lệnh chưa được giải phóng.", "Command was not released."),
          );
      }
      setWorkflow((old) => ({
        kind: old.kind,
        step: 2,
        quantity: old.quantity,
        productId: old.productId,
        source: old.source,
        locationId: "",
      }));
      setOperation(null);
      setInspected(false);
      setChecked(false);
    } catch (e) {
      setError(e);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function dispatch() {
    if (
      inFlight.current ||
      !product ||
      !location ||
      !can("inventory.move", product.source_type) ||
      !can("cabinet.view", product.source_type)
    )
      return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const command = workflow.requestKey
      ? workflow
      : {
          ...workflow,
          requestKey: crypto.randomUUID(),
          source: product.source_type,
          product,
          location,
        };
    update({ ...command, attempted: true, step: 4 });
    try {
      const result = await api("operations", "POST", {
        device_id: command.location.ipc_id,
        rack_id: command.location.rack_id,
        item_id: command.product.id,
        bin_id: command.location.id,
        kind: command.kind,
        quantity: Number(command.quantity),
        request_key: command.requestKey,
      });
      update({ commandId: result.id });
    } catch (e) {
      setError(e);
      if (
        !workflow.attempted &&
        e.response?.status >= 400 &&
        e.response?.status < 500
      )
        update({ attempted: false, step: 3, requestKey: null });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function confirm({ closeCabinet = false } = {}) {
    if (inFlight.current || !ready || !checked) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setCloseResult(null);
    try {
      const result = await api(
        `operations/${workflow.commandId}/confirm`,
        "POST",
        {
          success: true,
          note: text(
            "Người vận hành xác nhận thao tác hàng hóa hoàn tất.",
            "Operator confirmed the physical operation was completed.",
          ),
        },
      );
      if (result.state !== "confirmed")
        throw new Error(
          text(
            "Kết quả chưa được xác nhận.",
            "Outcome has not been confirmed.",
          ),
        );
      if (closeCabinet) {
        // The transaction is already confirmed; a failed CLOSE is reported
        // separately so the operator can close the rack from the devices page.
        // Confirming changed stock, so the Server rejects the CLOSE until the IPC
        // acknowledges the new revision. The request is idempotent per
        // operation, so retrying while it synchronizes is safe.
        setClosing(true);
        for (let attempt = 0; ; attempt++) {
          try {
            await api(`operations/${workflow.commandId}/close`, "POST", {});
            setCloseResult({ sent: true });
            break;
          } catch (e) {
            const syncing = String(
              e?.response?.data?.error || e?.message || "",
            ).includes("synchronized");
            if (!syncing || attempt >= 10) {
              setCloseResult({ error: e });
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
        }
        setClosing(false);
      }
      update({ step: 5, completedAt: new Date().toISOString() });
      setShowSuccess(true);
    } catch (e) {
      setError(e);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  function finish() {
    setShowSuccess(false);
    setCloseResult(null);
    sessionStorage.removeItem(storageKey);
    setWorkflow({
      kind: initialKind,
      step: 0,
      quantity: 1,
      productId: "",
      source,
    });
    setOperation(null);
    setChecked(false);
    if (embedded) onFinish?.();
    else navigate("Transactions");
  }
  if (!data)
    return error ? (
      <ErrorState retry={() => window.location.reload()}>
        {errorText(error)}
      </ErrorState>
    ) : (
      <LoadingState />
    );
  const SuccessContainer = embedded ? "div" : "dialog";
  return (
    <section className="stock-wizard">
      <h2>
        {text("Nhập / xuất theo từng bước", "Receive / issue step by step")}
      </h2>
      {workflow.attempted && workflow.source !== source && (
        <p className="notice">
          {text(
            "Đang tiếp tục giao dịch đã lưu. Nguồn và vị trí của lệnh được giữ nguyên.",
            "Continuing the saved transaction. Its source and location remain unchanged.",
          )}{" "}
          <StatusBadge value={workflow.source} />
        </p>
      )}
      <ol className="wizard-steps">
        {steps.map((label, index) => (
          <li
            key={label}
            className={
              index === workflow.step
                ? "current"
                : index < workflow.step
                  ? "done"
                  : ""
            }
            aria-current={index === workflow.step ? "step" : undefined}
          >
            <span>{index < workflow.step ? "✓" : index + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      {error && (
        <ErrorState>
          {errorText(error)}
          {String(
            error?.response?.data?.error || error?.message || "",
          ).includes(
            "Resolve pending operation before sending another command",
          ) &&
            can("dashboard.view", activeSource) && (
              <button
                className="secondary"
                onClick={() =>
                  navigate("Dashboard", { source_type: activeSource })
                }
              >
                {text(
                  "Xem thao tác đang chờ tại Dashboard",
                  "Review pending operations on Dashboard",
                )}
              </button>
            )}
        </ErrorState>
      )}
      {workflow.step < 4 && (
        <div className="wizard-body">
          {workflow.step === 0 && (
            <>
              {!embedded && (
                <div className="inv-tabs">
                  {["PUT", "PICK"].map((kind) => (
                    <button
                      key={kind}
                      className={workflow.kind === kind ? "" : "secondary"}
                      onClick={() => update({ kind })}
                    >
                      {kind === "PUT"
                        ? text("Nhập hàng", "Receive stock")
                        : text("Xuất hàng", "Issue stock")}
                    </button>
                  ))}
                </div>
              )}
              <label>
                {text("Sản phẩm", "Product")}
                <select
                  disabled={embedded}
                  aria-label={text("Sản phẩm", "Product")}
                  value={`${workflow.productId}:${workflow.source}`}
                  onChange={(e) => {
                    const [id, scope] = e.target.value.split(":");
                    update({ productId: id, source: scope, locationId: "" });
                  }}
                >
                  <option value="">
                    {text("Chọn sản phẩm", "Select a product")}
                  </option>
                  {products.map((p) => (
                    <option
                      key={`${p.id}:${p.source_type}`}
                      value={`${p.id}:${p.source_type}`}
                    >
                      {p.name} · {p.sku} · {p.source_type}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {workflow.step === 1 && (
            <>
              <h3>{product?.name}</h3>
              <label>
                {text("Số lượng", "Quantity")}
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={workflow.quantity}
                  onChange={(e) =>
                    update({ quantity: e.target.value, locationId: "" })
                  }
                />
              </label>
              <p className="muted">
                {text(
                  "Nhập số lượng thực tế cần giao dịch.",
                  "Enter the actual quantity to transact.",
                )}{" "}
                · {product?.unit}
              </p>
            </>
          )}
          {workflow.step === 2 && (
            <>
              <label>
                {text("Vị trí giao dịch", "Transaction location")}
                <select
                  aria-label={text("Vị trí giao dịch", "Transaction location")}
                  value={workflow.locationId || ""}
                  onChange={(e) => update({ locationId: e.target.value })}
                >
                  <option value="">
                    {text("Chọn vị trí", "Select a location")}
                  </option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.path} / {l.location_code} · {displayNumber(l.quantity)}
                    </option>
                  ))}
                </select>
              </label>
              {!locations.length && (
                <p className="empty">
                  {text(
                    "Không có vị trí phù hợp với số lượng và trạng thái hiện tại.",
                    "No location matches the quantity and current state.",
                  )}
                </p>
              )}
              {candidates.length > locations.length && (
                <p className="muted">
                  {text(
                    `Đã ẩn ${candidates.length - locations.length} vị trí chưa đủ điều kiện gửi lệnh: `,
                    `${candidates.length - locations.length} locations hidden because they cannot accept a command: `,
                  )}
                  {hiddenReasons.join(", ")}.
                </p>
              )}
              {location && (
                <p>
                  {location.path} <StatusBadge value={location.source_type} />{" "}
                  <StatusBadge value={location.status} />
                </p>
              )}
            </>
          )}
          {workflow.step === 3 && (
            <>
              <h3>
                {text("Kiểm tra trước khi gửi lệnh", "Review before sending")}
              </h3>
              <dl>
                <div>
                  <dt>{text("Sản phẩm", "Product")}</dt>
                  <dd>
                    {product?.name} · {product?.sku}
                  </dd>
                </div>
                <div>
                  <dt>{text("Số lượng", "Quantity")}</dt>
                  <dd>
                    {displayNumber(workflow.quantity)} {product?.unit}
                  </dd>
                </div>
                <div>
                  <dt>{text("Vị trí", "Location")}</dt>
                  <dd>
                    {location?.path} / {location?.location_code}
                  </dd>
                </div>
              </dl>
              <p>
                <StatusBadge value={product?.source_type} />{" "}
                <StatusBadge
                  value={device?.online ? "Online" : "Unconfirmed"}
                />
              </p>
              <p>
                {text(
                  "IPC sẽ mở rack. Kiểm tra hàng thực tế trước khi xác nhận giao dịch; tồn kho chưa thay đổi khi chỉ gửi lệnh.",
                  "IPC will open the rack. Verify the physical goods before confirming; sending the command does not change stock.",
                )}
              </p>
              {!can("cabinet.view", product?.source_type) && (
                <p className="notice">
                  {text(
                    "Cần quyền xem tủ để theo dõi lệnh thiết bị. Nhờ người quản trị cấp quyền phù hợp.",
                    "Cabinet view permission is required to track device execution. Ask your administrator for access.",
                  )}
                </p>
              )}
            </>
          )}
          <div className="wizard-actions">
            {workflow.step > 0 && (
              <button
                className="secondary"
                onClick={() => update({ step: workflow.step - 1 })}
              >
                {text("Quay lại", "Back")}
              </button>
            )}
            <button
              disabled={
                busy ||
                (workflow.step === 0 && !product) ||
                (workflow.step === 1 &&
                  (!Number.isInteger(Number(workflow.quantity)) ||
                    Number(workflow.quantity) < 1)) ||
                (workflow.step >= 2 && !location) ||
                (workflow.step === 3 &&
                  !can("cabinet.view", product?.source_type))
              }
              onClick={() =>
                workflow.step === 3
                  ? void dispatch()
                  : update({ step: workflow.step + 1 })
              }
            >
              {workflow.step === 3
                ? text("Gửi lệnh tới IPC", "Send to IPC")
                : text("Tiếp tục", "Continue")}
            </button>
          </div>
        </div>
      )}
      {workflow.step === 4 && (
        <div className="wizard-body">
          <h3>
            {workflow.product?.name} · {displayNumber(workflow.quantity)}{" "}
            {workflow.product?.unit}
          </h3>
          <p>
            {workflow.location?.path} / {workflow.location?.location_code}
          </p>
          <StatusBadge value={operation?.execution_state || "Unconfirmed"} />
          <p>
            {ready
              ? text(
                  "Rack đã mở. Thực hiện nhập/xuất, kiểm đếm rồi xác nhận kết quả.",
                  "Rack is open. Receive/issue the goods, count them and confirm the outcome.",
                )
              : operation?.execution_state === "awaiting_operator"
              ? text(
                  "IPC đã nhận đủ lệnh. Đang chờ người vận hành tại IPC xác nhận gửi lệnh xuống Simulation.",
                  "The IPC received the command and is waiting for its operator to confirm sending it to the Simulation.",
                )
              : text(
                  "Đang chờ kết quả thật từ IPC. Không gửi lại lệnh hoặc xác nhận khi chưa kiểm tra thiết bị.",
                  "Waiting for actual IPC feedback. Do not repeat or confirm before checking the device.",
                )}
          </p>
          {operation?.error && (
            <ErrorState>{errorText(operation.error)}</ErrorState>
          )}
          {ready && (
            <>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                />
                {text(
                  "Đã kiểm đếm và hoàn thành thao tác hàng hóa",
                  "I counted the goods and completed the physical operation",
                )}
              </label>
              <div className="wizard-complete">
                <button
                  className="success-action"
                  disabled={busy || !checked}
                  onClick={() => setAskClose(true)}
                >
                  {closing
                    ? text("Đang gửi lệnh đóng tủ…", "Sending close command…")
                    : busy
                    ? text("Đang xác nhận…", "Confirming…")
                    : text("Thao tác hoàn tất", "Operation complete")}
                </button>
              </div>
              {askClose && (
                <CloseCabinetDialog
                  text={text}
                  onCancel={() => setAskClose(false)}
                  onClose={() => {
                    setAskClose(false);
                    void confirm({ closeCabinet: true });
                  }}
                />
              )}
            </>
          )}
          {canReturn && (
            <div className="wizard-return">
              {!resolved && (
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={inspected}
                    onChange={(e) => setInspected(e.target.checked)}
                  />
                  {text(
                    "Đã kiểm tra thiết bị: rack không mở và không có thao tác hàng hóa",
                    "I inspected the device: the rack did not open and no goods were moved",
                  )}
                </label>
              )}
              <button
                className="secondary"
                disabled={busy || (!resolved && !inspected)}
                onClick={() => void returnToLocation()}
              >
                {text("Quay lại chọn vị trí", "Back to location selection")}
              </button>
            </div>
          )}
          {!canReturn && workflow.commandId && !ready && (
            <p className="muted">
              {text(
                "Có thể quay lại chọn vị trí khi IPC từ chối lệnh hoặc hết thời gian chờ phản hồi.",
                "You can return to location selection once the IPC rejects the command or the response times out.",
              )}
            </p>
          )}
          {resolved && (
            <button
              className="secondary"
              onClick={() => {
                sessionStorage.removeItem(storageKey);
                setWorkflow({
                  kind: initialKind,
                  step: 0,
                  quantity: 1,
                  productId: "",
                  source,
                });
                setOperation(null);
                setError(null);
              }}
            >
              {text("Kết thúc giao dịch đã hủy", "Close resolved transaction")}
            </button>
          )}
          {!workflow.commandId && (
            <button disabled={busy} onClick={() => void dispatch()}>
              {text("Kiểm tra lại yêu cầu", "Reconcile request")}
            </button>
          )}
          <details>
            <summary>{text("Chi tiết kỹ thuật", "Technical details")}</summary>
            <p>{workflow.commandId || workflow.requestKey}</p>
            <p>
              {text(
                "Khi mất phản hồi, kiểm tra lại dùng cùng mã yêu cầu để tránh tạo lệnh trùng.",
                "Reconciliation reuses the same request key to avoid duplicate commands.",
              )}
            </p>
          </details>
          <button
            className="secondary"
            onClick={() =>
              navigate("Cabinets", {
                ipc_id: workflow.location.ipc_id,
                cabinet_id: workflow.location.cabinet_id,
                source_type: workflow.source,
              })
            }
          >
            {text(
              "Xem thiết bị và xử lý lệnh",
              "Inspect device and resolve command",
            )}
          </button>
        </div>
      )}
      {workflow.step === 5 && !embedded && (
        <div className="wizard-body">
          <StatusBadge value="Completed" />
          <h3>{text("Giao dịch đã hoàn tất", "Transaction completed")}</h3>
          <p>
            {text(
              "Tủ giữ trạng thái hiện tại. Kiểm tra khu vực và đóng rack tại trang thiết bị khi cần.",
              "Cabinet retains its current state. Inspect the area and close the rack on the devices page when needed.",
            )}
          </p>
          <button onClick={finish}>
            {text("Xem lịch sử", "View history")}
          </button>
        </div>
      )}
      {(showSuccess || (embedded && workflow.step === 5)) && (
        <SuccessContainer
          ref={embedded ? undefined : dialog}
          className={
            embedded
              ? "transaction-success embedded-success"
              : "confirm-dialog transaction-success"
          }
          onCancel={embedded ? undefined : finish}
          role={embedded ? "status" : undefined}
          aria-label={text("Giao dịch hoàn tất", "Transaction completed")}
        >
          <StatusBadge value="Completed" />
          <h2>
            {workflow.kind === "PUT"
              ? text("Nhập hàng thành công", "Stock received")
              : text("Xuất hàng thành công", "Stock issued")}
          </h2>
          <p>
            <strong>{workflow.product?.name}</strong> ·{" "}
            {displayNumber(workflow.quantity)} {workflow.product?.unit}
          </p>
          <p>{workflow.location?.path}</p>
          <time>{formatDateTime(workflow.completedAt)}</time>
          {closeResult?.sent && (
            <p role="status">
              {text("Đã gửi lệnh đóng tủ tới IPC.", "Close command sent to the IPC.")}
            </p>
          )}
          {closeResult?.error && (
            <ErrorState>
              {text("Không gửi được lệnh đóng tủ: ", "Could not send the close command: ")}
              {errorText(closeResult.error)}
            </ErrorState>
          )}
          <div className="actions">
            <button className="success-action" onClick={finish}>{text("Xong", "Done")}</button>
          </div>
        </SuccessContainer>
      )}
    </section>
  );
}

function CloseCabinetDialog({ text, onCancel, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="close-cabinet-title"
      onCancel={onCancel}
    >
      <h2 id="close-cabinet-title">{text("Đóng tủ", "Close cabinet")}</h2>
      <p>{text("Bạn có muốn đóng tủ không?", "Do you want to close the cabinet?")}</p>
      <div className="actions">
        <button className="secondary" onClick={onCancel} autoFocus>
          {text("Hủy", "Cancel")}
        </button>
        <button className="success-action" onClick={onClose}>
          {text("Đóng", "Close")}
        </button>
      </div>
    </dialog>
  );
}
