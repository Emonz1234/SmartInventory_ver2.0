import React from "react";
import { t, fieldText, formatNumber, useLanguage } from "./i18n";
import { stockedLocations } from "./Inventory.jsx";
import { Modal, StatusBadge, TableDateTime, TechnicalDetails } from "./ui.jsx";

const present = (value) =>
  value == null || value === ""
    ? "—"
    : typeof value === "number"
      ? formatNumber(value)
      : String(value);
const amount = (value, unit) =>
  `${present(value)}${value != null && value !== "" && unit ? ` ${unit}` : ""}`;
function Field({ label, children }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export default function InventoryProductDetails({ product, onClose }) {
  useLanguage();
  const places = product ? stockedLocations(product) : [];
  const timeFields = product
    ? [
        ...new Set([
          "last_updated",
          ...Object.keys(product).filter((key) => /_at$|^last_/.test(key)),
        ]),
      ]
    : [];
  return (
    <Modal
      title={product?.name || t("inventoryDetails.unavailable")}
      onClose={onClose}
      className="inventory-product-modal"
    >
      <div className="product-modal-body">
        {!product ? (
          <p className="empty" role="status">
            {t("inventoryDetails.unavailable")}
          </p>
        ) : (
          <>
            <div className="product-modal-grid">
              <section aria-label={t("inventoryDetails.information")}>
                <h3>{t("inventoryDetails.information")}</h3>
                <dl>
                  {[
                    ["Item Name", product.name],
                    ["SKU", product.sku],
                    ["Barcode", product.barcode],
                    ["Category", product.category],
                    ["Unit", product.unit],
                    ["Description", product.description],
                  ].map(([label, value]) => (
                    <Field key={label} label={t(label)}>
                      {present(value)}
                    </Field>
                  ))}
                  {product.is_active != null && (
                    <Field label={t("Status")}>
                      <StatusBadge
                        className="account-status"
                        value={product.is_active ? "Active" : "Inactive"}
                      />
                    </Field>
                  )}
                </dl>
              </section>
              <section aria-label={t("inventoryDetails.quantities")}>
                <h3>{t("inventoryDetails.quantities")}</h3>
                <dl>
                  <Field label={t("Total Quantity")}>
                    {amount(product.quantity, product.unit)}
                  </Field>
                  <Field label={t("Available Quantity")}>
                    {amount(product.available_quantity, product.unit)}
                  </Field>
                  <Field label={t("Stock Status")}>
                    <StatusBadge
                      value={
                        product.is_active === false
                          ? "Inactive"
                          : product.stock_status
                      }
                    />
                  </Field>
                  <Field label={t("Min Stock")}>
                    {amount(product.min_stock, product.unit)}
                  </Field>
                  <Field label={t("Max Stock")}>
                    {amount(product.max_stock, product.unit)}
                  </Field>
                </dl>
              </section>
              <section aria-label={t("inventoryDetails.sourceSync")}>
                <h3>{t("inventoryDetails.sourceSync")}</h3>
                <dl>
                  <Field label={t("inventoryTable.source")}>
                    <StatusBadge value={product.source_type} />
                  </Field>
                  <Field label={t("Sync Status")}>
                    <StatusBadge value={product.sync_status} />
                  </Field>
                </dl>
              </section>
              <section aria-label={t("inventoryDetails.times")}>
                <h3>{t("inventoryDetails.times")}</h3>
                <dl>
                  {timeFields.map((key) => (
                    <Field
                      key={key}
                      label={
                        key === "last_updated"
                          ? t("Last Updated")
                          : fieldText(key)
                      }
                    >
                      <TableDateTime value={product[key]} />
                    </Field>
                  ))}
                </dl>
              </section>
            </div>
            <section
              className="product-modal-locations"
              aria-label={t("inventoryDetails.locations")}
            >
              <h3>{t("inventoryDetails.locations")}</h3>
              {places.length ? (
                <div className="product-modal-location-grid">
                  {places.map((location, index) => (
                    <article
                      key={`${location.id ?? index}:${location.source_type}`}
                    >
                      <h4>
                        {location.cabinet || "—"}
                        {location.rack ? ` / ${location.rack}` : ""}
                      </h4>
                      {location.path && (
                        <p className="muted">{location.path}</p>
                      )}
                      <dl>
                        <Field label={t("Shelf")}>
                          {present(location.shelf)}
                        </Field>
                        <Field label={t("Location")}>
                          {present(location.location_code)}
                        </Field>
                        {[
                          "quantity",
                          "available_quantity",
                          "occupied_quantity",
                          "capacity",
                        ]
                          .filter((key) => Object.hasOwn(location, key))
                          .map((key) => (
                            <Field key={key} label={fieldText(key)}>
                              {amount(
                                location[key],
                                ["quantity", "available_quantity"].includes(key)
                                  ? product.unit
                                  : null,
                              )}
                            </Field>
                          ))}
                        {Object.hasOwn(location, "status") && (
                          <Field label={t("Status")}>
                            <StatusBadge value={location.status} />
                          </Field>
                        )}
                        {Object.hasOwn(location, "sync_status") && (
                          <Field label={t("Sync Status")}>
                            <StatusBadge value={location.sync_status} />
                          </Field>
                        )}
                        {Object.hasOwn(location, "last_updated") && (
                          <Field label={t("Last Updated")}>
                            <TableDateTime value={location.last_updated} />
                          </Field>
                        )}
                      </dl>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="empty">{t("Chưa có vị trí")}</p>
              )}
            </section>
            <TechnicalDetails>
              <pre>{JSON.stringify(product, null, 2)}</pre>
            </TechnicalDetails>
          </>
        )}
      </div>
      <footer className="product-modal-footer">
        <button type="button" className="secondary" onClick={onClose}>
          {t("Close")}
        </button>
      </footer>
    </Modal>
  );
}
