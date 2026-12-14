const SUPABASE_URL = "https://jynedodipbsgsuglgbhm.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imp5bmVkb2RpcGJzZ3N1Z2xnYmhtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcxOTI0ODQsImV4cCI6MjExMjc2ODQ4NH0.ONcjSOSbOxSrXMtFWR3HtCZ52iu4WnBgXXXOoQ7wvFk";

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let authMode = "login";
let currentUser = null;
let inventoryItems = [];
let historyLogs = [];
let isFirstLoad = true;

// Debounce trackers for instant zero-lag +1 / -1 clicks
const pendingDeltas = {};
const pendingTimers = {};

function isItemLow(item) {
  return Number(item.qty) <= Number(item.min_stock);
}

window.addEventListener("DOMContentLoaded", async () => {
  const { data: { session } } = await sb.auth.getSession();
  if (session?.user) {
    currentUser = session.user;
    await showDashboard();
  }
});

function switchAuthMode(mode) {
  authMode = mode;
  document.getElementById("auth-error").textContent = "";
  document.getElementById("tab-login").classList.toggle("active", mode === "login");
  document.getElementById("tab-signup").classList.toggle("active", mode === "signup");
  document.getElementById("business-name-group").classList.toggle("hidden", mode === "login");
  document.getElementById("auth-submit-btn").textContent =
    mode === "login" ? "Log In" : "Create Business Account";
}

async function handleAuth(event) {
  event.preventDefault();
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  const businessName = document.getElementById("business-name").value.trim();
  const errorEl = document.getElementById("auth-error");
  errorEl.textContent = "";

  if (authMode === "signup") {
    if (!businessName) {
      errorEl.textContent = "Please enter your business name.";
      return;
    }
    const { data, error } = await sb.auth.signUp({
      email,
      password,
      options: { data: { business_name: businessName } }
    });
    if (error) {
      errorEl.textContent = error.message;
      return;
    }
    currentUser = data.user;
  } else {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      errorEl.textContent = error.message;
      return;
    }
    currentUser = data.user;
  }

  isFirstLoad = true;
  document.getElementById("auth-form").reset();
  await showDashboard();
}

async function logout() {
  await sb.auth.signOut();
  currentUser = null;
  inventoryItems = [];
  historyLogs = [];
  document.getElementById("toast-container").innerHTML = "";
  document.getElementById("dashboard-view").classList.add("hidden");
  document.getElementById("auth-view").classList.remove("hidden");
}

async function showDashboard() {
  document.getElementById("auth-view").classList.add("hidden");
  document.getElementById("dashboard-view").classList.remove("hidden");
  const bizName = currentUser.user_metadata?.business_name || "Business Workspace";
  document.getElementById("display-business-name").textContent = bizName;
  document.getElementById("display-user-email").textContent = currentUser.email;
  await loadCloudData();
}

function switchDashboardTab(tab) {
  document.getElementById("nav-inventory").classList.toggle("active", tab === "inventory");
  document.getElementById("nav-alerts").classList.toggle("active", tab === "alerts");
  document.getElementById("nav-history").classList.toggle("active", tab === "history");

  document.getElementById("panel-inventory").classList.toggle("hidden", tab !== "inventory");
  document.getElementById("panel-alerts").classList.toggle("hidden", tab !== "alerts");
  document.getElementById("panel-history").classList.toggle("hidden", tab !== "history");
}

async function loadCloudData() {
  const [invRes, histRes] = await Promise.all([
    sb.from("inventory").select("*").order("created_at", { ascending: false }),
    sb.from("history_logs").select("*").order("created_at", { ascending: false })
  ]);

  if (invRes.error) console.error(invRes.error.message);
  if (histRes.error) console.error(histRes.error.message);

  inventoryItems = invRes.data || [];
  historyLogs = histRes.data || [];
  renderTables();

  if (isFirstLoad) {
    isFirstLoad = false;
    const lowItems = inventoryItems.filter(isItemLow);
    lowItems.slice(0, 2).forEach((item) => showLowStockToast(item));
  }
}

