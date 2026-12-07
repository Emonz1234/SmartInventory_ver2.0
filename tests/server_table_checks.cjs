// Run: $env:SERVER_TABLE_AUDIT='1'; node tests/server_layout_browser.cjs
// The harness serves dist and intercepts ALL APIs. No live data writes.
module.exports = async ({
  page,
  nav,
  assert,
  failures,
  writes,
  fs,
  fixture,
}) => {
  const out = "test-results/server-tables";
  fs.mkdirSync(out, { recursive: true });
  const widths = [1440, 1280, 1024, 768, 375],
    issues = [];
  await page.route("**/api/categories**", (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          code: "ACC",
          name: "Accessory",
          description: "Demo category: Accessory.",
          is_active: true,
        },
        {
          id: 2,
          code: "LONG",
          name: "Long category name ".repeat(10),
          description:
            "A long description with enough detail to wrap across several lines. ".repeat(
              5,
            ),
          is_active: false,
        },
      ],
    }),
  );
  const transactions = Array.from({ length: 27 }, (_, i) => ({
    id: i + 1,
    kind: "INBOUND",
    product: i ? "Product " + i : "Product name ".repeat(10),
    quantity: i === 0 ? 0 : 123456789 + i,
    location: i
      ? "IPC01 / Cabinet 01 / Rack 01"
      : "IPC-IDENTIFIER-1234567890 / CABINET-IDENTIFIER-1234567890 / RACK-01",
    source_type: "REAL",
    actor: "Operator",
    result: "Recorded",
    created_at: new Date(1792713600000 - i * 60000).toISOString(),
  }));
  await page.route("**/api/inventory-transactions**", (route) =>
    route.fulfill({ json: transactions }),
  );
  const inspect = async (name) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      const found = await page.evaluate(() => {
        const errors = [];
        if (document.documentElement.scrollWidth > innerWidth)
          errors.push("document horizontal overflow");
        for (const table of document.querySelectorAll("table")) {
          if (!table.getBoundingClientRect().width) continue;
          const heads = [...(table.tHead?.rows[0]?.cells || [])];
          for (const row of table.tBodies[0]?.rows || []) {
            if (row.cells.length !== heads.length)
              errors.push("header/body column count mismatch");
            [...row.cells].forEach((cell, index) => {
              // Inventory deliberately becomes labelled records in narrow containers.
              if (table.matches('.inventory-product-table') && getComputedStyle(row).display !== 'table-row') {
                if (!cell.dataset.label) errors.push('missing responsive field label');
                return;
              }
              const a = cell.getBoundingClientRect(),
                b = heads[index]?.getBoundingClientRect();
              if (
                b &&
                (Math.abs(a.left - b.left) > 1 ||
                  Math.abs(a.right - b.right) > 1)
              )
                errors.push("header/body alignment");
              if (getComputedStyle(cell).display !== "table-cell")
                errors.push("non-native cell display");
            });
          }
          for (const badge of table.querySelectorAll(".compact-status")) {
            if (getComputedStyle(badge).whiteSpace !== "nowrap")
              errors.push("short badge wraps");
          }
          for (const button of table.querySelectorAll(".sort-button")) {
            const label = button.querySelector(".sort-label"),
              arrow = button.querySelector("[aria-hidden]");
            if (
              label &&
              arrow &&
              label.getBoundingClientRect().right >
                arrow.getBoundingClientRect().left + 1
            )
              errors.push("sort label/arrow overlap");
          }
          for (const group of table.querySelectorAll(
            ".table-actions, .account-actions",
          )) {
            const buttons = [...group.querySelectorAll("button")];
            buttons.forEach((button, i) =>
              buttons.slice(i + 1).forEach((other) => {
                const a = button.getBoundingClientRect(),
                  b = other.getBoundingClientRect();
                if (
                  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
                  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
                )
                  errors.push("overlapping actions");
              }),
            );
          }
        }
        return errors;
      });
      issues.push(...found.map((e) => `${name}/${width}: ${e}`));
      await page.screenshot({
        path: `${out}/${name}-${width}.png`,
        fullPage: true,
      });
      if (width <= 768) {
        const wrapper = page
          .locator(
            ".inventory-table-scroll, .transaction-history .table-scroll, .category-manager .table-wrap",
          )
          .first();
        if (
          (await wrapper.count()) &&
          (await wrapper.evaluate((n) => n.scrollWidth > n.clientWidth))
        ) {
          await wrapper.evaluate((n) => (n.scrollLeft = n.scrollWidth));
          await page.screenshot({
            path: `${out}/${name}-${width}-actions.png`,
            fullPage: true,
          });
          await wrapper.evaluate((n) => (n.scrollLeft = 0));
        }
      }
    }
    fs.writeFileSync(`${out}/issues.json`, JSON.stringify(issues, null, 2));
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const direct = async (route, filters = {}) => {
    await page.evaluate(
      ({ route, filters }) =>
        sessionStorage.setItem(
          "server.navigation",
          JSON.stringify({ page: route, filters }),
        ),
      { route, filters },
    );
    await page.reload();
    await page.locator(".page-header h1").waitFor();
    await page.waitForTimeout(200);
  };
  await nav("Categories");
  await page.locator(".category-table").waitFor();
  const stack = page.locator(".category-table .table-cell-stack").first();
  assert(
    await stack
      .locator("strong")
      .evaluate(
        (n) =>
          n.getBoundingClientRect().bottom <=
          n.nextElementSibling.getBoundingClientRect().top,
      ),
  );
  assert(
    await page
      .locator(".category-table tbody tr")
      .first()
      .getByRole("button", { name: "Delete", exact: true })
      .isDisabled(),
  );
  await inspect("categories-en");
  await nav("Transaction history");
  await page.locator(".server-data-table").waitFor();
  await inspect("transactions-en");
  await page.locator("th.column-quantity button").click();
  assert.equal(
    await page.locator("th.column-quantity").getAttribute("aria-sort"),
    "ascending",
  );
  assert.equal(
    await page.locator("td.column-quantity").first().innerText(),
    "0",
  );
  await page.getByRole("button", { name: "Next", exact: true }).click();
  assert.equal(await page.locator("tbody tr").count(), 5);
  await page.locator(".data-table input[type=search]").fill("Product 26");
  assert.equal(await page.locator("tbody tr").count(), 1);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.locator(".detail-drawer").waitFor();
  await page
    .locator(".detail-drawer")
    .getByRole("button", { name: /^Close/ })
    .click();
  await page.locator(".data-table input[type=search]").fill("");
  await page.locator(".language-trigger").click();
  await page
    .getByRole("menuitemradio", { name: "Tiếng Việt", exact: true })
    .click();
  await inspect("transactions-vi");
  await direct("Categories");
  await inspect("categories-vi");
  await direct("Inventory");
  await inspect("products-vi");
  const productTable = page.locator(".inventory-product-table");
  await productTable.locator("th").nth(3).locator("button").click();
  await productTable.locator(".product-name-link").first().click();
  await page.locator(".inv-drawer").waitFor();
  await page.keyboard.press("Escape");
  // Return to English for route labels and existing fixture controls.
  await page.locator(".language-trigger").click();
  await page
    .getByRole("menuitemradio", { name: "English", exact: true })
    .click();
  fixture("long");
  await direct("Inventory");
  await inspect("products-long");
  for (const [route, filters] of [
    ["Transactions", {}],
    ["Audit Logs", {}],
    ["Environment", { ui_mode: "sensors" }],
    ["Sync", {}],
    ["Alarms", {}],
    ["Users", {}],
    ["Roles & Permissions", {}],
  ]) {
    await direct(route, filters);
    await inspect(route.toLowerCase().replaceAll(/[^a-z]+/g, "-"));
  }
  await direct("Environment", { ui_mode: "history" });
  await page.locator(".technical-details summary").click();
  await inspect("raw-measurements");
  await page.route("**/api/alarms**", (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          code: "MAINTENANCE_REQUIRED",
          maintenance_status: "IN_PROGRESS",
          active: true,
          location: "IPC01 / Cabinet 01 / Rack 01",
          device_id: "IPC01",
          rack_id: 1,
          source_type: "REAL",
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await direct("Alarms", { ui_mode: "maintenance" });
  await inspect("maintenance");
  await page.route("**/api/operations**", (route) =>
    route.fulfill({
      json: [
        {
          id: "operation-1",
          kind: "PUT",
          rack_id: 1,
          device_id: "IPC01",
          source_type: "REAL",
          state: "confirmed",
          execution_state: "completed",
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await direct("Stock Operations");
  await inspect("operations");
  fixture("empty");
  await direct("Inventory");
  assert.equal(await page.locator(".inv-product-row").count(), 0);
  await inspect("products-empty");
  await direct("Environment", { ui_mode: "sensors" });
  assert.equal(await page.locator("tbody tr").count(), 0);
  await inspect("sensors-empty");
  assert.deepEqual(failures, []);
  assert.deepEqual(writes, []);
  assert.deepEqual(issues, []);
  console.log(
    "PASS: Server tables, native column alignment, badges, sort arrows, actions, long/empty data, quantity sort, search, paging and links at 1440/1280/1024/768/375; English and Vietnamese. Screenshots:",
    out,
  );
};
