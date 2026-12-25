import { formatNumber as displayNumber } from "./i18n";
import { t as localeTemplate } from "./i18n";
import { t as localeText } from "./i18n";
import { formatDateTime } from "./i18n";
import { ProductEditor, ProductActions } from "./CatalogManagement.jsx";
import InventoryProductFilter from "./InventoryProductFilter.jsx";
import InventoryProductDetails from "./InventoryProductDetails.jsx";
import InventoryProductActions from "./InventoryProductActions.jsx";
import { t as uiText, errorText, useLanguage, LanguageSelector } from "./i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { FilterPanel, HeaderActions, Icon, StatusBadge, LoadingState, Pagination, ErrorState } from "./ui.jsx";

const PAGE_SIZE = 10;
export const LOW_OR_OUT = "low_or_out";
const date = (value) => (value ? formatDateTime(value) : "—");
export const Chip = StatusBadge;
const groups = (rows, field) =>
  rows.reduce(
    (all, row) => ({ ...all, [row[field]]: [...(all[row[field]] || []), row] }),
    {},
  );

// An emptied location keeps its stock row with quantity 0; it no longer holds the product.
export const stockedLocations = (product) =>
  (product.locations || []).filter((l) => l.quantity !== 0);
// Default order: out-of-stock last, then source, cabinet and rack of the first stocked location.
const compareProducts = (a, b) => {
  const [x, y] = [a, b].map((p) => stockedLocations(p)[0] || {});
  return (
    (a.quantity === 0) - (b.quantity === 0) ||
    (a.source_type === "SIMULATION") - (b.source_type === "SIMULATION") ||
    (x.cabinet_index ?? 0) - (y.cabinet_index ?? 0) ||
    (x.rack_index ?? 0) - (y.rack_index ?? 0) ||
    String(a.name ?? "").localeCompare(String(b.name ?? ""), undefined, { numeric: true })
  );
};