async function logHistory(action, sku, name, changeText, resultingStock) {
  const { data } = await sb.from("history_logs").insert([{
    user_id: currentUser.id,
    action,
    sku,
    name,
    change_text: changeText,
    resulting_stock: resultingStock
  }]).select();

  if (data && data[0]) {
    historyLogs.unshift(data[0]);
    document.getElementById("history-count").textContent = historyLogs.length;
    renderHistoryOnly();
  }
}

async function addItem(event) {
  event.preventDefault();
  const item = {
    user_id: currentUser.id,
    name: document.getElementById("item-name").value.trim(),
    sku: document.getElementById("item-sku").value.trim().toUpperCase(),
    category: document.getElementById("item-category").value.trim(),
    supplier: document.getElementById("item-supplier").value.trim() || "N/A",
    qty: parseInt(document.getElementById("item-qty").value, 10),
    price: parseFloat(document.getElementById("item-price").value),
    min_stock: parseInt(document.getElementById("item-min").value, 10)
  };

  const { data, error } = await sb.from("inventory").insert([item]).select();
  if (error) {
    alert(error.message);
    return;
  }

  if (data && data[0]) {
    inventoryItems.unshift(data[0]);
    renderTables();
    if (isItemLow(data[0])) {
      showLowStockToast(data[0]);
    }
  }

  await logHistory("CREATED", item.sku, item.name, `+${item.qty} initial (${item.supplier})`, item.qty);
  document.getElementById("item-form").reset();
}

// INSTANT ZERO-LAG +1 / -1 WITH AUTOMATIC BATCH SYNC
function adjustStock(id, delta) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  if (Number(item.qty) + delta < 0) {
    showInfoToast("Stock cannot go below 0.");
    return;
  }

  item.qty = Number(item.qty) + delta;
  renderTables();

  // Remove any stale toast immediately if stock is now above threshold
  if (!isItemLow(item)) {
    dismissToastForItem(id);
  }

  pendingDeltas[id] = (pendingDeltas[id] || 0) + delta;
  clearTimeout(pendingTimers[id]);

  pendingTimers[id] = setTimeout(async () => {
    const totalDelta = pendingDeltas[id];
    delete pendingDeltas[id];
    if (!totalDelta) return;

    const currentItem = inventoryItems.find((i) => i.id === id);
    if (!currentItem) return;

    const { error } = await sb.from("inventory").update({ qty: currentItem.qty }).eq("id", id);
    if (error) {
      alert(error.message);
      await loadCloudData();
      return;
    }

    const actionType = totalDelta > 0 ? "STOCK IN" : "STOCK OUT";
    const changeLabel = totalDelta > 0 ? `+${totalDelta}` : `${totalDelta}`;
    await logHistory(actionType, currentItem.sku, currentItem.name, changeLabel, currentItem.qty);

    if (totalDelta < 0 && isItemLow(currentItem)) {
      showLowStockToast(currentItem);
    }
  }, 400);
}

// BULK ORDER ADJUST MODAL
function openBulkModal(id) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  document.getElementById("bulk-id").value = item.id;
  document.getElementById("bulk-item-label").textContent =
    `${item.name} (${item.sku}) — Currently in stock: ${item.qty} units`;
  document.getElementById("bulk-amount").value = 10;
  document.getElementById("bulk-modal").classList.remove("hidden");
}

function closeBulkModal() {
  document.getElementById("bulk-modal").classList.add("hidden");
}

