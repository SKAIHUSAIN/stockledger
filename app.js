const SUPABASE_URL = "https://jynedodipbsgsuglgbhm.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imp5bmVkb2RpcGJzZ3N1Z2xnYmhtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcxOTI0ODQsImV4cCI6MjExMjc2ODQ4NH0.ONcjSOSbOxSrXMtFWR3HtCZ52iu4WnBgXXXOoQ7wvFk";

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let authMode = "login";
let currentUser = null;
let inventoryItems = [];
let historyLogs = [];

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

  document.getElementById("auth-form").reset();
  await showDashboard();
}

async function logout() {
  await sb.auth.signOut();
  currentUser = null;
  inventoryItems = [];
  historyLogs = [];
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
  const isInv = tab === "inventory";
  document.getElementById("nav-inventory").classList.toggle("active", isInv);
  document.getElementById("nav-history").classList.toggle("active", !isInv);
  document.getElementById("panel-inventory").classList.toggle("hidden", !isInv);
  document.getElementById("panel-history").classList.toggle("hidden", isInv);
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
}

async function logHistory(action, sku, name, changeText, resultingStock) {
  await sb.from("history_logs").insert([{
    user_id: currentUser.id,
    action,
    sku,
    name,
    change_text: changeText,
    resulting_stock: resultingStock
  }]);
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

  const { error } = await sb.from("inventory").insert([item]);
  if (error) {
    alert(error.message);
    return;
  }

  await logHistory("CREATED", item.sku, item.name, `+${item.qty} initial (${item.supplier})`, item.qty);
  document.getElementById("item-form").reset();
  await loadCloudData();
}

async function adjustStock(id, delta) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  const newQty = item.qty + delta;
  if (newQty < 0) {
    alert("Stock cannot go below 0.");
    return;
  }

  const { error } = await sb.from("inventory").update({ qty: newQty }).eq("id", id);
  if (error) {
    alert(error.message);
    return;
  }

  const actionType = delta > 0 ? "STOCK IN" : "STOCK OUT";
  const changeLabel = delta > 0 ? `+${delta}` : `${delta}`;
  await logHistory(actionType, item.sku, item.name, changeLabel, newQty);
  await loadCloudData();
}

function openEditModal(id) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item) return;

  document.getElementById("edit-id").value = item.id;
  document.getElementById("edit-name").value = item.name;
  document.getElementById("edit-sku").value = item.sku;
  document.getElementById("edit-category").value = item.category;
  document.getElementById("edit-supplier").value = item.supplier || "";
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

  const updates = {
    name: document.getElementById("edit-name").value.trim(),
    sku: document.getElementById("edit-sku").value.trim().toUpperCase(),
    category: document.getElementById("edit-category").value.trim(),
    supplier: document.getElementById("edit-supplier").value.trim() || "N/A",
    price: parseFloat(document.getElementById("edit-price").value),
    min_stock: parseInt(document.getElementById("edit-min").value, 10)
  };

  const { error } = await sb.from("inventory").update(updates).eq("id", id);
  if (error) {
    alert(error.message);
    return;
  }

  await logHistory(
    "UPDATED",
    updates.sku,
    updates.name,
    `Price ₱${updates.price.toFixed(2)}, Supplier: ${updates.supplier}, Alert <= ${updates.min_stock}`,
    existing.qty
  );
  closeEditModal();
  await loadCloudData();
}

async function deleteItem(id) {
  const item = inventoryItems.find((i) => i.id === id);
  if (!item || !confirm(`Delete ${item.name}?`)) return;

  const { error } = await sb.from("inventory").delete().eq("id", id);
  if (error) {
    alert(error.message);
    return;
  }

  await logHistory("DELETED", item.sku, item.name, `-${item.qty} removed`, 0);
  await loadCloudData();
}

function renderTables() {
  const query = document.getElementById("search-input").value.trim().toLowerCase();

  const totalProducts = inventoryItems.length;
  const totalUnits = inventoryItems.reduce((sum, i) => sum + i.qty, 0);
  const totalValue = inventoryItems.reduce((sum, i) => sum + i.qty * Number(i.price), 0);
  const lowStockCount = inventoryItems.filter((i) => i.qty <= i.min_stock).length;

  document.getElementById("stat-products").textContent = totalProducts;
  document.getElementById("stat-units").textContent = totalUnits;
  document.getElementById("stat-value").textContent = `₱${totalValue.toFixed(2)}`;
  document.getElementById("stat-low").textContent = lowStockCount;
  document.getElementById("history-count").textContent = historyLogs.length;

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
          const isLow = item.qty <= item.min_stock;
          return `
            <tr>
              <td><strong>${escapeHtml(item.sku)}</strong></td>
              <td>${escapeHtml(item.name)}</td>
              <td>${escapeHtml(item.category)}</td>
              <td>${escapeHtml(item.supplier || "N/A")}</td>
              <td>₱${Number(item.price).toFixed(2)}</td>
              <td><strong>${item.qty}</strong></td>
              <td>
                <span class="badge ${isLow ? "badge-low" : "badge-ok"}">
                  ${isLow ? "Low Stock" : "In Stock"}
                </span>
              </td>
              <td>
                <button class="qty-btn" onclick="adjustStock('${item.id}', 1)">+1</button>
                <button class="qty-btn" onclick="adjustStock('${item.id}', -1)">-1</button>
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
              : entry.action === "UPDATED"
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