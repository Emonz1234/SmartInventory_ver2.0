// UI contract/visual tests use isolated API fixtures; no live Server writes.
const { chromium } = require("../.tools/ui/node_modules/playwright");
const assert = require("node:assert/strict"),
  http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path");
(async () => {
  const dist = path.resolve("Server/frontend/dist");
  const server = http.createServer((req, res) => {
    let file = path.resolve(
      dist,
      new URL(req.url, "http://localhost").pathname.slice(1),
    );
    if (
      !file.startsWith(dist + path.sep) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    )
      file = path.join(dist, "index.html");
    res.setHeader(
      "Content-Type",
      file.endsWith(".js")
        ? "application/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
    });
    page.setDefaultTimeout(15000);
    const failures = [],
      writes = [],
      reads = [];
    page.on("pageerror", (e) => failures.push(String(e)));
    const permissions = [
      "dashboard.view",
      "ipc.view",
      "ipc.manage",
      "cabinet.view",
      "cabinet.control",
      "inventory.view",
      "inventory.create",
      "inventory.update",
      "inventory.delete",
      "inventory.move",
      "environment.view",
      "alarm.view",
      "alarm.acknowledge",
      "audit.view",
      "user.view",
      "user.manage",
      "role.manage",
      "system.manage",
    ];
    let categories = [{ id: 1, code: "PARTS", name: "Parts", is_active: true }],
      nextProductId = 2;
    let grants = Object.fromEntries(permissions.map((p) => [p, ["ALL"]])),
      operations = [],
      apiFailure = false,
      empty = false,
      delayed = false,
      authenticated = true;
    const devices = ["REAL", "SIMULATION"].map((source_type, i) => ({
      id: i ? "IPCSIM" : "IPC01",
      name: i ? "Simulation IPC" : "Warehouse IPC",
      source_type,
      online: true,
      serial_connected: true,
      synchronized: true,
      last_seen: "2026-10-06T08:00:00Z",
      last_sync: "2026-10-06T08:00:00Z",
      cabinet_group_count: 1,
      racks: 6,
      enabled: true,
    }));
    const racks = devices.flatMap((d, index) =>
      Array.from({ length: 6 }, (_, i) => ({
        id: index * 6 + i + 1,
        cabinet_id: index + 1,
        cabinet: `Cabinet 0${index + 1}`,
        name: `Rack 0${i + 1}`,
        ipc_id: d.id,
        source_type: d.source_type,
        online: true,
        serial_connected: true,
        synchronized: true,
        state: "IDLE",
        configuration_status: "configured",
        rack_index: i + 1,
        cabinet_index: index + 1,
        last_update: "2026-10-06T08:00:00Z",
      })),
    );
    const locations = devices.map((d, index) => ({
      id: index + 1,
      ipc_id: d.id,
      cabinet_id: index + 1,
      cabinet: `Cabinet 0${index + 1}`,
      rack_id: index * 6 + 1,
      rack: "Rack 01",
      rack_index: 1,
      cabinet_index: index + 1,
      location_code: "A01",
      shelf: "S1",
      path: `${d.id} / Cabinet 0${index + 1} / Rack 01`,
      source_type: d.source_type,
      quantity: 5,
      capacity: 100,
      status: "AVAILABLE",
      sync_status: "Synced",
      goods: [
        { item_id: 1, name: "Bearing", quantity: 5, available_quantity: 5 },
      ],
    }));
    const products = devices.map((d, index) => ({
      id: 1,
      name: "Bearing",
      sku: "BR-01",
      barcode: "123",
      unit: "pcs",
      category: "Parts",
      category_id: 1,
      is_active: true,
      source_type: d.source_type,
      quantity: 5,
      available_quantity: 5,
      min_stock: 10,
      max_stock: 100,
      stock_status: "Low Stock",
      sync_status: "Synced",
      locations: [
        { ...locations[index], occupied_quantity: 5, available_quantity: 5 },
      ],
      last_updated: "2026-10-06T08:00:00Z",
    }));
    await page.addInitScript(() => {
      if (!localStorage.getItem("smartInventory.language"))
        localStorage.setItem("smartInventory.language", "en");
    });
    await page.route("**/api/**", async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        name = url.pathname.slice(5),
        method = req.method();
      let json = [];
      const scope = url.searchParams.get("source_type") || "REAL",
        filter = (rows) =>
          rows.filter((r) => scope === "ALL" || r.source_type === scope);
      if (method === "GET") reads.push(name);
      else writes.push({ name, method, body: req.postDataJSON() });
      if (name === "session")
        json = {
          authenticated: authenticated && method !== "DELETE",
          username: "Operator test",
          role: "Admin",
          grants,
        };
      else if (apiFailure)
        return route.fulfill({
          status: 503,
          json: { error: "Connection unavailable" },
        });
      else if (name === "dashboard")
        json = {
          ipcs: filter(devices).length,
          online: filter(devices).length,
          cabinet_groups: filter(devices).length,
          racks: filter(racks).length,
          active_alarms: 1,
        };
      else if (name === "inventory-overview")
        json = {
          products: filter(products),
          locations: filter(locations),
          devices: filter(devices),
          pending_sync: 1,
          transactions: [
            {
              id: "recent-1",
              item_id: 1,
              product: "Bearing",
              kind: "PUT",
              quantity: 2,
              ipc_id: "IPC01",
              cabinet: "Cabinet 01",
              rack: "Rack 01",
              source_type: "REAL",
              operation_status: "COMPLETED",
              created_at: "2026-10-06T08:00:00Z",
            },
          ],
        };
      else if (name === "ipcs") json = filter(devices);
      else if (name === "rack-status") json = filter(racks);
      else if (name === "cabinet-groups")
        json = [
          {
            id: 1,
            name: "Cabinet 01",
            source_type: scope,
            code: "C01",
            configuration_status: "configured",
            racks: 6,
          },
        ];
      else if (name === "alarms")
        json = [
          {
            id: 1,
            device_id: "IPC01",
            rack_id: 1,
            source_type: "REAL",
            severity: "ERROR",
            code: "OBSTRUCTED",
            active: true,
            created_at: "2026-10-06T08:00:00Z",
          },
        ];
      else if (name === "operations" && method === "POST") {
        const body = req.postDataJSON();
        assert.equal(body.item_id, 1);
        assert.equal(body.bin_id, 1);
        assert.equal(body.rack_id, 1);
        assert.equal(body.device_id, "IPC01");
        assert(["PUT", "PICK"].includes(body.kind));
        assert.equal(body.quantity, body.kind === "PUT" ? 2 : 3);
        operations = [
          {
            id: body.kind === "PUT" ? "workflow-1" : "workflow-2",
            device_id: "IPC01",
            rack_id: 1,
            kind: body.kind,
            quantity: body.quantity,
            state: "sent",
            execution_state: "moving",
            source_type: "REAL",
            created_at: "2026-10-06T08:00:00Z",
          },
        ];
        json = { id: operations[0].id, state: "queued" };
      } else if (/^operations\/workflow-[12]\/confirm$/.test(name)) {
        assert.equal(req.postDataJSON().success, true);
        assert(req.postDataJSON().note);
        operations[0].state = "confirmed";
        json = { id: operations[0].id, state: "confirmed" };
      } else if (name === "operations") json = operations;
      else if (name === "environment")
        json = Array.from({ length: 18 }, (_, index) => ({
          id: index + 1,
          device_id: "IPC01",
          rack_id: (index % 2) + 1,
          location: `IPC01 / Cabinet 01 / Rack 0${(index % 2) + 1}`,
          rack_index: (index % 2) + 1,
          source_type: "REAL",
          values: {
            temperature: 22 + index / 10,
            humidity: 50 + index,
            smoke: index === 17 ? 1 : 0,
          },
          created_at: new Date(Date.now() - index * 60000).toISOString(),
        }));
      else if (name === "storage-locations")
        json = [
          {
            id: 1,
            code: "A01",
            cabinet: "Cabinet 01",
            rack: "Rack 01",
            shelf: "S1",
            status: "occupied",
            source_type: "REAL",
            goods: [{ item_id: 1, item__name: "Bearing", quantity: 5 }],
          },
        ];
      else if (name === "inventory-transactions")
        json = Array.from({ length: 12 }, (_, index) => ({
          id: index + 1,
          kind: "INBOUND",
          product: "Bearing",
          item_id: 1,
          quantity: 2,
          location: "IPC01 / Cabinet 01 / Rack 01",
          source_type: "REAL",
          actor: "Operator",
          result: "Recorded",
          created_at: new Date(Date.now() - index * 60000).toISOString(),
        }));
      else if (name === "audit-logs")
        json = [
          {
            id: 1,
            actor: "Operator",
            action: "inventory.update",
            resource: "item",
            object: "Bearing",
            object_id: 1,
            source_type: "REAL",
            before: { name: "Old" },
            after: { name: "Bearing" },
            result: "success",
            created_at: new Date().toISOString(),
          },
        ];
      else if (name === "users") {
        if (method === "GET")
          json = [
            {
              id: 1,
              username: "Operator",
              is_active: true,
              roles: [1],
              role_names: ["Inventory Operator"],
              last_login: new Date().toISOString(),
            },
          ];
        else json = { id: 1 };
      } else if (name === "roles")
        json = [
          {
            id: 1,
            name: "Operator",
            business_role: "Operator",
            editable: true,
            permissions: permissions.map((permission) => ({
              permission,
              scope: "ALL",
            })),
          },
        ];
      else if (name === "permissions")
        json = {
          permissions,
          required: ["environment.view", "alarm.view"],
          business_roles: { Operator: permissions, Storekeeper: permissions },
        };
      else if (name === "settings")
        json =
          method === "GET"
            ? { temperature_max: 40, humidity_max: 80 }
            : { key: req.postDataJSON().key, value: req.postDataJSON().value };
      else if (name === "categories") {
        if (method === "GET") json = categories;
        else if (method === "POST") {
          const body = req.postDataJSON();
          const row = { ...body, id: categories.length + 1 };
          categories.push(row);
          json = { id: row.id };
        } else if (method === "PATCH") {
          const body = req.postDataJSON();
          Object.assign(
            categories.find((c) => c.id === body.id),
            body,
          );
          json = { id: body.id };
        } else {
          const body = req.postDataJSON();
          categories = categories.filter((c) => c.id !== body.id);
          json = { status: "deleted" };
        }
      } else if (name === "goods") {
        if (method === "GET")
          json = [
            ...new Map(
              products.map((p) => [p.id, { ...p, code: p.sku }]),
            ).values(),
          ];
        else if (method === "POST") {
          const body = req.postDataJSON();
          if (products.some((p) => p.sku === body.code))
            return route.fulfill({
              status: 400,
              json: { error: "SKU already exists" },
            });
          const row = {
            ...body,
            id: nextProductId++,
            sku: body.code,
            category: categories.find((c) => c.id === body.category_id)?.name,
            source_type: "REAL",
            quantity: 0,
            available_quantity: 0,
            min_stock: body.min_qty,
            max_stock: body.max_qty,
            stock_status: "Out of Stock",
            sync_status: "Synced",
            locations: [],
          };
          products.push(row);
          json = { id: row.id };
        } else if (method === "PATCH") {
          const body = req.postDataJSON();
          products
            .filter((p) => p.id === body.id)
            .forEach((p) => Object.assign(p, body));
          json = { id: body.id };
        } else {
          const body = req.postDataJSON();
          for (let i = products.length - 1; i >= 0; i--)
            if (products[i].id === body.id) products.splice(i, 1);
          json = { status: "deleted" };
        }
      }
      if (delayed && name !== "session")
        await new Promise((resolve) => setTimeout(resolve, 900));
      if (
        empty &&
        !["session", "permissions", "settings", "roles"].includes(name)
      )
        json = Array.isArray(json)
          ? []
          : name === "inventory-overview"
            ? { products: [], locations: [], devices: [], transactions: [] }
            : {};
      await route.fulfill({ json });
    });
    const nav = async (name) => {
      name =
        { IPC: "System structure", "Receive / Issue": "Receive / Issue" }[
          name
        ] || name;
      const navigation = page.locator("#server-navigation");
      const target =
        name === "Overview"
          ? navigation.getByRole("button", { name, exact: true })
          : navigation
              .locator(".nav-submenu")
              .getByRole("button", { name, exact: true });
      if (!(await target.isVisible())) {
        const group = ["System structure", "Maintenance"].includes(name)
          ? "Devices"
          : [
                "Products",
                "Categories",
                "Receive / Issue",
                "Transaction history",
              ].includes(name)
            ? "Inventory"
            : ["Users", "Roles & permissions"].includes(name)
              ? "Access"
              : name === "System settings"
                ? "Configuration"
                : [
                      "Environment overview",
                      "Sensors",
                      "Environmental alerts",
                      "Measurement history",
                    ].includes(name)
                  ? "Environment"
                  : "Monitoring";
        await navigation
          .getByRole("button", { name: group, exact: true })
          .click();
      }
      await target.click();
    };

    const start = process.env.SERVER_UI_BASE_URL || `http://127.0.0.1:${server.address().port}`;
    await page.goto(start);
    // Let initial session/navigation restore finish before suites change storage/routes.
    await page.locator('.operations-dashboard').waitFor();
    await require(
      process.env.SERVER_OVERVIEW_AUDIT
        ? "./server_overview_checks.cjs"
        : process.env.SERVER_EDITOR_FORM_AUDIT
        ? "./server_editor_form_checks.cjs"
        : process.env.SERVER_AUDIT_FILTER_AUDIT
        ? "./server_audit_filter_checks.cjs"
        : process.env.SERVER_PRODUCT_FILTER_AUDIT
        ? "./server_product_filter_checks.cjs"
        : process.env.SERVER_BADGE_AUDIT
        ? "./server_badge_checks.cjs"
        : process.env.SERVER_FRAME_AUDIT
        ? "./server_frame_checks.cjs"
        : process.env.SERVER_THEME_AUDIT
        ? "./server_theme_checks.cjs"
        : process.env.SERVER_DASHBOARD_ACTIVITY_AUDIT
        ? "./server_dashboard_activity_checks.cjs"
        : process.env.SERVER_INVENTORY_ACTIONS_AUDIT
        ? "./server_inventory_actions_checks.cjs"
        : process.env.SERVER_INVENTORY_COLUMNS_AUDIT
          ? "./server_inventory_columns_checks.cjs"
          : process.env.SERVER_TABLE_AUDIT
            ? "./server_table_checks.cjs"
            : "./server_layout_checks.cjs",
    )({
      page,
      nav,
      assert,
      failures,
      writes,
      fs,
      fixture: (mode) => {
        apiFailure = mode === "failure";
        empty = mode === "empty";
        delayed = mode === "loading";
        authenticated = mode !== "login";
        if (mode === "long") {
          const long = "A-long-label-without-spaces-".repeat(12);
          devices.forEach((d) => (d.name = long));
          racks.forEach((r) => {
            r.name = long;
            r.cabinet = long;
          });
          products.forEach((p) => {
            p.name = long;
            p.sku = long;
            p.quantity = 1234567890;
            p.available_quantity = 0;
          });
          categories.forEach((c) => (c.name = long));
          locations.forEach((l) => {
            l.path = long;
            l.cabinet = long;
          });
        }
        if (mode === "offline") {
          devices.forEach((d) => {
            d.online = false;
            d.synchronized = false;
            d.serial_connected = false;
          });
          racks.forEach((r) => {
            r.online = false;
            r.serial_connected = false;
          });
        }
      },
    });
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