async function applyBulkAdjust(direction) {
  const id = document.getElementById("bulk-id").value;
  const amount = parseInt(document.getElementById("bulk-amount").value, 10);
  const item = inventoryItems.find((i) => i.id === id);
  if (!item || isNaN(amount) || amount <= 0) return;

  const delta = direction * amount;
  if (Number(item.qty) + delta < 0) {
    alert(`Cannot deduct ${amount} units — only ${item.qty} in stock.`);
    return;
  }

  closeBulkModal();
  item.qty = Number(item.qty) + delta;
  renderTables();

  if (isItemLow(item)) {
    if (delta < 0) showLowStockToast(item);
  } else {
    dismissToastForItem(id);
  }

  const { error } = await sb.from("inventory").update({ qty: item.qty }).eq("id", id);
  if (error) {
    alert(error.message);
    await loadCloudData();
    return;
  }

  const actionType = delta > 0 ? "STOCK IN" : "STOCK OUT";
  const changeLabel = delta > 0 ? `+${delta} (bulk)` : `${delta} (bulk)`;
  await logHistory(actionType, item.sku, item.name, changeLabel, item.qty);
}

// EDIT PRODUCT DETAILS MODAL (INCLUDES DIRECT IN-STOCK UNITS EDITING)
function openEditModal(id) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  document.getElementById("edit-id").value = item.id;
  document.getElementById("edit-name").value = item.name;
  document.getElementById("edit-sku").value = item.sku;
  document.getElementById("edit-category").value = item.category;
  document.getElementById("edit-supplier").value = item.supplier || "";
  document.getElementById("edit-qty").value = item.qty;
  document.getElementById("edit-price").value = item.price;
  document.getElementById("edit-min").value = item.min_stock;
  document.getElementById("edit-modal").classList.remove("hidden");
}

function closeEditModal() {
  document.getElementById("edit-modal").classList.add("hidden");
}

async function saveEdit(event) {
  event.preventDefault();
  const id = document.getElementById("edit-id").value;
  const existing = inventoryItems.find((i) => i.id === id);
  if (!existing) return;

  const oldQty = Number(existing.qty);
  const newQty = parseInt(document.getElementById("edit-qty").value, 10);
  const newMin = parseInt(document.getElementById("edit-min").value, 10);
  const qtyDiff = newQty - oldQty;

  const updates = {
    name: document.getElementById("edit-name").value.trim(),
    sku: document.getElementById("edit-sku").value.trim().toUpperCase(),
    category: document.getElementById("edit-category").value.trim(),
    supplier: document.getElementById("edit-supplier").value.trim() || "N/A",
    qty: newQty,
    price: parseFloat(document.getElementById("edit-price").value),
    min_stock: newMin
  };

  Object.assign(existing, updates);
  closeEditModal();
  renderTables();

  // Strictly check numeric stock vs threshold and remove stale toast if healthy
  if (isItemLow(existing)) {
    showLowStockToast(existing);
  } else {
    dismissToastForItem(id);
  }

  const { error } = await sb.from("inventory").update(updates).eq("id", id);
  if (error) {
    alert(error.message);
    await loadCloudData();
    return;
  }

  if (qtyDiff !== 0) {
    const actionType = qtyDiff > 0 ? "STOCK IN" : "STOCK OUT";
    const diffLabel = qtyDiff > 0 ? `+${qtyDiff} (edited)` : `${qtyDiff} (edited)`;
    await logHistory(actionType, updates.sku, updates.name, diffLabel, newQty);
  } else {
    await logHistory(
      "UPDATED",
      updates.sku,
      updates.name,
      `Price ₱${updates.price.toFixed(2)}, Supplier: ${updates.supplier}, Alert <= ${updates.min_stock}`,
      newQty
    );
  }
}

// DELETE
async function deleteItem(id) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item || !confirm(`Delete ${item.name}?`)) return;

  dismissToastForItem(id);
  inventoryItems = inventoryItems.filter((i) => i.id !== id);
  renderTables();

  const { error } = await sb.from("inventory").delete().eq("id", id);
  if (error) {
    alert(error.message);
    await loadCloudData();
    return;
  }

  await logHistory("DELETED", item.sku, item.name, `-${item.qty} removed`, 0);
}

