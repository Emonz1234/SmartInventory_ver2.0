import React, { useCallback, useState } from "react";
import { t, useLanguage, errorText } from "./i18n";
import { Modal } from "./ui.jsx";
import StockWizard from "./StockWizard.jsx";

export default function InventoryProductActions({
  product,
  locations,
  api,
  session,
  can,
  navigate,
  onCompleted,
  onClose,
}) {
  const lang = useLanguage();
  const storageKey = `server-stock-workflow:${session.username}`;
  const [pending] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      return saved?.attempted ? saved : null;
    } catch {
      return null;
    }
  });
  const pendingOther =
    pending &&
    (String(pending.productId) !== String(product.id) ||
      pending.source !== product.source_type);
  const [kind, setKind] = useState(
    pending && !pendingOther ? pending.kind : null,
  );
  const [state, setState] = useState({});
  const [guard, setGuard] = useState(null);
  const [refreshError, setRefreshError] = useState(null);
  const [formVersion, setFormVersion] = useState(0);
  const permission =
    can("inventory.move", product.source_type) && product.is_active !== false;
  const putAllowed =
    permission &&
    locations.some(
      (l) =>
        ["AVAILABLE", "EMPTY"].includes(l.status) &&
        l.source_type === product.source_type,
    );
  const pickAllowed = permission && product.available_quantity > 0;
  const reason = (action) =>
    !permission
      ? t("inventoryActions.permission")
      : pendingOther
        ? t("inventoryActions.otherPending")
        : action === "PUT" && !putAllowed
          ? t("inventoryActions.noLocation")
          : action === "PICK" && !pickAllowed
            ? t("inventoryActions.noStock")
            : "";
  const refresh = useCallback(async () => {
    setRefreshError(null);
    try {
      await onCompleted();
    } catch (error) {
      setRefreshError(error);
    }
  }, [onCompleted]);
  const leave = (target) => {
    if (state.busy) return;
    if (state.complete) {
      sessionStorage.removeItem(storageKey);
      if (target === "close") onClose();
      else {
        setKind(null);
        setState({});
        setFormVersion((v) => v + 1);
      }
    } else if (state.attempted || state.dirty) setGuard(target);
    else if (target === "close") onClose();
    else {
      setKind(null);
      setState({});
      setFormVersion((v) => v + 1);
    }
  };
  return (
    <Modal
      title={lang === "en" ? "Choose a product action" : "Lựa chọn thao tác với sản phẩm"}
      className={`inventory-product-modal inventory-actions-modal${!kind ? " inventory-actions-select" : ""}`}
      busy={!!state.busy}
      onClose={() => leave("close")}
    >
      <div className="product-modal-body">
        <p className="inventory-action-product">
          {lang === "en" ? "You are working with product " : "Bạn đang thao tác với sản phẩm "}
          <strong>{product.name || "—"}</strong>.
        </p>
        {guard && (
          <div className="inventory-action-guard" role="alert">
            <p>
              {t(
                state.attempted
                  ? "inventoryActions.keepPending"
                  : "inventoryActions.unsaved",
              )}
            </p>
            <div className="actions">
              <button className="secondary" onClick={() => setGuard(null)}>
                {t("inventoryActions.continue")}
              </button>
              {(!state.attempted || guard === "close") && (
                <button
                  onClick={() => {
                    const target = guard;
                    setGuard(null);
                    if (state.complete) sessionStorage.removeItem(storageKey);
                    if (target === "close") onClose();
                    else {
                      setKind(null);
                      setState({});
                      setFormVersion((v) => v + 1);
                    }
                  }}
                >
                  {t(
                    state.attempted
                      ? "inventoryActions.closeKeep"
                      : "inventoryActions.discard",
                  )}
                </button>
              )}
            </div>
          </div>
        )}
        <div hidden={!!guard}>
          {refreshError && (
            <div className="error" role="alert">
              <p>{t("inventoryActions.refreshError")}</p>
              <p>{errorText(refreshError)}</p>
              <button className="secondary" onClick={refresh}>
                {t("Retry")}
              </button>
            </div>
          )}
          {!kind ? (
            <div className="inventory-action-choices">
              {pendingOther && (
                <p className="notice">{t("inventoryActions.otherPending")}</p>
              )}
              {[
                ["PUT", "Receive stock"],
                ["PICK", "Issue stock"],
              ].map(([action, label]) => (
                <div key={action}>
                  <button
                    className={action === "PUT" ? "inventory-action-receive" : "inventory-action-issue"}
                    disabled={!!reason(action)}
                    onClick={() => {
                      setState({});
                      setKind(action);
                    }}
                  >
                    {t(label)}
                  </button>
                  {reason(action) && <p className="muted">{reason(action)}</p>}
                </div>
              ))}
              {pendingOther && (
                <button
                  className="secondary"
                  onClick={() =>
                    navigate("Stock Operations", {
                      source_type: pending.source,
                      product_id: pending.productId,
                    })
                  }
                >
                  {t("inventoryActions.resume")}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="inventory-action-back">
                <button
                  className="secondary"
                  disabled={
                    !!state.busy || (!!state.attempted && !state.complete)
                  }
                  onClick={() => leave("select")}
                >
                  {t("inventoryActions.backToChoices")}
                </button>
                {state.attempted && !state.complete && (
                  <span className="muted">
                    {t("inventoryActions.finishPending")}
                  </span>
                )}
              </div>
              <StockWizard
                key={`${product.source_type}:${product.id}:${kind}:${formVersion}`}
                api={api}
                source={product.source_type}
                session={session}
                can={can}
                initialKind={kind}
                initialProduct={product.id}
                navigate={navigate}
                embedded
                onWorkflowState={setState}
                onCompleted={refresh}
                onFinish={onClose}
              />
            </>
          )}
        </div>
      </div>
      <footer className="product-modal-footer">
        <button
          className="secondary"
          disabled={!!state.busy}
          onClick={() => leave("close")}
        >
          {t("Close")}
        </button>
      </footer>
    </Modal>
  );
}
