import { formatNumber as displayNumber } from "./i18n";
import { t as localeText } from "./i18n";
import React, { useEffect, useRef, useState } from "react";
import { useLanguage, errorText, t } from "./i18n";

import { HeaderActions, Icon, Modal } from "./ui.jsx";

const labels = {
  "dashboard.view": ["Tổng quan", "Xem bảng tổng quan", "View dashboard"],
  "ipc.view": ["Thiết bị và vận hành", "Xem thiết bị IPC", "View IPC devices"],
  "ipc.manage": [
    "Thiết bị và vận hành",
    "Quản lý thiết bị và bảo trì",
    "Manage devices and maintenance",
  ],
  "cabinet.view": [
    "Thiết bị và vận hành",
    "Xem tủ và rack",
    "View cabinets and racks",
  ],
  "cabinet.control": [
    "Thiết bị và vận hành",
    "Điều khiển thủ công qua IPC",
    "Manual IPC control",
  ],
  "environment.view": [
    "Môi trường và cảnh báo",
    "Xem số liệu môi trường",
    "View environmental data",
  ],
  "alarm.view": [
    "Môi trường và cảnh báo",
    "Xem cảnh báo môi trường",
    "View environmental alerts",
  ],
  "alarm.acknowledge": [
    "Môi trường và cảnh báo",
    "Xác nhận cảnh báo",
    "Acknowledge alerts",
  ],
  "inventory.view": [
    "Hàng hóa và xuất nhập",
    "Xem hàng hóa và tồn kho",
    "View goods and stock",
  ],
  "inventory.create": [
    "Hàng hóa và xuất nhập",
    "Tạo hàng hóa và vị trí",
    "Create goods and locations",
  ],
  "inventory.update": [
    "Hàng hóa và xuất nhập",
    "Cập nhật hàng hóa và vị trí",
    "Update goods and locations",
  ],
  "inventory.delete": ["Hàng hóa và xuất nhập", "Xóa hàng hóa", "Delete goods"],
  "inventory.move": [
    "Hàng hóa và xuất nhập",
    "Xuất nhập và điều chuyển qua máy chủ",
    "Server stock operations",
  ],
  "user.view": ["Tài khoản và phân quyền", "Xem tài khoản", "View accounts"],
  "user.manage": [
    "Tài khoản và phân quyền",
    "Quản lý tài khoản",
    "Manage accounts",
  ],
  "role.manage": ["Tài khoản và phân quyền", "Quản lý vai trò", "Manage roles"],
  "audit.view": ["Hệ thống", "Xem nhật ký kiểm toán", "View audit logs"],
  "system.manage": [
    "Hệ thống",
    "Cấu hình hệ thống kỹ thuật",
    "Manage technical settings",
  ],
};
const englishGroups = {
  "Tổng quan": "Overview",
  "Thiết bị và vận hành": "Devices and operations",
  "Môi trường và cảnh báo": "Environment and alerts",
  "Hàng hóa và xuất nhập": "Goods and stock",
  "Tài khoản và phân quyền": "Accounts and access",
  "Hệ thống": "System",
};
const signature = (form) =>
  JSON.stringify([
    form.name,
    form.business_role,
    form.permissions.map((g) => `${g.permission}:${g.scope}`).sort(),
  ]);