// FLOATING LOW-STOCK TOAST & SUPPLIER NOTIFICATION FLOW
function getSuggestedRestockQty(item) {
  const min = Number(item.min_stock);
  const qty = Number(item.qty);
  return Math.max(min * 2 - qty, min, 10);
}

function dismissToastForItem(id) {
  const existingToast = document.getElementById(`toast-${id}`);
  if (existingToast) existingToast.remove();
}

function showLowStockToast(item) {
  if (!isItemLow(item)) {
    dismissToastForItem(item.id);
    return;
  }

  const container = document.getElementById("toast-container");
  dismissToastForItem(item.id);

  const suggestedQty = getSuggestedRestockQty(item);
  const supplierLabel = item.supplier && item.supplier !== "N/A" ? item.supplier : "Assigned Supplier";

  const toast = document.createElement("div");
  toast.className = "toast-card";
  toast.id = `toast-${item.id}`;
  toast.innerHTML = `
    <div class="toast-top">
      <span class="toast-title">⚠️ Low-Stock Alert: ${escapeHtml(item.name)}</span>
      <button class="toast-close" onclick="this.closest('.toast-card').remove()" title="Dismiss (you can still review this in the Low-Stock Alerts tab)">×</button>
    </div>
    <div class="toast-body">
      Only <strong>${item.qty}</strong> left (Threshold: ${item.min_stock}).<br/>
      <strong>Notify the supplier (${escapeHtml(supplierLabel)}) and quantity needed: +${suggestedQty} units</strong>
    </div>
    <button class="toast-action-btn" onclick="openRestockModal('${item.id}')">
      Click here to modify/confirm
    </button>
  `;

  container.appendChild(toast);
}

function showInfoToast(message) {
  const container = document.getElementById("toast-container");
  const toast = document.createElement("div");
  toast.className = "toast-card toast-info";
  toast.innerHTML = `
    <div class="toast-top">
      <span class="toast-title">StockLedger</span>
      <button class="toast-close" onclick="this.closest('.toast-card').remove()">×</button>
    </div>
    <div class="toast-body" style="margin-bottom:0;">${escapeHtml(message)}</div>
  `;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

function openRestockModal(id) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  dismissToastForItem(id);

  const suggestedQty = getSuggestedRestockQty(item);
  document.getElementById("restock-id").value = item.id;
  document.getElementById("restock-item-summary").textContent =
    `${item.name} (SKU: ${item.sku}) — Current stock: ${item.qty} units | Low-stock threshold: ${item.min_stock}`;
  document.getElementById("restock-supplier").value =
    item.supplier && item.supplier !== "N/A" ? item.supplier : "";
  document.getElementById("restock-qty").value = suggestedQty;

  updateSupplierMessage();
  document.getElementById("restock-modal").classList.remove("hidden");
}

function closeRestockModal() {
  document.getElementById("restock-modal").classList.add("hidden");
}

function updateSupplierMessage() {
  const id = document.getElementById("restock-id").value;
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  const bizName = currentUser.user_metadata?.business_name || "our store";
  const supplier = document.getElementById("restock-supplier").value.trim() || "Supplier";
  const qty = document.getElementById("restock-qty").value || 0;

  document.getElementById("restock-message").value =
    `Hi ${supplier}, this is ${bizName}. Our stock for ${item.name} (SKU: ${item.sku}) is running low (${item.qty} left). Quantity needed: ${qty} units. Please confirm availability. Thank you!`;
}

async function copySupplierNoticeOnly() {
  const id = document.getElementById("restock-id").value;
  const item = inventoryItems.find((i) => i.id === id);
  const supplier = document.getElementById("restock-supplier").value.trim() || "Supplier";
  const qty = parseInt(document.getElementById("restock-qty").value, 10) || 0;
  const msg = document.getElementById("restock-message").value;

  if (navigator.clipboard) {
    await navigator.clipboard.writeText(msg);
  }
  closeRestockModal();
  showInfoToast("Supplier notice copied! You can revisit it anytime in the Low-Stock Alerts tab.");

  if (item) {
    await logHistory("NOTIFIED", item.sku, item.name, `Notified ${supplier} (need +${qty})`, item.qty);
  }
}