export default function Inventory({
  api,
  source,
  setSource,
  session,
  can,
  version,
  navigate,
  initialProduct,
  initialStockStatus,
}) {
  const language = useLanguage();
  const stockAction = (pick) =>
    language === "en"
      ? pick
        ? "Issue stock"
        : "Receive stock"
      : pick
        ? "Xuất hàng"
        : "Nhập hàng";
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0);
  const [mode, setMode] = useState("By Product"),
    [query, setQuery] = useState(""),
    [filters, setFilters] = useState({ stock_status: initialStockStatus });
  const [selected, setSelected] = useState(null),
    [tab, setTab] = useState("Locations");
  const [historyRows, setHistoryRows] = useState([]),
    [historyOffset, setHistoryOffset] = useState(0),
    [historyMore, setHistoryMore] = useState(false),
    [historyBusy, setHistoryBusy] = useState(false),
    [historyError, setHistoryError] = useState("");
  const [adjust, setAdjust] = useState(null),
    [quantity, setQuantity] = useState(""),
    [reason, setReason] = useState(""),
    [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState("");
  const [visibleProducts, setVisibleProducts] = useState(null);
  const [productPage, setProductPage] = useState(0);
  const [productSort, setProductSort] = useState(null);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [catalogNotice, setCatalogNotice] = useState("");
  const [detailSelection, setDetailSelection] = useState(null);
  const [actionSelection, setActionSelection] = useState(null);
  const currentScope = useRef(source);
  currentScope.current = source;
  const refreshInventory = useCallback(async () => {
    const scope = source;
    const value = await api("inventory-overview?source_type=" + scope);
    if (currentScope.current === scope) setData(value);
  }, [api, source]);
  useEffect(() => setProductPage(0), [source, query, filters, visibleProducts]);
  const dialog = useRef(null),
    opener = useRef(null),
    requestKey = useRef(null);
  useEffect(() => {
    setData(null);
    setError("");
    setSelected(null);
    setDetailSelection(null);
    setActionSelection(null);
    setAdjust(null);
    setFilters({ stock_status: initialStockStatus });
  }, [source]);
  useEffect(() => {
    let live = true;
    const load = () =>
      api("inventory-overview?source_type=" + source)
        .then((value) => {
          if (live) {
            setData(value);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(e);
        });
    load();
    const timer = setInterval(load, 10000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [source, version, reload]);
  useEffect(() => {
    if (selected && dialog.current && !dialog.current.open) {
      dialog.current.show();
      dialog.current.querySelector("button")?.focus();
    }
  }, [selected]);
  useEffect(() => {
    if (!selected || tab !== "Transactions") return;
    let live = true;
    setHistoryBusy(true);
    setHistoryError("");
    api(
      `inventory-overview?source_type=${selected.source_type}&item_id=${selected.id}&offset=${historyOffset}`,
    )
      .then((value) => {
        if (live) {
          setHistoryRows((old) =>
            historyOffset
              ? [...old, ...value.transactions]
              : value.transactions,
          );
          setHistoryMore(value.transactions.length === 100);
        }
      })
      .catch((e) => {
        if (live) setHistoryError(e);
      })
      .finally(() => {
        if (live) setHistoryBusy(false);
      });
    return () => {
      live = false;
    };
  }, [selected, tab, historyOffset]);
  const product = data?.products.find(
    (p) => p.id === selected?.id && p.source_type === selected?.source_type,
  );
  const open = (p) => {
    opener.current = document.activeElement;
    setSelected(p);
    setTab("Locations");
    setAdjust(null);
    setSaveError("");
    setHistoryRows([]);
    setHistoryOffset(0);
  };
  const initialOpened = useRef(null);
  useEffect(() => {
    if (
      initialProduct &&
      data &&
      initialOpened.current !== `${initialProduct}:${source}`
    ) {
      const found = data.products.find(
        (p) => String(p.id) === String(initialProduct),
      );
      if (found) {
        initialOpened.current = `${initialProduct}:${source}`;
        open(found);
      }
    }
  }, [initialProduct, data?.products]);
  const close = () => {
    setSelected(null);
    setAdjust(null);
    opener.current?.focus();
  };
  const change = (field, value) =>
    setFilters((old) => ({
      ...old,
      [field]: value,
      ...(field === "ipc_id" ? { cabinet_id: "" } : {}),
    }));
  const matchesLocation = (l) =>
    (!filters.ipc_id || l.ipc_id === filters.ipc_id) &&
    (!filters.cabinet_id || String(l.cabinet_id) === filters.cabinet_id);
  const products = (data?.products || []).filter(
    (p) =>
      (visibleProducts === null || visibleProducts.has(String(p.id))) &&
      [p.name, p.sku, p.barcode].some((v) =>
        v.toLowerCase().includes(query.toLowerCase()),
      ) &&
      (filters.active_status === "all" ||
        (filters.active_status === "inactive"
          ? p.is_active === false
          : p.is_active !== false)) &&
      (!filters.category || p.category === filters.category) &&
      (!filters.stock_status ||
        (filters.stock_status === LOW_OR_OUT
          ? p.stock_status !== "Normal"
          : p.stock_status === filters.stock_status)) &&
      (!filters.sync_status || p.sync_status === filters.sync_status) &&
      (!(filters.ipc_id || filters.cabinet_id) ||
        p.locations.some(matchesLocation)),
  );
  const sortedProducts = productSort
    ? [...products].sort((a, b) => {
        const av = a[productSort.key],
          bv = b[productSort.key];
        return (
          (typeof av === "number"
            ? av - bv
            : String(av ?? "").localeCompare(String(bv ?? ""), undefined, {
                numeric: true,
              })) * productSort.direction
        );
      })
    : [...products].sort(compareProducts);
  const currentProductPage = Math.min(
    productPage,
    Math.max(0, Math.ceil(products.length / PAGE_SIZE) - 1),
  );
  const sortProducts = (key) => {
    setProductSort({
      key,
      direction: productSort?.key === key ? -productSort.direction : 1,
    });
    setProductPage(0);
  };
  const locations = (data?.locations || []).filter(
    (l) =>
      matchesLocation(l) &&
      (!filters.sync_status || l.sync_status === filters.sync_status) &&
      ((visibleProducts === null &&
        !query &&
        !filters.category &&
        !filters.stock_status) ||
        l.goods.some((g) =>
          products.some(
            (p) => p.id === g.item_id && p.source_type === l.source_type,
          ),
        )),
  );
  if (error)
    return (
      <ErrorState retry={() => setReload((v) => v + 1)}>
        {errorText(error)}
      </ErrorState>
    );
  if (!data)
    return (
      <section>
        <LoadingState>{uiText("Đang tải Inventory…")}</LoadingState>
      </section>
    );
  const detailsProduct =
    detailSelection?.scope === source
      ? data.products.find(
          (p) =>
            p.id === detailSelection.id &&
            p.source_type === detailSelection.source_type,
        )
      : null;
  const actionProduct =
    actionSelection?.scope === source
      ? data.products.find(
          (p) =>
            p.id === actionSelection.id &&
            p.source_type === actionSelection.source_type,
        )
      : null;
  const productColumns = [
    ["index", null, "index"],
    ["product", "name", "product"],
    ["category", null, "category"],
    ["total", "quantity", "total"],
    ["available", null, "available"],
    ["stock", "stock_status", "stock"],
    ["location", null, "location"],
    ["actions", null, "actions"],
  ];
  return (
    <div className="inventory-workspace">
      {catalogNotice && <p role="status">{uiText(catalogNotice)}</p>}
      <HeaderActions>
        {navigate && can("inventory.move") && (
          <>
            <button
              onClick={() => navigate("Stock Operations", { kind: "PUT" })}
            >
              <Icon name="inbound" />
              {stockAction(false)}
            </button>
            <button
              className="secondary"
              onClick={() => navigate("Stock Operations", { kind: "PICK" })}
            >
              <Icon name="outbound" />
              {stockAction(true)}
            </button>
          </>
        )}
        {session.grants?.["inventory.create"]?.includes("ALL") && (
          <button
            className="secondary"
            onClick={() => setCreatingProduct((v) => !v)}
          >
            <Icon name="plus" />
            {language === "en" ? "Add product" : "Thêm sản phẩm"}
          </button>
        )}
      </HeaderActions>
      {session.grants?.["inventory.create"]?.includes("ALL") &&
        creatingProduct && (
          <div className="inv-catalog">
            <CatalogForm
              api={api}
              session={session}
              source={source}
              onSave={() => {
                setReload((v) => v + 1);
                setCreatingProduct(false);
                setCatalogNotice("Product created successfully.");
              }}
            />
          </div>
        )}
      <FilterPanel
        count={
          [filters.ipc_id, filters.cabinet_id, filters.sync_status, visibleProducts]
            .filter(Boolean).length +
          (filters.active_status && filters.active_status !== "active" ? 1 : 0)
        }
        onClear={
          (query || visibleProducts || Object.values(filters).some(Boolean)) &&
          (() => {
            setQuery("");
            setVisibleProducts(null);
            setFilters({});
          })
        }
        tools={
          <div
            className="inv-tabs"
            role="group"
            aria-label={uiText("productFilter.viewBy")}
          >
            {["By Product", "By Location"].map((v) => (
              <button
                key={v}
                className={mode === v ? "active" : "secondary"}
                aria-pressed={mode === v}
                onClick={() => setMode(v)}
              >
                {uiText(v)}
              </button>
            ))}
          </div>
        }
        more={
          <>
            <InventoryProductFilter
              products={data.products}
              value={visibleProducts}
              onApply={setVisibleProducts}
            />
            <label>
              {language === "en" ? "Product status" : "Trạng thái sản phẩm"}
              <select
                value={filters.active_status || "active"}
                onChange={(e) => change("active_status", e.target.value)}
              >
                <option value="active">{uiText("Active")}</option>
                <option value="inactive">{uiText("Inactive")}</option>
                <option value="all">{language === "en" ? "All" : "Tất cả"}</option>
              </select>
            </label>
            <Select
              label={localeText("IPC")}
              value={filters.ipc_id}
              onChange={(v) => change("ipc_id", v)}
              options={data.devices.map((d) => [d.id, d.id + " · " + d.name])}
            />
            <Select
              label={language === "en" ? "Cabinet group" : "Nhóm tủ"}
              value={filters.cabinet_id}
              onChange={(v) => change("cabinet_id", v)}
              options={[
                ...new Map(
                  data.locations
                    .filter((l) => !filters.ipc_id || l.ipc_id === filters.ipc_id)
                    .map((l) => [l.cabinet_id, [String(l.cabinet_id), l.cabinet]]),
                ).values(),
              ]}
            />
            <Select
              label={uiText("Sync Status")}
              translateOptions
              value={filters.sync_status}
              onChange={(v) => change("sync_status", v)}
              options={["Synced", "Pending", "Failed"]}
            />
          </>
        }
      >
        <label className="filter-search">
          {uiText("Search")}
          <input
            type="search"
            placeholder={uiText("Product Name / SKU / Barcode")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Select
          label={uiText("Category")}
          value={filters.category}
          onChange={(v) => change("category", v)}
          options={[...new Set(data.products.map((p) => p.category))]}
        />
        <Select
          label={uiText("Stock Status")}
          translateOptions
          value={filters.stock_status}
          onChange={(v) => change("stock_status", v)}
          options={[
            "Normal",
            "Low Stock",
            "Out of Stock",
            [LOW_OR_OUT, language === "en" ? "Low or out of stock" : "Sắp hết hoặc hết hàng"],
          ]}
        />
      </FilterPanel>
      {mode === "By Product" ? (
        <section>
          <div className="inventory-table-scroll">
            <table className="inventory-product-table">
              <colgroup>
                {productColumns.map(([column]) => (
                  <col key={column} className={`column-${column}`} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  {productColumns.map(([column, sortKey, label]) => {
                    const title = uiText(`inventoryTable.${label}`);
                    return (
                      <th
                        key={column}
                        scope="col"
                        className={
                          ["index", "total", "available"].includes(column)
                            ? "numeric-cell"
                            : undefined
                        }
                        aria-sort={
                          sortKey
                            ? productSort?.key === sortKey
                              ? productSort.direction === 1
                                ? "ascending"
                                : "descending"
                              : "none"
                            : undefined
                        }
                      >
                        {sortKey ? (
                          <button
                            className="sort-button"
                            onClick={() => sortProducts(sortKey)}
                          >
                            <span className="sort-label">{title}</span>
                            <span aria-hidden="true">
                              {productSort?.key === sortKey
                                ? productSort.direction === 1
                                  ? "↑"
                                  : "↓"
                                : "↕"}
                            </span>
                          </button>
                        ) : (
                          title
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sortedProducts
                  .slice(currentProductPage * PAGE_SIZE, (currentProductPage + 1) * PAGE_SIZE)
                  .map((p, rowIndex) => {
                    const places = stockedLocations(p);
                    return (
                    <tr
                      style={{ opacity: p.is_active === false ? 0.5 : 1 }}
                      className={`inv-product-row${p.quantity === 0 ? " is-out-of-stock" : ""}`}
                      key={p.id + p.source_type}
                      data-testid={"product-" + p.sku + "-" + p.source_type}
                    >
                      <td
                        className="numeric-cell product-index"
                        data-label={uiText("inventoryTable.index")}
                      >
                        {currentProductPage * PAGE_SIZE + rowIndex + 1}
                      </td>
                      <td
                        className="product-cell"
                        data-label={uiText("inventoryTable.product")}
                      >
                        <div className="table-cell-stack">
                          <a
                            className="link product-name-link"
                            href="#product"
                            onClick={(event) => {
                              event.preventDefault();
                              open(p);
                            }}
                          >
                            {p.name || "—"}
                          </a>
                        </div>
                      </td>
                      <td
                        className="product-category"
                        data-label={uiText("inventoryTable.category")}
                      >
                        {p.category || "—"}
                      </td>
                      <td
                        className="numeric-cell"
                        data-label={uiText("inventoryTable.total")}
                      >
                        {displayNumber(p.quantity)}
                        {p.unit && p.quantity != null && p.quantity !== ""
                          ? ` ${p.unit}`
                          : ""}
                      </td>
                      <td
                        className="numeric-cell"
                        data-label={uiText("inventoryTable.available")}
                      >
                        {displayNumber(p.available_quantity)}
                        {p.unit &&
                        p.available_quantity != null &&
                        p.available_quantity !== ""
                          ? ` ${p.unit}`
                          : ""}
                      </td>
                      <td
                        className="product-stock"
                        data-label={uiText("inventoryTable.stock")}
                      >
                        <Chip
                          value={
                            p.is_active === false ? "Inactive" : p.stock_status
                          }
                        />
                      </td>
                      <td
                        className="product-location"
                        data-label={uiText("inventoryTable.location")}
                      >
                        <div className="table-cell-stack">
                          <span>
                            {places[0]?.cabinet ||
                              uiText("Chưa có vị trí")}
                          </span>
                          {places.length > 0 && (
                            <small className="muted">
                              {places[0]?.rack || "—"}
                              {places.length > 1
                                ? ` ${uiText("inventoryTable.moreLocations", places.length - 1)}`
                                : ""}
                            </small>
                          )}
                        </div>
                      </td>
                      <td data-label={uiText("inventoryTable.actions")}>
                        <div className="actions table-actions">
                          <button
                            className="secondary product-details-button"
                            onClick={() =>
                              setDetailSelection({
                                id: p.id,
                                source_type: p.source_type,
                                scope: source,
                              })
                            }
                          >
                            {uiText("inventoryTable.details")}
                          </button>
                          {navigate &&
                            can("inventory.move", p.source_type) &&
                            p.is_active !== false && (
                              <button
                                className="secondary"
                                onClick={() =>
                                  setActionSelection({
                                    id: p.id,
                                    source_type: p.source_type,
                                    scope: source,
                                  })
                                }
                              >
                                {uiText("inventoryActions.open")}
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
          {products.length > PAGE_SIZE && (
            <Pagination
              page={currentProductPage}
              total={products.length}
              size={PAGE_SIZE}
              onChange={setProductPage}
            />
          )}
          {!products.length && (
            <p className="empty">
              {uiText(
                visibleProducts?.size === 0
                  ? "productFilter.noneSelected"
                  : data?.products?.length
                    ? "Không có sản phẩm phù hợp. Hãy đổi bộ lọc."
                    : "Chưa có sản phẩm. Bấm Thêm sản phẩm để tạo.",
              )}
            </p>
          )}
        </section>
      ) : (
        <section className="inv-tree">
          {Object.entries(groups(locations, "ipc_id")).map(([ipc, ls]) => (
            <details key={ipc} open>
              <summary>
                {ipc} <Chip value={ls[0].source_type} />
              </summary>
              {Object.entries(groups(ls, "cabinet_id")).map(([cabinet, rs]) => (
                <details key={cabinet} open>
                  <summary>
                    {rs[0].cabinet ||
                      localeTemplate(
                        "Cabinet {0}",
                        String(rs[0].cabinet_index).padStart(2, "0"),
                      )}
                  </summary>
                  {Object.entries(groups(rs, "rack_id")).map(([rack, bins]) => (
                    <details key={rack} open>
                      <summary>
                        {bins[0].rack_index
                          ? localeTemplate(
                              "Rack {0}",
                              String(bins[0].rack_index).padStart(2, "0"),
                            )
                          : bins[0].rack}
                      </summary>
                      {bins.map((l) => (
                        <div className="inv-location" key={l.id}>
                          <div>
                            <strong>{l.location_code}</strong>{" "}
                            <Chip value={l.status} />{" "}
                            <Chip value={l.sync_status} />
                            <small>
                              {" "}
                              {uiText("Capacity:")} {displayNumber(l.quantity)}{" "}
                              / {l.capacity ?? "—"}
                            </small>
                          </div>
                          {l.goods
                            .filter((g) =>
                              products.some(
                                (p) =>
                                  p.id === g.item_id &&
                                  p.source_type === l.source_type,
                              ),
                            )
                            .map((g) => (
                              <button
                                className="link"
                                key={g.item_id}
                                onClick={() =>
                                  open(
                                    data.products.find(
                                      (p) =>
                                        p.id === g.item_id &&
                                        p.source_type === l.source_type,
                                    ),
                                  )
                                }
                              >
                                {g.name} × {displayNumber(g.quantity)}
                              </button>
                            ))}
                          {!l.goods.length && (
                            <span className="muted">
                              {uiText("Rack trống")}
                            </span>
                          )}
                        </div>
                      ))}
                    </details>
                  ))}
                </details>
              ))}
            </details>
          ))}
          {!locations.length && (
            <p className="empty">
              {uiText(
                visibleProducts?.size === 0
                  ? "productFilter.noneSelected"
                  : "Không có vị trí phù hợp.",
              )}
            </p>
          )}
        </section>
      )}
      <p className="muted">
        {uiText(
          "Tồn khả dụng không tính các vị trí đang bận hoặc đang lỗi.",
        )}
      </p>
      {detailSelection && detailSelection.scope === source && (
        <InventoryProductDetails
          key={`${detailSelection.source_type}:${detailSelection.id}`}
          product={detailsProduct}
          onClose={() => setDetailSelection(null)}
        />
      )}
      {actionSelection && actionSelection.scope === source && actionProduct && (
        <InventoryProductActions
          key={`${actionSelection.source_type}:${actionSelection.id}`}
          product={actionProduct}
          locations={data.locations}
          api={api}
          session={session}
          can={can}
          navigate={navigate}
          onCompleted={refreshInventory}
          onClose={() => setActionSelection(null)}
        />
      )}
      {product && (
        <dialog
          ref={dialog}
          className="inv-drawer"
          aria-label={product.name}
          onCancel={close}
          onClose={close}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
          }}
        >
          <div className="toolbar">
            <LanguageSelector />
            <div>
              <h2>{product.name}</h2>
              <Chip value={product.source_type} />
            </div>
            <button
              className="secondary"
              onClick={close}
              aria-label={uiText("Đóng chi tiết")}
            >
              {" "}
              {uiText("Đóng ×")}{" "}
            </button>
          </div>
          <dl className="inv-overview">
            {Object.entries({
              SKU: product.sku,
              Barcode: product.barcode || "—",
              Category: product.category,
              Unit: product.unit,
              "Total Quantity": product.quantity,
              "Available Quantity": product.available_quantity,
              "Min Stock": product.min_stock,
              "Max Stock": product.max_stock || "—",
            }).map(([k, v]) => (
              <div key={k}>
                <dt>{uiText(k)}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <Chip value={product.stock_status} />
          {navigate &&
            can("inventory.move", product.source_type) &&
            product.is_active !== false && (
              <div className="actions">
                <button
                  disabled={
                    !data.locations.some(
                      (l) =>
                        ["AVAILABLE", "EMPTY"].includes(l.status) &&
                        l.source_type === product.source_type,
                    )
                  }
                  title={
                    language === "en"
                      ? "Requires an available storage location"
                      : "Cần vị trí lưu trữ khả dụng"
                  }
                  onClick={() =>
                    navigate("Stock Operations", {
                      kind: "PUT",
                      product_id: product.id,
                      source_type: product.source_type,
                    })
                  }
                >
                  {stockAction(false)}
                </button>
                <button
                  className="secondary"
                  title={
                    product.available_quantity <= 0
                      ? language === "en"
                        ? "No stock at an available location"
                        : "Không có hàng tại vị trí khả dụng"
                      : ""
                  }
                  disabled={product.available_quantity <= 0}
                  onClick={() =>
                    navigate("Stock Operations", {
                      kind: "PICK",
                      product_id: product.id,
                      source_type: product.source_type,
                    })
                  }
                >
                  {stockAction(true)}
                </button>
              </div>
            )}
          {session.grants?.["inventory.update"]?.includes("ALL") && (
            <details className="inv-catalog">
              <summary>{uiText("Cập nhật thông tin sản phẩm")}</summary>
              <CatalogForm
                key={product.id}
                api={api}
                source={source}
                product={product}
                session={session}
                onSave={async () =>
                  setData(await api("inventory-overview?source_type=" + source))
                }
              />
            </details>
          )}
          {navigate && session.grants?.["audit.view"]?.includes("ALL") && (
            <button
              className="secondary"
              onClick={() => {
                setSource("ALL");
                navigate("Audit Logs", {
                  resource: "items",
                  object_id: product.id,
                });
              }}
            >
              {language === "en"
                ? "Product change history"
                : "Lịch sử thay đổi sản phẩm"}
            </button>
          )}
          <ProductActions
            api={api}
            source={product.source_type}
            session={session}
            products={[product]}
            onSave={async () =>
              setData(await api("inventory-overview?source_type=" + source))
            }
            single
          />
          <div className="inv-tabs">
            {["Locations", "Transactions"].map((t) => (
              <button
                key={t}
                className={tab === t ? "active" : "secondary"}
                onClick={() => {
                  setTab(t);
                  setHistoryOffset(0);
                }}
              >
                {uiText(t)}
              </button>
            ))}
          </div>
          {tab === "Locations" ? (
            product.locations.map((l) => (
              <article className="inv-location" key={l.id}>
                <strong>{l.path}</strong>
                <small>
                  {l.shelf} / {l.location_code}
                </small>
                <div>
                  <Chip value={l.source_type} /> <Chip value={l.status} />{" "}
                  <Chip value={l.sync_status} />
                </div>
                <p>
                  {" "}
                  {uiText("Quantity:")} <b>{displayNumber(l.quantity)}</b>{" "}
                  {uiText("· Available:")} {displayNumber(l.available_quantity)}{" "}
                  {uiText("· Capacity:")} {displayNumber(l.occupied_quantity)} /{" "}
                  {l.capacity || "—"}
                </p>
                <small>
                  {uiText("Last Updated:")} {date(l.last_updated)}
                </small>
                {can("inventory.move", l.source_type) && (
                  <button
                    className="secondary"
                    onClick={() => {
                      setAdjust({
                        ...l,
                        reviewed_at: new Date().toISOString(),
                      });
                      setQuantity(String(l.quantity));
                      setReason("");
                      setSaveError("");
                      requestKey.current = crypto.randomUUID();
                    }}
                  >
                    {" "}
                    {uiText("Inventory Adjustment")}{" "}
                  </button>
                )}
              </article>
            ))
          ) : (
            <>
              <p className="muted">
                {" "}
                {uiText(
                  "Sync Status phản ánh xác nhận dataset hiện tại của IPC; Failed là giao dịch mất kết nối cần đối soát.",
                )}{" "}
              </p>
              {historyBusy && (
                <p role="status">{uiText("Đang tải giao dịch…")}</p>
              )}
              {historyError && (
                <p role="alert" className="error">
                  {errorText(historyError)}
                </p>
              )}
              <History rows={historyRows} />
              {historyMore && (
                <button
                  disabled={historyBusy}
                  onClick={() => setHistoryOffset((v) => v + 100)}
                >
                  {" "}
                  {uiText("Tải thêm giao dịch")}{" "}
                </button>
              )}
            </>
          )}
          {tab === "Locations" && !product.locations.length && (
            <p className="empty">
              {uiText("Sản phẩm chưa có vị trí trong nguồn này.")}
            </p>
          )}
          {adjust && (
            <form
              className="inv-adjust"
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  !window.confirm(
                    `${uiText("Inventory Adjustment")}: ${product.name} · ${adjust.path} · ${adjust.quantity} → ${quantity}\n${reason}`,
                  )
                )
                  return;
                setSaving(true);
                setSaveError("");
                try {
                  await api("inventory-transactions", "POST", {
                    kind: "ADJUST",
                    item_id: product.id,
                    to_location_id: adjust.id,
                    quantity: Number(quantity),
                    expected_quantity: adjust.quantity,
                    note: reason.trim(),
                    source_type: product.source_type,
                    request_key: requestKey.current,
                  });
                  setData(
                    await api("inventory-overview?source_type=" + source),
                  );
                  setAdjust(null);
                } catch (e) {
                  setSaveError(e);
                } finally {
                  setSaving(false);
                }
              }}
            >
              <h3>{uiText("Inventory Adjustment")}</h3>
              <p>{adjust.path}</p>
              <p>
                {" "}
                {uiText("Current Quantity:")}{" "}
                <b>{displayNumber(adjust.quantity)}</b>{" "}
                {uiText("· Difference:")}{" "}
                <b>{Number(quantity) - adjust.quantity}</b>
              </p>
              <p>
                {" "}
                {uiText("User:")} {session.username} {uiText("· Timestamp:")}{" "}
                {date(adjust.reviewed_at)}{" "}
                {uiText(
                  "(thời điểm kiểm đếm; máy chủ lưu thời điểm xác nhận trong lịch sử)",
                )}{" "}
              </p>
              <label>
                {" "}
                {uiText("New Quantity")}{" "}
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={quantity}
                  onChange={(e) => {
                    setQuantity(e.target.value);
                    requestKey.current = crypto.randomUUID();
                  }}
                />
              </label>
              <label>
                {" "}
                {uiText("Reason")}{" "}
                <textarea
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              {saveError && (
                <p role="alert" className="error">
                  {errorText(saveError)}
                </p>
              )}
              <button
                className="success-action"
                disabled={
                  saving ||
                  !reason.trim() ||
                  quantity === "" ||
                  Number(quantity) === adjust.quantity
                }
              >
                {saving ? uiText("Đang lưu…") : uiText("Xác nhận adjustment")}
              </button>{" "}
              <button
                type="button"
                className="secondary"
                disabled={saving}
                onClick={() => setAdjust(null)}
              >
                {" "}
                {uiText("Hủy")}{" "}
              </button>
            </form>
          )}
        </dialog>
      )}
    </div>
  );
}
function Select({ label, value, onChange, options, translateOptions = false }) {
  useLanguage();
  return (
    <label>
      {uiText(label)}
      <select
        aria-label={uiText(label)}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{uiText("Tất cả")}</option>
        {options.map((o) => (
          <option
            key={Array.isArray(o) ? o[0] : o}
            value={Array.isArray(o) ? o[0] : o}
          >
            {translateOptions
              ? uiText(Array.isArray(o) ? o[1] : o)
              : Array.isArray(o)
                ? o[1]
                : o}
          </option>
        ))}
      </select>
    </label>
  );
}
function History({ rows, compact = false }) {
  useLanguage();
  return rows.length ? (
    <div className={"inv-history" + (compact ? " compact" : "")}>
      {rows.map((t) => (
        <article key={t.id}>
          <div>
            <strong>
              {uiText(t.kind)} · {t.product} × {displayNumber(t.quantity)}
            </strong>
            {!compact && <small>{t.id}</small>}
          </div>
          <div>
            <Chip value={t.source_type} /> <Chip value={t.operation_status} />{" "}
            <Chip value={t.sync_status} />
          </div>
          <p>
            {t.ipc_id} / {t.cabinet} / {t.rack}
          </p>
          {!compact && (
            <small>
              {" "}
              {uiText("User:")} {t.user} {uiText("· Created:")}{" "}
              {date(t.created_at)} {uiText("· Completed:")}{" "}
              {date(t.completed_at)}
            </small>
          )}
          {compact && <small>{date(t.created_at)}</small>}
          {!compact && t.reason && <small>{t.reason}</small>}
        </article>
      ))}
    </div>
  ) : (
    <p className="empty">{uiText("Chưa có giao dịch trong nguồn đã chọn.")}</p>
  );
}
function CatalogForm({ api, source, product, session, onSave }) {
  return (
    <ProductEditor
      api={api}
      source={source}
      product={product}
      session={session}
      onSave={onSave}
    />
  );
}
