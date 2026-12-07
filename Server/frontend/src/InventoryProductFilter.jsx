import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t, useLanguage } from "./i18n";

export default function InventoryProductFilter({ products, value, onApply }) {
  useLanguage();
  const options = [...new Map(products.map((p) => [String(p.id), p])).values()];
  const [draft, setDraft] = useState(new Set()),
    [query, setQuery] = useState(""),
    [open, setOpen] = useState(false);
  const panel = useRef(null),
    trigger = useRef(null),
    search = useRef(null),
    all = useRef(null),
    id = useId();
  const positionPanel = useRef(() => {});
  const visible = options.filter((p) =>
    [p.name, p.sku].some((v) =>
      String(v ?? "")
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
    ),
  );
  const count = visible.filter((p) => draft.has(String(p.id))).length;
  useEffect(() => {
    if (all.current)
      all.current.indeterminate = count > 0 && count < visible.length;
  }, [count, visible.length, open]);
  useEffect(() => {
    const node = panel.current;
    const toggle = (e) => {
      setOpen(e.newState === "open");
      if (e.newState === "closed" && node.contains(document.activeElement))
        trigger.current.focus({ preventScroll: true });
    };
    const position = () => {
      if (!node.matches(":popover-open")) return;
      const rect = trigger.current.getBoundingClientRect(),
        width = Math.min(360, innerWidth - 24);
      const below = innerHeight - rect.bottom - 12,
        above = rect.top - 12;
      const useBelow = below >= Math.min(320, above);
      const height = Math.min(480, Math.max(0, useBelow ? below : above));
      node.style.width = width + "px";
      node.style.maxHeight = height + "px";
      node.style.left =
        Math.max(12, Math.min(rect.left, innerWidth - width - 12)) + "px";
      node.style.top = useBelow ? rect.bottom + 6 + "px" : "auto";
      node.style.bottom = useBelow ? "auto" : innerHeight - rect.top + 6 + "px";
    };
    const onToggle = (e) => {
      toggle(e);
      position();
    };
    positionPanel.current = position;
    node.addEventListener("toggle", onToggle);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      node.removeEventListener("toggle", onToggle);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, []);
  const selectedCount =
    value == null
      ? options.length
      : options.filter((p) => value.has(String(p.id))).length;
  const toggleId = (id, checked) =>
    setDraft((old) => {
      const next = new Set(old);
      checked ? next.add(id) : next.delete(id);
      return next;
    });
  const close = () => {
    panel.current.hidePopover();
    trigger.current.focus({ preventScroll: true });
  };
  return (
    <div className="inventory-product-filter">
      <span id={`${id}-label`}>{t("productFilter.label")}</span>
      <button
        type="button"
        className="secondary product-filter-trigger"
        ref={trigger}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (panel.current.matches(":popover-open")) return close();
          setDraft(
            value == null
              ? new Set(options.map((p) => String(p.id)))
              : new Set(value),
          );
          setQuery("");
          panel.current.showPopover();
          positionPanel.current();
          search.current.focus({ preventScroll: true });
        }}
      >
        <span id={`${id}-value`}>
          {value == null
            ? t("productFilter.all")
            : t("productFilter.count", selectedCount)}
        </span>
        <span aria-hidden="true">▾</span>
      </button>
      {createPortal(
        <div
          id={id}
          ref={panel}
          popover="auto"
          role="dialog"
          aria-label={t("productFilter.label")}
          className="inventory-product-filter-panel"
        >
          <label>
            {t("productFilter.search")}
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("productFilter.search")}
            />
          </label>
          <label className="product-filter-option">
            <input
              ref={all}
              type="checkbox"
              checked={visible.length > 0 && count === visible.length}
              disabled={!visible.length}
              onChange={(e) => {
                const checked = e.target.checked;
                setDraft((old) => {
                  const next = new Set(old);
                  visible.forEach((p) =>
                    checked
                      ? next.add(String(p.id))
                      : next.delete(String(p.id)),
                  );
                  return next;
                });
              }}
            />
            {t(query ? "productFilter.allResults" : "productFilter.selectAll")}
          </label>
          <div className="product-filter-options">
            {visible.map((p) => (
              <label className="product-filter-option" key={p.id}>
                <input
                  type="checkbox"
                  checked={draft.has(String(p.id))}
                  onChange={(e) => toggleId(String(p.id), e.target.checked)}
                />
                <span>
                  <strong>{p.name || "—"}</strong>
                  <small>{p.sku || "—"}</small>
                </span>
              </label>
            ))}
            {!visible.length && (
              <p className="muted">{t("productFilter.noResults")}</p>
            )}
          </div>
          <footer>
            <button type="button" className="secondary" onClick={close}>
              {t("Cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                const chosen = new Set(
                  options
                    .filter((p) => draft.has(String(p.id)))
                    .map((p) => String(p.id)),
                );
                onApply(
                  options.length > 0 && chosen.size === options.length
                    ? null
                    : chosen,
                );
                close();
              }}
            >
              {t("productFilter.apply")}
            </button>
          </footer>
        </div>,
        document.body,
      )}
    </div>
  );
}