async function confirmRestockOrder() {
  const id = document.getElementById("restock-id").value;
  const item = inventoryItems.find((i) => i.id === id);
  const supplier = document.getElementById("restock-supplier").value.trim() || item?.supplier || "N/A";
  const qty = parseInt(document.getElementById("restock-qty").value, 10);
  const msg = document.getElementById("restock-message").value;

  if (!item || isNaN(qty) || qty <= 0) {
    alert("Please enter a valid restock quantity.");
    return;
  }

  if (navigator.clipboard) {
    await navigator.clipboard.writeText(msg);
  }

  item.qty = Number(item.qty) + qty;
  item.supplier = supplier;
  closeRestockModal();
  renderTables();

  if (!isItemLow(item)) {
    dismissToastForItem(id);
  }

  showInfoToast(`Restocked +${qty} units & copied supplier message!`);

  const { error } = await sb
    .from("inventory")
    .update({ qty: item.qty, supplier: item.supplier })
    .eq("id", id);

  if (error) {
    alert(error.message);
    await loadCloudData();
    return;
  }

  await logHistory("STOCK IN", item.sku, item.name, `+${qty} restock (${supplier})`, item.qty);
}

// RENDER TABLES, ALERTS TAB & METRICS
function renderTables() {
  const query = document.getElementById("search-input").value.trim().toLowerCase();
  const lowItems = inventoryItems.filter(isItemLow);

  const totalProducts = inventoryItems.length;
  const totalUnits = inventoryItems.reduce((sum, i) => sum + Number(i.qty), 0);
  const totalValue = inventoryItems.reduce((sum, i) => sum + Number(i.qty) * Number(i.price), 0);

  document.getElementById("stat-products").textContent = totalProducts;
  document.getElementById("stat-units").textContent = totalUnits;
  document.getElementById("stat-value").textContent = `₱${totalValue.toFixed(2)}`;
  document.getElementById("stat-low").textContent = lowItems.length;
  document.getElementById("alerts-count").textContent = lowItems.length;
  document.getElementById("history-count").textContent = historyLogs.length;

  const alertsTabBtn = document.getElementById("nav-alerts");
  alertsTabBtn.classList.toggle("has-alerts", lowItems.length > 0);

  const filtered = inventoryItems.filter(
    (i) =>
      i.name.toLowerCase().includes(query) ||
      i.sku.toLowerCase().includes(query) ||
      i.category.toLowerCase().includes(query) ||
      (i.supplier || "").toLowerCase().includes(query)
  );

  document.getElementById("inventory-tbody").innerHTML = filtered.length
    ? filtered
        .map((item) => {
          const isLow = isItemLow(item);
          return `
            <tr>
              <td><strong>${escapeHtml(item.sku)}</strong></td>
              <td>${escapeHtml(item.name)}</td>
              <td>${escapeHtml(item.category)}</td>
              <td>${escapeHtml(item.supplier || "N/A")}</td>
              <td>₱${Number(item.price).toFixed(2)}</td>
              <td><strong>${item.qty}</strong></td>
              <td>
                <span class="badge ${isLow ? "badge-low" : "badge-ok"}"
                      ${isLow ? `onclick="openRestockModal('${item.id}')" title="Click to notify supplier & restock"` : ""}>
                  ${isLow ? "Low Stock" : "In Stock"}
                </span>
              </td>
              <td>
                <button class="qty-btn" onclick="adjustStock('${item.id}', 1)">+1</button>
                <button class="qty-btn" onclick="adjustStock('${item.id}', -1)">-1</button>
                <button class="qty-btn" onclick="openBulkModal('${item.id}')" title="Bulk Add / Deduct">±</button>
              </td>
              <td>
                <button class="btn-secondary" onclick="openEditModal('${item.id}')">Edit</button>
                <button class="btn-danger" onclick="deleteItem('${item.id}')">Delete</button>
              </td>
            </tr>
          `;
        })
        .join("")
    : `<tr><td colspan="9" class="muted">No inventory items found. Add a product above.</td></tr>`;

  renderAlertsPanel(lowItems);
  renderHistoryOnly();
}

