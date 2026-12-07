// SERVER_INVENTORY_COLUMNS_AUDIT=1 runs this through the isolated layout harness.
module.exports = async ({ page, nav, assert, failures, writes, fs }) => {
  const out = "test-results/server-inventory-columns";
  fs.mkdirSync(out, { recursive: true });
  const location = {
    id: 1,
    ipc_id: "IPC01",
    cabinet_id: 1,
    cabinet: "Cabinet 01",
    rack_id: 1,
    rack: "Rack 01",
    source_type: "REAL",
    status: "AVAILABLE",
    path: "IPC01 / Cabinet 01 / Rack 01",
    quantity: 5,
    capacity: 100,
    goods: [],
  };
  const base = [
    {
      id: 1,
      name: "Bearing A",
      sku: "BR-01",
      quantity: 100,
      available_quantity: 5,
      stock_status: "Normal",
      sync_status: "Synced",
      locations: [location],
    },
    {
      id: 2,
      name: "Seal B",
      sku: "SL-02",
      quantity: 20,
      available_quantity: 0,
      stock_status: "Low Stock",
      sync_status: "Pending",
      locations: [
        location,
        { ...location, id: 2, rack: "Rack 02" },
        { ...location, id: 3, rack: "Rack 03" },
      ],
    },
    {
      id: 3,
      name: "Cable C",
      sku: "CB-03",
      quantity: 0,
      available_quantity: 0,
      stock_status: "Out of Stock",
      sync_status: "Failed",
      locations: [],
      last_updated: null,
    },
    {
      id: 4,
      name: "Inactive D",
      sku: "IN-04",
      quantity: 5,
      available_quantity: 5,
      stock_status: "Normal",
      sync_status: "Synced",
      locations: [],
      is_active: false,
    },
  ].map((p) => ({
    barcode: "123",
    unit: "pcs",
    category: "Parts",
    category_id: 1,
    is_active: true,
    source_type: "REAL",
    last_updated: "2026-10-23T06:00:00Z",
    min_stock: 0,
    max_stock: 0,
    description: "Product description",
    ...p,
  }));
  let products = base.map((p) => ({ ...p })),
    locations = [location],
    moveAllowed = true;
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        username: "Table reviewer",
        role: "Admin",
        grants: Object.fromEntries(
          ["inventory.view", ...(moveAllowed ? ["inventory.move"] : [])].map(
            (p) => [p, ["ALL"]],
          ),
        ),
      },
    }),
  );
  await page.route("**/api/inventory-overview**", (route) =>
    route.fulfill({
      json: {
        products,
        locations,
        devices: [{ id: "IPC01", name: "IPC01", source_type: "REAL" }],
        transactions: [],
      },
    }),
  );
  const load = async () => {
    await page.evaluate(() =>
      sessionStorage.setItem(
        "server.navigation",
        JSON.stringify({ page: "Inventory", filters: {} }),
      ),
    );
    await page.reload();
    await page.locator(".inventory-product-table tbody tr").first().waitFor();
  };
  const table = page.locator(".inventory-product-table"),
    rows = table.locator("tbody tr");
  const modal = page.locator(".inventory-product-modal");
  const details = (index = 0) =>
    rows.nth(index).getByRole("button", { name: "Details", exact: true });
  const stt = () => rows.locator("td:first-child").allTextContents();
  const inspect = async (name, withModal = false) => {
    for (const width of [1440, 1280, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.equal(await table.locator("th").count(), 8);
      assert(await page.locator(".inventory-table-scroll").evaluate(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ), `Inventory must fit without horizontal scrolling at ${width}px`);
      assert(
        await rows.evaluateAll((rs) =>
          rs.every((row) => row.cells.length === 8),
        ),
      );
      assert(
        await table.evaluate((t) =>
          [...t.tBodies[0].rows].every((row) =>
            [...row.cells].every((cell, i) => {
              const a = cell.getBoundingClientRect(),
                b = t.tHead.rows[0].cells[i].getBoundingClientRect();
              if (getComputedStyle(row).display !== "table-row") {
                return !!cell.dataset.label && a.width <= t.clientWidth + 1;
              }
              return (
                Math.abs(a.left - b.left) < 1 && Math.abs(a.right - b.right) < 1
              );
            }),
          ),
        ),
      );
      if (withModal) {
        const b = await modal.boundingBox();
        assert(
          b.x >= 0 &&
            b.y >= 0 &&
            b.x + b.width <= width + 1 &&
            b.y + b.height <= 900,
        );
        assert(await modal.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
        const columns = await modal
          .locator(".product-modal-grid")
          .evaluate(
            (n) => getComputedStyle(n).gridTemplateColumns.split(" ").length,
          );
        assert.equal(columns, width <= 640 ? 1 : 2);
        const body = modal.locator(".product-modal-body");
        await body.evaluate((n) => (n.scrollTop = n.scrollHeight));
        const header = await modal.locator(".role-modal-heading").boundingBox(),
          footer = await modal.locator(".product-modal-footer").boundingBox();
        assert(header.y >= 0 && footer.y + footer.height <= 900);
        await body.evaluate((n) => (n.scrollTop = 0));
      }
      await page.screenshot({
        path: `${out}/${name}-${width}.png`,
        fullPage: true,
      });
      if (!withModal) {
        await page
          .locator(".inventory-table-scroll")
          .evaluate((n) => (n.scrollLeft = n.scrollWidth));
        await page.screenshot({
          path: `${out}/${name}-${width}-actions.png`,
          fullPage: true,
        });
        await page
          .locator(".inventory-table-scroll")
          .evaluate((n) => (n.scrollLeft = 0));
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  await load();
  const headerTexts = await table.locator("th").allTextContents();
  assert.deepEqual(
    headerTexts.map((t) => t.replace(/[\u2195\u2191\u2193]/g, "").trim()),
    [
      "No.",
      "Product name",
      "Category",
      "Total quantity",
      "Available quantity",
      "Stock",
      "Location",
      "Actions",
    ],
  );
  assert.equal(await table.locator("th button").count(), 3);
  assert.deepEqual(await stt(), ["1", "2", "3"]);
  assert(!(await rows.first().innerText()).includes("BR-01"));
  assert.equal(await rows.first().locator("td").nth(3).innerText(), "100 pcs");
  assert.equal(await rows.first().locator("td").nth(4).innerText(), "5 pcs");
  assert.equal(
    await table.locator(".product-source,.inventory-sync-status,time").count(),
    0,
  );
  assert.equal(
    await rows
      .nth(1)
      .locator(".product-location")
      .innerText()
      .then((s) => s.includes("+2 locations")),
    true,
  );
  await inspect("eight-columns");
  for (const close of ["x", "button", "escape", "outside"]) {
    await page
      .locator(".inventory-table-scroll")
      .evaluate((n) => (n.scrollLeft = n.scrollWidth));
    const before = await page.evaluate(() => ({
      page: scrollY,
      table: document.querySelector(".inventory-table-scroll").scrollLeft,
    }));
    await details().click();
    await modal.waitFor();
    assert(await modal.evaluate((n) => n.matches(":modal")));
    if (close === "x") {
      await page.keyboard.press("Tab");
      assert(await modal.evaluate((n) => n.contains(document.activeElement)));
    }
    assert((await modal.innerText()).includes("BR-01"));
    assert((await modal.locator("dd").allTextContents()).includes("0 pcs"));
    if (close === "x")
      await modal
        .getByRole("button", { name: "Close dialog", exact: true })
        .click();
    if (close === "button")
      await modal.getByRole("button", { name: "Close", exact: true }).click();
    if (close === "escape") await page.keyboard.press("Escape");
    if (close === "outside") await page.mouse.click(2, 2);
    await modal.waitFor({ state: "detached" });
    assert(await details().evaluate((n) => n === document.activeElement));
    assert.deepEqual(
      await page.evaluate(() => ({
        page: scrollY,
        table: document.querySelector(".inventory-table-scroll").scrollLeft,
      })),
      before,
    );
  }
  await details(1).click();
  assert.equal(
    await modal.locator(".product-modal-location-grid article").count(),
    3,
  );
  assert((await modal.innerText()).includes("SL-02"));
  assert(!(await modal.innerText()).includes("BR-01"));
  await inspect("product-details", true);
  products[1] = {
    ...products[1],
    quantity: 333,
    available_quantity: 222,
    sync_status: "Failed",
  };
  await page.waitForTimeout(10500);
  assert((await modal.innerText()).includes("333 pcs"));
  assert.equal(await rows.nth(1).locator("td").nth(3).innerText(), "333 pcs");
  products = products.filter((p) => p.id !== 2);
  await page.waitForTimeout(10500);
  assert(
    (await modal.innerText()).includes("no longer in the current dataset"),
  );
  assert(!(await modal.innerText()).includes("SL-02"));
  await page.keyboard.press("Escape");
  products = base.map((p) => ({ ...p }));
  await load();
  await details(2).click();

  assert.equal(
    await modal.locator(".product-modal-location-grid article").count(),
    0,
  );
  assert((await modal.innerText()).includes("0 pcs"));
  assert((await modal.innerText()).includes("\u2014"));
  await inspect("missing-details", true);
  await page.keyboard.press("Escape");
  for (const i of [1, 3, 5]) {
    const h = table.locator("th").nth(i);
    await h.locator("button").click();
    assert.equal(await h.getAttribute("aria-sort"), "ascending");
    assert.deepEqual(await stt(), ["1", "2", "3"]);
    await h.locator("button").click();
    assert.equal(await h.getAttribute("aria-sort"), "descending");
  }
  await load();
  await page.getByLabel("Search", { exact: true }).fill("Cable");
  assert.deepEqual(await stt(), ["1"]);
  await details().click();
  await page.keyboard.press("Escape");
  assert.equal(
    await page.getByLabel("Search", { exact: true }).inputValue(),
    "Cable",
  );
  await details().click();
  assert.equal(
    await modal.locator(".product-modal-location-grid article").count(),
    0,
  );
  await page.keyboard.press("Escape");
  await rows
    .first()
    .getByRole("button", { name: "Actions", exact: true })
    .click();
  let actionModal = page.locator(".inventory-actions-modal");
  await actionModal
    .getByRole("button", { name: "Receive stock", exact: true })
    .click();
  await actionModal.locator(".stock-wizard").waitFor();
  await actionModal
    .locator(".product-modal-footer")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await load();
  await rows
    .first()
    .getByRole("button", { name: "Actions", exact: true })
    .click();
  await actionModal
    .getByRole("button", { name: "Issue stock", exact: true })
    .click();
  await actionModal.locator(".stock-wizard").waitFor();
  await actionModal
    .locator(".product-modal-footer")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  products = base.map((p) => ({ ...p }));
  locations = [];
  await load();
  await rows
    .nth(2)
    .getByRole("button", { name: "Actions", exact: true })
    .click();
  assert(
    await actionModal
      .getByRole("button", { name: "Receive stock", exact: true })
      .isDisabled(),
  );
  await actionModal
    .locator(".product-modal-footer")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.getByLabel("Product status", { exact: true }).selectOption("all");
  assert.equal(await rows.nth(3).locator(".table-actions button").count(), 1);
  moveAllowed = false;
  await load();
  assert.equal(
    await table
      .getByRole("button", { name: /Receive stock|Issue stock/ })
      .count(),
    0,
  );
  await details().click();
  await page.keyboard.press("Escape");
  products = Array.from({ length: 26 }, (_, i) => ({
    ...base[0],
    id: 100 + i * 3,
    name: `Part ${i + 1}`,
    sku: `P-${i + 1}`,
  }));
  await load();
  assert.equal(await rows.count(), 20);
  assert.equal((await stt())[0], "1");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  assert.deepEqual(await stt(), ["21", "22", "23", "24", "25", "26"]);
  await details(2).click();
  await page.keyboard.press("Escape");
  assert.deepEqual(await stt(), ["21", "22", "23", "24", "25", "26"]);
  await page.getByLabel("Search", { exact: true }).fill("Part 26");
  assert.deepEqual(await stt(), ["1"]);
  await page.getByLabel("Search", { exact: true }).fill("");
  await table.locator("th").nth(1).locator("button").click();
  assert.equal((await stt())[0], "1");
  products[0] = {
    ...products[0],
    name: "Long product name ".repeat(12),
    description: "Long product description ".repeat(40),
    locations: base[1].locations,
  };
  await load();
  await details().click();
  await inspect("long-details", true);
  await page.keyboard.press("Escape");
  await page.locator(".language-trigger").click();
  await page
    .getByRole("menuitemradio", { name: "Ti\u1ebfng Vi\u1ec7t", exact: true })
    .click();
  await inspect("vietnamese");
  assert.deepEqual(failures, []);
  assert.deepEqual(writes, []);
  console.log(
    "PASS: eight columns, continuous STT, three retained sort fields, no secondary table data, product modal identity/live update/zero/missing/locations, X/footer/Escape/outside and focus/scroll restoration; search, paging and operation permissions. Five widths; isolated API.",
  );
};