export default function RoleManagement({ rows, session, api, onSaved }) {
  const language = useLanguage(),
    en = language === "en",
    text = (vi, eng) => (en ? eng : vi);
  const [policy, setPolicy] = useState(null),
    [loadError, setLoadError] = useState("");
  const [detail, setDetail] = useState(null),
    [form, setForm] = useState(null),
    [initial, setInitial] = useState("");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(null),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const isAdmin = session?.role === "Admin";
  useEffect(() => {
    let alive = true;
    api("permissions?editor=1")
      .then((value) => {
        if (alive) setPolicy(value);
      })
      .catch((e) => {
        if (alive) setLoadError(e);
      });
    return () => {
      alive = false;
    };
  }, [api]);
  const label = (p) => labels[p]?.[en ? 2 : 1] || p;
  const scopeLabel = (s) =>
    ({
      ALL: text("Cả hai nguồn", "Both sources"),
      REAL: text("Thực tế", "Real"),
      SIMULATION: text("Mô phỏng", "Simulation"),
    })[s] || s;
  const groups = (permissions) =>
    Object.entries(
      permissions.reduce((all, p) => {
        const group = labels[p]?.[0] || "Hệ thống";
        (all[group] ||= []).push(p);
        return all;
      }, {}),
    );
  function openEditor(row) {
    const next = row
      ? {
          id: row.id,
          name: row.name,
          business_role: row.business_role,
          permissions: row.permissions.map((g) => ({ ...g })),
        }
      : {
          name: "",
          business_role: "Operator",
          permissions: (policy?.required || []).map((permission) => ({
            permission,
            scope: "ALL",
          })),
        };
    setForm(next);
    setInitial(signature(next));
    setError("");
    setNotice("");
    setPassword("");
  }
  function closeForm() {
    if (sending.current) return;
    if (signature(form) !== initial) setConfirm("discard");
    else {
      setForm(null);
      setPassword("");
    }
  }
  function validate() {
    const name = form.name.trim();
    if (!name || name.length > 150)
      return text(
        "Nhập tên vai trò, tối đa 150 ký tự.",
        "Enter a role name, up to 150 characters.",
      );
    if (
      rows.some(
        (r) =>
          r.id !== form.id &&
          r.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      )
    )
      return text("Tên vai trò đã tồn tại.", "Role name already exists.");
    if (
      ["admin", "operator", "storekeeper"].includes(name.toLowerCase()) &&
      rows.find((r) => r.id === form.id)?.name !== name
    )
      return text(
        "Tên vai trò hệ thống đã được dành riêng.",
        "System role names are reserved.",
      );
    return "";
  }
  async function save() {
    if (sending.current) return;
    if (form.id && !password) {
      setError(
        text(
          "Nhập mật khẩu Admin đang đăng nhập.",
          "Enter your current Admin password.",
        ),
      );
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await api("roles", form.id ? "PATCH" : "POST", {
        ...form,
        name: form.name.trim(),
        ...(form.id ? { password } : {}),
      });
      onSaved(saved);
      setForm(null);
      setConfirm(null);
      setPassword("");
      setNotice(text("Đã lưu vai trò thành công.", "Role saved successfully."));
    } catch (e) {
      setError(e);
      setPassword("");
      // Return to the editor with every draft field intact; password must be re-entered.
      setConfirm(null);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const chips = (grants) => (
    <div className="role-chips">
      {grants.map((g) => (
        <span className="inv-chip" key={`${g.permission}:${g.scope}`}>
          {label(g.permission)} · {scopeLabel(g.scope)}
        </span>
      ))}
    </div>
  );
  return (
    <section className="role-management">
      {isAdmin && (
        <HeaderActions>
          <button disabled={!policy} onClick={() => openEditor(null)}>
            <Icon name="plus" />
            {text("Tạo vai trò", "Create role")}
          </button>
        </HeaderActions>
      )}
      <p className="muted">
        {text(
          "Quyền được kiểm tra tại backend. Nhóm nghiệp vụ giới hạn các quyền có thể cấp.",
          "The backend enforces permissions and business role boundaries.",
        )}
      </p>
      {loadError && (
        <p className="error" role="alert">
          {errorText(loadError)}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {t(notice)}
        </p>
      )}
      <div className="table-scroll">
        <table className="role-table">
          <thead>
            <tr>
              <th scope="col" className="numeric-cell">
                {text("STT", "No.")}
              </th>
              <th scope="col">{text("Tên vai trò", "Role name")}</th>
              <th scope="col" className="numeric-cell">
                {text("Số quyền", "Permissions")}
              </th>
              <th scope="col">{text("Thao tác", "Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.id}>
                <td className="numeric-cell">{index + 1}</td>
                <td>{row.name}</td>
                <td className="numeric-cell">
                  {displayNumber(
                    new Set(row.permissions.map((g) => g.permission)).size,
                  )}
                </td>
                <td>
                  <div className="actions table-actions">
                    <button
                      className="secondary"
                      onClick={() => setDetail(row)}
                    >
                      {text("Chi tiết phân quyền", "Permission details")}
                    </button>
                    {isAdmin &&
                      row.editable &&
                      row.business_role !== "Admin" && (
                        <button
                          className="secondary"
                          disabled={!policy}
                          onClick={() => openEditor(row)}
                        >
                          <Icon name="edit" />
                          {text("Sửa", "Edit")}
                        </button>
                      )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detail && (
        <Modal title={detail.name} onClose={() => setDetail(null)}>
          {groups([
            ...new Set(detail.permissions.map((g) => g.permission)),
          ]).map(([group, codes]) => (
            <section key={group}>
              <h3>{en ? englishGroups[group] : group}</h3>
              {chips(
                detail.permissions.filter((g) => codes.includes(g.permission)),
              )}
            </section>
          ))}
          {!detail.permissions.length && (
            <p>{text("Chưa có quyền.", "No permissions.")}</p>
          )}
          <footer className="actions">
            <button className="secondary" onClick={() => setDetail(null)}>
              {text("Đóng", "Close")}
            </button>
          </footer>
        </Modal>
      )}
      {form && (
        <Modal
          title={
            form.id
              ? text("Sửa vai trò", "Edit role")
              : text("Tạo vai trò", "Create role")
          }
          onClose={closeForm}
          busy={busy}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const message = validate();
              setError(message);
              if (!message) {
                setConfirm("save");
                setPassword("");
              }
            }}
          >
            <fieldset disabled={busy} className="role-fields">
              <label>
                {text("Tên vai trò", "Role name")}
                <input
                  autoFocus
                  required
                  maxLength={150}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </label>
              <label>
                {text("Nhóm nghiệp vụ", "Business role")}
                <select
                  aria-label={text("Nhóm nghiệp vụ", "Business role")}
                  disabled={!!form.id}
                  value={form.business_role}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      business_role: e.target.value,
                      permissions: policy.required.map((permission) => ({
                        permission,
                        scope: "ALL",
                      })),
                    })
                  }
                >
                  <option value="Operator">
                    {text(
                      "Operator — Kỹ thuật, bảo trì và vận hành IPC",
                      "Operator — Technical and IPC operations",
                    )}
                  </option>
                  <option value="Storekeeper">
                    {text(
                      "Storekeeper — Hàng hóa, xuất nhập qua máy chủ",
                      "Storekeeper — Goods and Server stock operations",
                    )}
                  </option>
                </select>
              </label>
              <p className="muted">
                {text(
                  "Quyền xem môi trường và cảnh báo được giữ bắt buộc. Nhóm nghiệp vụ không đổi sau khi tạo.",
                  "Environment and alert viewing are mandatory. The business role cannot change after creation.",
                )}
              </p>
              <h3>
                {text("Quyền đã chọn", "Selected permissions")} (
                {displayNumber(
                  new Set(form.permissions.map((g) => g.permission)).size,
                )}
                )
              </h3>
              <div className="role-chips">
                {form.permissions.map((g) => (
                  <span className="inv-chip" key={`${g.permission}:${g.scope}`}>
                    {label(g.permission)} · {scopeLabel(g.scope)}
                    {policy.required.includes(g.permission) ? (
                      <span aria-label={text("Bắt buộc", "Required")}> 🔒</span>
                    ) : (
                      <button
                        type="button"
                        className="role-chip-remove"
                        aria-label={`${text("Bỏ quyền", "Remove")} ${label(g.permission)} ${scopeLabel(g.scope)}`}
                        onClick={() =>
                          setForm({
                            ...form,
                            permissions: form.permissions.filter(
                              (p) => p !== g,
                            ),
                          })
                        }
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>
              {groups(
                policy.business_roles[form.business_role].filter((p) =>
                  policy.permissions.includes(p),
                ),
              ).map(([group, codes]) => (
                <fieldset className="role-permission-group" key={group}>
                  <legend>{en ? englishGroups[group] : group}</legend>
                  {codes.map((p) => {
                    const selected = form.permissions.some(
                        (g) => g.permission === p,
                      ),
                      required = policy.required.includes(p);
                    return (
                      <div className="role-permission" key={p}>
                        <label className="role-checkbox">
                          <input
                            type="checkbox"
                            checked={selected}
                            disabled={required}
                            onChange={() =>
                              setForm({
                                ...form,
                                permissions: selected
                                  ? form.permissions.filter(
                                      (g) => g.permission !== p,
                                    )
                                  : [
                                      ...form.permissions,
                                      { permission: p, scope: "ALL" },
                                    ],
                              })
                            }
                          />
                          {label(p)}
                          {required && " *"}
                        </label>
                        {selected && !required && (
                          <label className="role-scope">
                            {text("Nguồn", "Source")}
                            <select
                              aria-label={`${text("Nguồn", "Source")} ${label(p)}`}
                              value={
                                form.permissions.filter(
                                  (g) => g.permission === p,
                                ).length > 1
                                  ? "KEEP"
                                  : form.permissions.find(
                                      (g) => g.permission === p,
                                    ).scope
                              }
                              onChange={(e) =>
                                setForm({
                                  ...form,
                                  permissions: [
                                    ...form.permissions.filter(
                                      (g) => g.permission !== p,
                                    ),
                                    { permission: p, scope: e.target.value },
                                  ],
                                })
                              }
                            >
                              <option value="ALL">{scopeLabel("ALL")}</option>
                              <option value="REAL">{scopeLabel("REAL")}</option>
                              <option value="SIMULATION">
                                {scopeLabel("SIMULATION")}
                              </option>
                              {form.permissions.filter(
                                (g) => g.permission === p,
                              ).length > 1 && (
                                <option value="KEEP">
                                  {text(
                                    "Giữ phạm vi hiện tại",
                                    "Keep existing scopes",
                                  )}
                                </option>
                              )}
                            </select>
                          </label>
                        )}
                      </div>
                    );
                  })}
                </fieldset>
              ))}
            </fieldset>
            {error && (
              <p className="error" role="alert">
                {errorText(error)}
              </p>
            )}
            <footer className="actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={closeForm}
              >
                {text("Đóng", "Close")}
              </button>
              <button type="submit" className="success-action" disabled={busy}>
                {busy ? text("Đang lưu…", "Saving…") : text("Lưu", "Save")}
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={
            confirm === "discard"
              ? text("Bỏ thay đổi?", "Discard changes?")
              : text("Xác nhận lưu vai trò", "Confirm role save")
          }
          busy={busy}
          onClose={() => {
            setConfirm(null);
            setPassword("");
          }}
        >
          {confirm === "discard" ? (
            <>
              <p>
                {text(
                  "Nội dung chưa lưu sẽ bị mất.",
                  "Unsaved changes will be lost.",
                )}
              </p>
              <div className="actions">
                <button
                  className="secondary"
                  autoFocus
                  onClick={() => setConfirm(null)}
                >
                  {text("Tiếp tục chỉnh sửa", "Continue editing")}
                </button>
                <button
                  onClick={() => {
                    setConfirm(null);
                    setForm(null);
                    setPassword("");
                  }}
                >
                  {text("Bỏ thay đổi", "Discard changes")}
                </button>
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <p>
                <strong>{form.name.trim()}</strong> ·{" "}
                {displayNumber(
                  new Set(form.permissions.map((g) => g.permission)).size,
                )}{" "}
                {text("quyền đã chọn", "selected permissions")}
              </p>
              {form.id && (
                <label>
                  {text(
                    "Mật khẩu Admin đang đăng nhập",
                    "Current Admin password",
                  )}
                  <input
                    type="password"
                    autoFocus
                    required
                    autoComplete="current-password"
                    value={password}
                    disabled={busy}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  autoFocus={!form.id}
                  disabled={busy}
                  onClick={() => {
                    setConfirm(null);
                    setPassword("");
                  }}
                >
                  {text("Hủy", "Cancel")}
                </button>
                <button type="submit" className="success-action" disabled={busy}>
                  {busy
                    ? text("Đang lưu…", "Saving…")
                    : text("Xác nhận", "Confirm")}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </section>
  );
}
