module.exports = async ({ page, assert, fs, failures, writes }) => {
  await page
    .getByRole("heading", { name: "Quick actions", exact: true })
    .waitFor();
  const out = "test-results/server-product-filter";
  fs.mkdirSync(out, { recursive: true });
  const locations = Array.from({ length: 26 }, (_, i) => ({
    id: i + 1,
    ipc_id: "IPC01",
    cabinet_id: 1,
    cabinet: "Cabinet 01",
    rack_id: i + 1,
    rack: "Rack " + (i + 1),
    rack_index: i + 1,
    source_type: "REAL",
    status: "AVAILABLE",
    sync_status: "Synced",
    quantity: 5,
    capacity: 100,
    goods: [
      {
        item_id: i + 1,
        name: i < 2 ? "Shared product" : "Product " + (i + 1),
        quantity: 5,
      },
    ],
  }));
  const products = locations.map((l, i) => ({
    id: i + 1,
    name: l.goods[0].name,
    sku: "SKU-" + String(i + 1).padStart(3, "0"),
    barcode: "BC" + i,
    category: i === 24 ? "Tools" : "Parts",
    unit: "pcs",
    quantity: 5,
    available_quantity: 5,
    source_type: "REAL",
    is_active: true,
    stock_status: "Normal",
    sync_status: "Synced",
    locations: [l],
  }));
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
  await page.evaluate(() =>
    sessionStorage.setItem(
      "server.navigation",
      JSON.stringify({ page: "Inventory", filters: {} }),
    ),
  );
  await page.reload();
  await page.locator(".inventory-product-table tbody tr").first().waitFor();
  const rows = page.locator(".inventory-product-table tbody tr"),
    trigger = page.locator(".product-filter-trigger"),
    panel = page.locator(".inventory-product-filter-panel");
  assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Bulk product administration',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'+ Add product',exact:true}).count(),1);
  assert.equal(await page.locator('.inventory-header-actions button').count(),1);
  const open = async () => {
    await trigger.click();
    await panel.locator("input:not([type=checkbox])").waitFor();
  };
  const apply = () =>
    panel.getByRole("button", { name: "Apply", exact: true }).click();
  const search = (text) =>
    panel.locator("input:not([type=checkbox])").fill(text);
  const all = () =>
    panel.getByRole("checkbox", { name: "Select all products", exact: true });
  assert.equal(await rows.count(), 20);
  assert.equal(
    await page.locator(".catalog-bulk").count(),
    0,
    "Old collapsible removed from main page",
  );
  await open();
  assert.equal(
    await panel.getByRole("checkbox").count(),
    27,
    "All pages available",
  );
  await all().check();
  await all().uncheck();
  assert.equal(await rows.count(), 20, "Draft does not update table");
  await panel.getByRole("checkbox", { name: /SKU-025/ }).check();
  assert(await all().evaluate((n) => n.indeterminate));
  await search("SKU-026");
  await panel.getByRole("checkbox", { name: /SKU-026/ }).check();
  await search("");
  assert(await panel.getByRole("checkbox", { name: /SKU-025/ }).isChecked());
  await apply();
  assert.equal(await rows.count(), 2);
  assert((await trigger.innerText()).includes("2 products selected"));
  await page.getByRole("button", { name: "By location", exact: true }).click();
  assert.equal(await page.locator(".inv-location").count(), 2);
  await page.getByRole("button", { name: "By product", exact: true }).click();
  assert.equal(await rows.count(), 2);
  await page.getByLabel("Category", { exact: true }).selectOption("Tools");
  assert.equal(await rows.count(), 1);
  await page.getByLabel("Category", { exact: true }).selectOption("");
  await open();
  await all().check();
  await all().uncheck();
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await rows.count(), 2);
  await open();
  await all().check();
  await all().uncheck();
  await page.keyboard.press("Escape");
  assert.equal(await rows.count(), 2);
  await open();
  assert(await panel.getByRole("checkbox", { name: /SKU-025/ }).isChecked());
  await all().check();
  await all().uncheck();
  await page.locator(".page-header h1").click();
  assert.equal(await rows.count(), 2);
  await open();
  await all().check();
  await all().uncheck();
  await apply();
  assert.equal(await rows.count(), 0);
  await page.getByText("No products selected.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "By location", exact: true }).click();
  assert.equal(await page.locator(".inv-location").count(), 0);
  await page.getByText("No products selected.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "By product", exact: true }).click();
  await open();
  await all().check();
  await apply();
  assert.equal(await rows.count(), 20);
  // Pagination reset and filtering by stable ID, not duplicated name.
  await page.locator(".pagination").getByRole("button").last().click();
  assert.equal(await rows.count(), 6);
  await open();
  await all().check();
  await all().uncheck();
  await search("Shared product");
  assert.equal(await panel.getByRole("checkbox").count(), 3);
  await panel.getByRole("checkbox", { name: /SKU-002/ }).check();
  await panel
    .getByRole("checkbox", { name: "Select all search results", exact: true })
    .check();
  await search("SKU-025");
  await panel
    .getByRole("checkbox", { name: "Select all search results", exact: true })
    .check();
  await apply();
  assert.equal(await rows.count(), 3);
  assert.equal(await rows.first().locator("td").first().innerText(), "1");
  await open();
  await search("Shared product");
  await panel
    .getByRole("checkbox", { name: "Select all search results", exact: true })
    .uncheck();
  await apply();
  assert.equal(await rows.count(), 1);
  assert((await rows.innerText()).includes("Product 25"));
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await open();
    const box = await panel.boundingBox();
    assert(
      box.x >= 0 &&
        box.x + box.width <= width &&
        box.y >= 0 &&
        box.y + box.height <= 900,
      JSON.stringify({ width, box }),
    );
    assert(await panel.evaluate((n) => n.matches(":popover-open")));
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await panel
      .locator(".product-filter-options")
      .evaluate((n) => (n.scrollTop = n.scrollHeight));
    await page.screenshot({
      path: `${out}/filter-${width}.png`,
      fullPage: true,
    });
    await page.keyboard.press("Escape");
  }
  assert.equal(writes.length, 0, "Display filter never sends a transaction");
  assert.deepEqual(failures, []);
  console.log(
    "PASS: full ID options, duplicate names/SKU, partial/all/empty, draft/apply/cancel/Escape/outside, search-scoped select all, combined filters, paging reset and both modes; four widths; zero writes. Mock APIs only.",
  );
};