function renderAlertsPanel(lowItems) {
  const container = document.getElementById("alerts-list");
  if (!lowItems.length) {
    container.innerHTML = `<p class="muted">All products are currently above their low-stock alert threshold.</p>`;
    return;
  }

  container.innerHTML = lowItems
    .map((item) => {
      const suggestedQty = getSuggestedRestockQty(item);
      const supplierLabel = item.supplier && item.supplier !== "N/A" ? item.supplier : "Not assigned";
      return `
        <div class="alert-item-card">
          <div>
            <div class="alert-item-header">
              <span class="alert-item-title">${escapeHtml(item.name)} (${escapeHtml(item.sku)})</span>
              <span class="badge badge-low">Low Stock</span>
            </div>
            <div class="alert-item-meta" style="margin-top: 0.45rem;">
              <div><strong>Current Stock:</strong> ${item.qty} units (Alert threshold: ${item.min_stock})</div>
              <div><strong>Supplier:</strong> ${escapeHtml(supplierLabel)}</div>
              <div><strong>Recommended Order:</strong> +${suggestedQty} units</div>
            </div>
          </div>
          <button class="btn-primary full-width" onclick="openRestockModal('${item.id}')">
            Modify / Notify Supplier
          </button>
        </div>
      `;
    })
    .join("");
}

function renderHistoryOnly() {
  document.getElementById("history-tbody").innerHTML = historyLogs.length
    ? historyLogs
        .map((entry) => {
          const formattedTime = new Date(entry.created_at).toLocaleString("en-US", {
            year: "numeric",
            month: "short",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
          });

          const badgeClass =
            entry.action === "STOCK IN"
              ? "badge-in"
              : entry.action === "STOCK OUT"
              ? "badge-out"
              : entry.action === "CREATED"
              ? "badge-new"
              : entry.action === "UPDATED" || entry.action === "NOTIFIED"
              ? "badge-edit"
              : "badge-del";

          return `
            <tr>
              <td>${formattedTime}</td>
              <td><span class="badge ${badgeClass}">${entry.action}</span></td>
              <td>${escapeHtml(entry.sku)}</td>
              <td>${escapeHtml(entry.name)}</td>
              <td><strong>${escapeHtml(entry.change_text)}</strong></td>
              <td>${entry.resulting_stock}</td>
            </tr>
          `;
        })
        .join("")
    : `<tr><td colspan="6" class="muted">No activity recorded yet.</td></tr>`;
}

// CSV EXPORTS
function exportInventoryCSV() {
  const rows = [
    ["SKU", "Product Name", "Category", "Supplier", "Quantity", "Unit Price (PHP)", "Total Value (PHP)", "Low Stock Alert"],
    ...inventoryItems.map((i) => [
      i.sku, i.name, i.category, i.supplier || "N/A", i.qty, Number(i.price).toFixed(2), (i.qty * Number(i.price)).toFixed(2), i.min_stock
    ])
  ];
  downloadCSV(rows, "inventory_export.csv");
}

function exportHistoryCSV() {
  const rows = [
    ["Date & Time", "Action", "SKU", "Product Name", "Change", "Resulting Stock"],
    ...historyLogs.map((h) => [
      new Date(h.created_at).toLocaleString(), h.action, h.sku, h.name, h.change_text, h.resulting_stock
    ])
  ];
  downloadCSV(rows, "history_export.csv");
}

function downloadCSV(rows, filename) {
  const csvContent = rows
    .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
    .join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}