// Run through server_layout_browser with SERVER_INVENTORY_ACTIONS_AUDIT=1.
// Every API is intercepted; this never sends device commands to the live Server.
module.exports = async ({ page, assert, fs, failures }) => {
  const out = "test-results/server-inventory-actions";
  fs.mkdirSync(out, { recursive: true });
  const grants = [
    "inventory.view",
    "inventory.move",
    "cabinet.view",
    "ipc.view",
  ];
  let moveAllowed = true,
    operations = [],
    sent = [],
    confirmed = [],
    failConfirm = false,
    nextId = 1;
  const location = {
    id: 1,
    ipc_id: "IPC01",
    rack_id: 1,
    cabinet_id: 1,
    cabinet: "Cabinet 01",
    rack: "Rack 01",
    source_type: "REAL",
    path: "IPC01 / Cabinet 01 / Rack 01",
    location_code: "A01",
    shelf: "S1",
    status: "AVAILABLE",
    sync_status: "Synced",
    quantity: 5,
    capacity: 1000,
    goods: [
      { item_id: 1, name: "Bearing A", quantity: 5, available_quantity: 5 },
    ],
  };
  const base = {
    id: 1,
    name: "Bearing A",
    sku: "BR-01",
    barcode: "123",
    unit: "pcs",
    category: "Parts",
    category_id: 1,
    is_active: true,
    source_type: "REAL",
    quantity: 5,
    available_quantity: 5,
    min_stock: 0,
    max_stock: 100,
    stock_status: "Normal",
    sync_status: "Synced",
    last_updated: "2026-10-26T06:00:00Z",
    locations: [
      location,
      { ...location, id: 2, rack: "Rack 02", location_code: "A02" },
    ],
  };
  let products = [
      { ...base },
      {
        ...base,
        id: 2,
        name: "Cable B",
        sku: "CB-02",
        quantity: 0,
        available_quantity: 0,
        locations: [],
        stock_status: "Out of Stock",
      },
    ],
    locations = [location];
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      name = url.pathname.slice(5);
    let json = [];
    if (name === "session")
      json = {
        authenticated: true,
        username: "Action reviewer",
        role: "Admin",
        grants: Object.fromEntries(
          grants
            .filter((p) => moveAllowed || p !== "inventory.move")
            .map((p) => [p, ["ALL"]]),
        ),
      };
    else if (name === "inventory-overview")
      json = {
        products,
        locations,
        devices: [{ id: "IPC01", name: "IPC01", source_type: "REAL" }],
        transactions: [],
      };
    else if (name === "ipcs")
      json = [
        {
          id: "IPC01",
          online: true,
          synchronized: true,
          serial_connected: true,
          source_type: "REAL",
        },
      ];
    else if (name === "rack-status") json = [];
    else if (name === "operations" && req.method() === "POST") {
      const body = req.postDataJSON();
      sent.push(body);
      assert(body.request_key);
      assert.equal(body.device_id, "IPC01");
      assert.equal(body.rack_id, 1);
      assert.equal(body.bin_id, 1);
      const op = {
        id: `op-${nextId++}`,
        device_id: "IPC01",
        rack_id: 1,
        source_type: "REAL",
        kind: body.kind,
        quantity: body.quantity,
        item_id: body.item_id,
        state: "sent",
        execution_state: "moving",
        created_at: new Date().toISOString(),
      };
      operations = [op];
      await new Promise((resolve) => setTimeout(resolve, 450));
      json = { id: op.id, state: "queued" };
    } else if (/^operations\/op-\d+\/confirm$/.test(name)) {
      const body = req.postDataJSON();
      assert.equal(body.success, true);
      assert(body.note);
      confirmed.push(body);
      if (failConfirm)
        return route.fulfill({
          status: 400,
          json: { error: "Outcome has not been confirmed." },
        });
      const op = operations[0],
        p = products.find((p) => p.id === op.item_id);
      p.quantity += op.kind === "PUT" ? op.quantity : -op.quantity;
      p.available_quantity = p.quantity;
      p.last_updated = new Date().toISOString();
      location.quantity = p.quantity;
      location.goods = [
        {
          item_id: p.id,
          name: p.name,
          quantity: p.quantity,
          available_quantity: p.quantity,
        },
      ];
      op.state = "confirmed";
      json = { id: op.id, state: "confirmed" };
    } else if (name === "operations") json = operations;
    await route.fulfill({ json });
  });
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
    rows = table.locator("tbody tr"),
    modal = page.locator(".inventory-actions-modal"),
    wizard = modal.locator(".stock-wizard");
  const close = () =>
    modal
      .locator(".product-modal-footer")
      .getByRole("button", { name: "Close", exact: true })
      .click();
  const open = async (i) => {
    await rows
      .nth(i)
      .getByRole("button", { name: "Actions", exact: true })
      .click();
    await modal.waitFor();
  };
  const inspect = async (name) => {
    for (const width of [1440, 1280, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      const b = await modal.boundingBox();
      assert(
        b.x >= 0 &&
          b.y >= 0 &&
          b.x + b.width <= width + 1 &&
          b.y + b.height <= 900,
      );
      assert.equal(await page.locator("dialog[open]").count(), 1);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({
        path: `${out}/${name}-${width}.png`,
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const prepare = async (kind, quantity) => {
    const before = sent.length;
    await modal
      .getByRole("button", {
        name: kind === "PUT" ? "Receive stock" : "Issue stock",
        exact: true,
      })
      .click();
    assert.equal(sent.length, before);
    await wizard.getByRole("button", { name: "Continue", exact: true }).click();
    await wizard.getByLabel("Quantity", { exact: true }).fill(String(quantity));
    await wizard.getByRole("button", { name: "Continue", exact: true }).click();
    await wizard
      .getByLabel("Transaction location", { exact: true })
      .selectOption("1");
    await wizard.getByRole("button", { name: "Continue", exact: true }).click();
    await wizard
      .getByRole("heading", { name: "Review before sending", exact: true })
      .waitFor();
  };
  const complete = async (expected) => {
    operations[0].execution_state = "completed";
    await wizard
      .getByLabel("I counted the goods and completed the physical operation")
      .check();
    await wizard
      .getByLabel("Record the actual outcome")
      .fill("Counted and checked the physical goods");
    await wizard
      .getByRole("button", {
        name: "Confirm completed transaction",
        exact: true,
      })
      .evaluate((n) => {
        n.click();
        n.click();
      });
    await wizard
      .getByRole("heading", {
        name: operations[0].kind === "PUT" ? "Stock received" : "Stock issued",
        exact: true,
      })
      .waitFor();
    await page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll(".inv-product-row td:nth-child(4)")].some(
          (n) => n.textContent.trim() === `${expected} pcs`,
        ),
      expected,
    );
    assert.equal(await page.locator("dialog[open]").count(), 1);
    await wizard.getByRole("button", { name: "Done", exact: true }).click();
    await modal.waitFor({ state: "detached" });
  };
  await load();
  assert.equal(await table.locator("th").count(), 8);
  assert(
    await rows.evaluateAll((rs) =>
      rs.every((r) => r.querySelectorAll("button").length === 2),
    ),
  );
  assert.equal(
    await table
      .getByRole("button", { name: /View locations|Receive stock|Issue stock/ })
      .count(),
    0,
  );
  await rows
    .first()
    .getByRole("button", { name: "Details", exact: true })
    .click();
  const detail = page.locator(
    ".inventory-product-modal:not(.inventory-actions-modal)",
  );
  assert.equal(
    await detail.locator(".product-modal-location-grid article").count(),
    2,
  );
  assert((await detail.innerText()).includes("A01"));
  assert.equal(
    await detail.getByRole("button", { name: /View locations/ }).count(),
    0,
  );
  await page.keyboard.press("Escape");
  await open(1);
  assert(
    await modal
      .getByRole("button", { name: "Issue stock", exact: true })
      .isDisabled(),
  );
  assert(
    (await modal.innerText()).includes("No stock at an available location"),
  );
  assert.equal(sent.length, 0);
  await close();
  await open(0);
  await inspect("choices");
  await modal
    .getByRole("button", { name: "Receive stock", exact: true })
    .click();
  assert.equal(sent.length, 0);
  await wizard.getByRole("button", { name: "Continue", exact: true }).click();
  await wizard.getByLabel("Quantity", { exact: true }).fill("7");
  await close();
  await modal
    .getByRole("button", { name: "Continue editing / monitoring", exact: true })
    .click();
  assert.equal(
    await wizard.getByLabel("Quantity", { exact: true }).inputValue(),
    "7",
  );
  await modal.locator(".inventory-action-back button").click();
  await modal
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  assert.equal(await wizard.count(), 0);
  assert.equal(sent.length, 0);
  await prepare("PUT", 2);
  await inspect("review");
  await wizard
    .getByRole("button", { name: "Send to IPC", exact: true })
    .evaluate((n) => {
      n.click();
      n.click();
    });
  await wizard.locator(".ui-status.moving").waitFor();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "PUT");
  await close();
  await modal
    .getByRole("button", { name: "Close and keep transaction", exact: true })
    .click();
  const saved = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("server-stock-workflow:Action reviewer")),
  );
  assert.equal(saved.commandId, "op-1");
  await open(1);
  assert((await modal.innerText()).includes("another product"));
  assert.equal(await wizard.count(), 0);
  await close();
  await open(0);
  await wizard.locator(".ui-status.moving").waitFor();
  assert.equal(sent.length, 1);
  await inspect("pending");
  await complete(7);
  assert.equal(confirmed.length, 1);
  assert(
    (await page.locator(".page-header h1").innerText()).includes("Products"),
  );
  await rows
    .first()
    .getByRole("button", { name: "Details", exact: true })
    .click();
  assert((await detail.innerText()).includes("7 pcs"));
  await page.keyboard.press("Escape");
  await open(0);
  await prepare("PICK", 3);
  assert.equal(sent.length, 1);
  await wizard
    .getByRole("button", { name: "Send to IPC", exact: true })
    .click();
  await wizard.locator(".ui-status.moving").waitFor();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].kind, "PICK");
  operations[0].execution_state = "completed";
  failConfirm = true;
  await wizard
    .getByLabel("I counted the goods and completed the physical operation")
    .check();
  await wizard.getByLabel("Record the actual outcome").fill("Counted issue");
  await wizard
    .getByRole("button", { name: "Confirm completed transaction", exact: true })
    .click();
  await wizard.getByRole("alert").waitFor();
  assert.equal(await wizard.locator(".embedded-success").count(), 0);
  assert.equal(products[0].quantity, 7);
  failConfirm = false;
  await complete(4);
  assert.equal(confirmed.length, 3);
  locations = [];
  await load();
  await open(1);
  assert(
    await modal
      .getByRole("button", { name: "Receive stock", exact: true })
      .isDisabled(),
  );
  assert(
    await modal
      .getByRole("button", { name: "Issue stock", exact: true })
      .isDisabled(),
  );
  await close();
  moveAllowed = false;
  await load();
  assert.equal(
    await table.getByRole("button", { name: "Actions", exact: true }).count(),
    0,
  );
  assert.equal(
    await table.getByRole("button", { name: "Details", exact: true }).count(),
    2,
  );
  moveAllowed = true;
  locations = [location];
  products = Array.from({ length: 26 }, (_, i) => ({
    ...base,
    id: i + 1,
    name: `Bearing ${i + 1}`,
    sku: `P-${i + 1}`,
    quantity: 5,
    available_quantity: 5,
  }));
  await load();
  await page.getByLabel("Search", { exact: true }).fill("Bearing");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  const ids = await rows.locator("td:first-child").allTextContents();
  await open(2);
  await prepare("PUT", 2);
  await wizard
    .getByRole("button", { name: "Send to IPC", exact: true })
    .click();
  await wizard.locator(".ui-status.moving").waitFor();
  assert.equal(sent[2].item_id, 23);
  await complete(7);
  assert.equal(
    await page.getByLabel("Search", { exact: true }).inputValue(),
    "Bearing",
  );
  assert.deepEqual(await rows.locator("td:first-child").allTextContents(), ids);
  assert.equal(await rows.count(), 6);
  assert.deepEqual(failures, []);
  console.log(
    "PASS: two row buttons; integrated detail locations; inline PUT/PICK with unchanged payloads, no early or duplicate sends, failure handling, dirty draft guards, pending resume/product isolation, permission/disabled reasons, table/details refresh preserving query/page; one modal at five widths. Mock APIs only.",
  );
};
