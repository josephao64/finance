// app.js (ESM) — Lógica con Firestore + UI móvil
import {
  db, collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  getDocs, getDoc, onSnapshot
} from "./firebaseConfig.js";

/** ========= Estado local (preferencias UI) ========= */
const PREFS_KEY = "finanzas_ui_prefs";
const defaultPrefs = {
  currency: "Q", // Guatemala por defecto
  period: { month: new Date().getMonth(), year: new Date().getFullYear() },
  settings: { cutoffDay: 1 }
};
let prefs = loadPrefs();

/** ========= Identidad local (sin login) ========= */
const PROFILE_KEY = "finanzas_profile_id";
let profileId = localStorage.getItem(PROFILE_KEY);
if (!profileId) {
  profileId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  localStorage.setItem(PROFILE_KEY, profileId);
}

/** ========= Colecciones ========= */
const colRef = (name) => collection(db, "profiles", profileId, name);
const colIncomes = () => colRef("incomes");
const colExpenses = () => colRef("expenses");
const colFixed   = () => colRef("fixedPayments");
const colSavings = () => colRef("savings");
const colGoals   = () => colRef("goals");
const colBudgets = () => colRef("budgets");

/** ========= Estado derivado (desde Firestore) ========= */
let state = {
  incomes: [],
  expenses: [],
  fixedPayments: [],
  savings: [],
  goals: [],
  budgets: {} // { 'YYYY-MM': { total, categories: {} } }
};

/** ========= Utils generales ========= */
function savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); }
function loadPrefs() {
  const raw = localStorage.getItem(PREFS_KEY);
  if (!raw) return structuredClone(defaultPrefs);
  try { return { ...structuredClone(defaultPrefs), ...JSON.parse(raw) }; }
  catch { return structuredClone(defaultPrefs); }
}
function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
function monthKey(y, m){ return `${y}-${String(m + 1).padStart(2, "0")}`; }
function fmt(amount){
  const n = Number(amount || 0);
  return `${prefs.currency} ${n.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`;
}
function getMonthRange(year, month){
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 0);
  start.setHours(0,0,0,0); end.setHours(23,59,59,999);
  return { start, end };
}
function inRange(d, start, end){ const x = new Date(d).getTime(); return x>=start.getTime() && x<=end.getTime(); }
function daysBetween(d1,d2){ const ms = new Date(d2) - new Date(d1); return Math.ceil(ms / (1000*60*60*24)); }
function advanceDate(dateStr, periodicidad){
  const d = new Date(dateStr);
  if (periodicidad==="semanal") d.setDate(d.getDate()+7);
  else if (periodicidad==="quincenal") d.setDate(d.getDate()+14);
  else if (periodicidad==="mensual") d.setMonth(d.getMonth()+1);
  else if (periodicidad==="anual") d.setFullYear(d.getFullYear()+1);
  return d.toISOString().slice(0,10);
}
function getRecurringDatesInMonth(dateAnchor, periodicidad, month, year){
  const { start, end } = getMonthRange(year, month);
  let d = new Date(dateAnchor);
  while (d < start) { dateAnchor = advanceDate(d.toISOString().slice(0,10), periodicidad); d = new Date(dateAnchor); }
  const dates = [];
  while (d <= end) { dates.push(new Date(d)); dateAnchor = advanceDate(d.toISOString().slice(0,10), periodicidad); d = new Date(dateAnchor); }
  return dates;
}

/** ========= Selectores de período / UI ========= */
const selectMonth = document.getElementById("selectMonth");
const selectYear  = document.getElementById("selectYear");
const currencyInput = document.getElementById("currencyInput");
const btnApplyPeriod = document.getElementById("btnApplyPeriod");

function buildPeriodSelectors(){
  const months = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
  selectMonth.innerHTML = months.map((label, idx)=>
    `<option value="${idx}" ${idx===prefs.period.month?"selected":""}>${label}</option>`
  ).join("");

  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y=currentYear-5; y<=currentYear+3; y++) years.push(y);
  selectYear.innerHTML = years.map(y =>
    `<option value="${y}" ${y===prefs.period.year?"selected":""}>${y}</option>`
  ).join("");

  currencyInput.value = prefs.currency;
}

btnApplyPeriod.addEventListener("click", () => {
  prefs.period.month = Number(selectMonth.value);
  prefs.period.year = Number(selectYear.value);
  prefs.currency = (currencyInput.value || "Q").trim().slice(0,3);
  savePrefs();
  refreshAll();
});

/** ========= Exportar / Importar ========= */
document.getElementById("btnExport").addEventListener("click", async () => {
  // Exporta datos desde el estado actual (ya sincronizado con Firestore)
  const data = {
    profileId,
    prefs,
    data: {
      incomes: state.incomes,
      expenses: state.expenses,
      fixedPayments: state.fixedPayments,
      savings: state.savings,
      goals: state.goals,
      budgets: state.budgets
    }
  };
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(data, null, 2));
  const a = document.createElement("a");
  a.href = dataStr;
  a.download = `finanzas_${monthKey(prefs.period.year, prefs.period.month)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
});

document.getElementById("fileImport").addEventListener("change", async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try{
      const imported = JSON.parse(reader.result);
      // Importa en Firestore (sobrescribe por ID)
      await importToFirestore(imported.data || imported);
      Swal.fire({ icon: "success", title: "Datos importados", timer: 1500, showConfirmButton: false });
    } catch {
      Swal.fire({ icon: "error", title: "Archivo inválido" });
    }
  };
  reader.readAsText(file);
});

async function importToFirestore(payload){
  // Incomes
  for (const i of (payload.incomes||[])) {
    const id = i.id || uid();
    await setDoc(doc(colIncomes(), id), i);
  }
  // Expenses
  for (const g of (payload.expenses||[])) {
    const id = g.id || uid();
    await setDoc(doc(colExpenses(), id), g);
  }
  // Fixed
  for (const p of (payload.fixedPayments||[])) {
    const id = p.id || uid();
    await setDoc(doc(colFixed(), id), p);
  }
  // Savings
  for (const s of (payload.savings||[])) {
    const id = s.id || uid();
    await setDoc(doc(colSavings(), id), s);
  }
  // Goals
  for (const m of (payload.goals||[])) {
    const id = m.id || uid();
    await setDoc(doc(colGoals(), id), m);
  }
  // Budgets
  const budgets = payload.budgets || {};
  for (const [key, val] of Object.entries(budgets)) {
    await setDoc(doc(colBudgets(), key), val);
  }
}

/** ========= Helpers de UI ========= */
function badge(text, kind="soft"){
  const map = { soft: "badge-soft", danger: "badge-danger-soft", success: "badge-success-soft" };
  return `<span class="badge ${map[kind]||map.soft}">${text}</span>`;
}

/** ========= Cálculos ========= */
function sumIncomesForMonth(year, month){
  const { start, end } = getMonthRange(year, month);
  let total = 0;
  state.incomes.forEach(i => {
    if (i.frecuencia === "unico") {
      if (inRange(i.fecha, start, end)) total += Number(i.monto);
    } else {
      const anchor = i.inicio || i.fecha;
      const dates = getRecurringDatesInMonth(anchor, i.frecuencia, month, year);
      dates.forEach(()=> total += Number(i.monto));
    }
  });
  return total;
}
function sumExpensesForMonth(year, month){
  const { start, end } = getMonthRange(year, month);
  return state.expenses.reduce((acc,g)=> acc + (inRange(g.fecha, start, end) ? Number(g.monto):0), 0);
}
function sumSavingsForMonth(year, month){
  const { start, end } = getMonthRange(year, month);
  return state.savings.reduce((acc,a)=> acc + (inRange(a.fecha, start, end) ? Number(a.monto):0), 0);
}
function sumFixedPaymentsForMonth(year, month){
  let total = 0;
  state.fixedPayments.forEach(p => {
    const dates = getRecurringDatesInMonth(p.proxima_fecha, p.periodicidad, month, year);
    total += dates.length * Number(p.monto);
  });
  return total;
}
function sumAportesProgramados(){
  return state.goals.reduce((acc,g)=> acc + Number(g.aporte_programado || 0), 0);
}
function getSavingsForGoal(goalId){
  return state.savings.filter(s => s.metaId === goalId).reduce((acc,s)=> acc + Number(s.monto), 0);
}
function monthsRemaining(toDateStr){
  const today = new Date(), end = new Date(toDateStr);
  if (today >= end) return 1;
  const years = end.getFullYear() - today.getFullYear();
  const months = end.getMonth() - today.getMonth();
  const total = years * 12 + months + (end.getDate() > today.getDate() ? 1 : 0);
  return Math.max(1, total);
}
function suggestedMonthlyForGoal(goal){
  const saved = getSavingsForGoal(goal.id);
  const missing = Math.max(0, Number(goal.monto_objetivo) - saved);
  const m = monthsRemaining(goal.fecha_meta);
  if (missing <= 0) return 0;
  return missing / m;
}
function capacityToSave(year, month){
  const ingresos = sumIncomesForMonth(year, month);
  const gastos = sumExpensesForMonth(year, month);
  const fijos = sumFixedPaymentsForMonth(year, month);
  const aportesProg = sumAportesProgramados();
  return ingresos - (gastos + fijos + aportesProg);
}

/** ========= Render Dashboard & Alertas ========= */
function renderDashboard(){
  const y = prefs.period.year, m = prefs.period.month;
  const ingresos = sumIncomesForMonth(y, m);
  const gastos   = sumExpensesForMonth(y, m);
  const fijos    = sumFixedPaymentsForMonth(y, m);
  const ahorro   = sumSavingsForMonth(y, m);
  const saldo    = ingresos - (gastos + fijos + sumAportesProgramados());

  document.getElementById("kpiIngresos").textContent = fmt(ingresos);
  document.getElementById("kpiGastos").textContent   = fmt(gastos);
  document.getElementById("kpiFijos").textContent    = fmt(fijos);
  document.getElementById("kpiAhorro").textContent   = fmt(ahorro);
  document.getElementById("saldoProyectado").textContent = fmt(saldo);

  renderAlerts();
}
function renderAlerts(){
  const y = prefs.period.year, m = prefs.period.month;
  const container = document.getElementById("alertsArea"); container.innerHTML = "";
  const alerts = [];

  // 1) Fijos próximos <= 3 días
  const today = new Date();
  state.fixedPayments.forEach(p => {
    const dates = getRecurringDatesInMonth(p.proxima_fecha, p.periodicidad, m, y);
    dates.forEach(d => {
      const diff = daysBetween(today, d);
      if (diff >= 0 && diff <= 3) {
        alerts.push({ type:"warning", html:`<strong>Pago próximo:</strong> ${p.concepto} por ${fmt(p.monto)} el ${d.toLocaleDateString()}` });
      }
    });
  });

  // 2) Presupuesto por categoría excedido
  const key = monthKey(y,m);
  const presu = state.budgets[key];
  if (presu?.categories) {
    const { start, end } = getMonthRange(y,m);
    const gastoCat = {};
    state.expenses.forEach(g => {
      if (inRange(g.fecha,start,end)) gastoCat[g.categoria] = (gastoCat[g.categoria] || 0) + Number(g.monto);
    });
    Object.entries(presu.categories).forEach(([cat, asignado]) => {
      const gastado = gastoCat[cat] || 0;
      if (asignado > 0 && gastado > asignado) {
        alerts.push({ type:"danger", html:`<strong>Presupuesto excedido:</strong> ${cat} gastó ${fmt(gastado)} de ${fmt(asignado)}` });
      }
    });
  }

  // 3) Metas en riesgo
  const capacidad = capacityToSave(y,m);
  state.goals.forEach(g => {
    const sugerido = suggestedMonthlyForGoal(g);
    if (sugerido > capacidad + 0.001) {
      alerts.push({ type:"danger", html:`<strong>Meta en riesgo:</strong> "${g.nombre}" requiere ${fmt(sugerido)} / mes; capacidad actual ${fmt(capacidad)}` });
    }
  });

  alerts.forEach(a => {
    const div = document.createElement("div");
    div.className = `alert alert-${a.type}`; div.innerHTML = a.html;
    container.appendChild(div);
  });
}

/** ========= Render tablas (con data-label para móviles) ========= */
// Ingresos
const tbodyIngresos = document.getElementById("tbodyIngresos");
function renderIngresos(){
  const rows = state.incomes
    .sort((a,b)=> new Date(b.fecha) - new Date(a.fecha))
    .map(i => `<tr>
      <td data-label="Fecha">${new Date(i.fecha).toLocaleDateString()}</td>
      <td data-label="Fuente">${i.fuente || "-"}</td>
      <td data-label="Monto">${fmt(i.monto)}</td>
      <td data-label="Frecuencia">${i.frecuencia==="unico"?"Único":i.frecuencia}</td>
      <td data-label="Inicio">${i.inicio ? new Date(i.inicio).toLocaleDateString() : "-"}</td>
      <td data-label="">
        <div class="text-end">
          <button class="btn btn-sm btn-outline-secondary me-1" onclick="editIngreso('${i.id}')"><i class="bi bi-pencil"></i></button>
          <button class="btn btn-sm btn-outline-danger" onclick="deleteIngreso('${i.id}')"><i class="bi bi-trash"></i></button>
        </div>
      </td>
    </tr>`).join("");
  tbodyIngresos.innerHTML = rows || `<tr><td colspan="6" class="text-center text-muted">Sin ingresos</td></tr>`;
}

// Gastos
const tbodyGastos = document.getElementById("tbodyGastos");
function renderGastos(){
  const rows = state.expenses
    .sort((a,b)=> new Date(b.fecha) - new Date(a.fecha))
    .map(g => `<tr>
      <td data-label="Fecha">${new Date(g.fecha).toLocaleDateString()}</td>
      <td data-label="Categoría">${g.categoria}</td>
      <td data-label="Tipo">${badge(g.tipo==="fijo"?"Fijo (registrado)":"Variable", g.tipo==="fijo"?"success":"soft")}</td>
      <td data-label="Monto">${fmt(g.monto)}</td>
      <td data-label="Etiqueta">${g.etiqueta || "-"}</td>
      <td data-label="">
        <div class="text-end">
          <button class="btn btn-sm btn-outline-secondary me-1" onclick="editGasto('${g.id}')"><i class="bi bi-pencil"></i></button>
          <button class="btn btn-sm btn-outline-danger" onclick="deleteGasto('${g.id}')"><i class="bi bi-trash"></i></button>
        </div>
      </td>
    </tr>`).join("");
  tbodyGastos.innerHTML = rows || `<tr><td colspan="6" class="text-center text-muted">Sin gastos</td></tr>`;
}

// Fijos
const tbodyFijos = document.getElementById("tbodyFijos");
function renderFijos(){
  const rows = state.fixedPayments
    .sort((a,b)=> new Date(a.proxima_fecha) - new Date(b.proxima_fecha))
    .map(p => `<tr>
      <td data-label="Concepto">${p.concepto}</td>
      <td data-label="Monto">${fmt(p.monto)}</td>
      <td data-label="Periodicidad">${p.periodicidad}</td>
      <td data-label="Próx. fecha">${new Date(p.proxima_fecha).toLocaleDateString()}</td>
      <td data-label="Método">${p.metodo_pago || "-"}</td>
      <td data-label="">
        <div class="text-end">
          <button class="btn btn-sm btn-outline-success me-1" title="Marcar pagado y avanzar fecha" onclick="markFijoPaid('${p.id}')">
            <i class="bi bi-check2-circle"></i>
          </button>
          <button class="btn btn-sm btn-outline-secondary me-1" onclick="editFijo('${p.id}')"><i class="bi bi-pencil"></i></button>
          <button class="btn btn-sm btn-outline-danger" onclick="deleteFijo('${p.id}')"><i class="bi bi-trash"></i></button>
        </div>
      </td>
    </tr>`).join("");
  tbodyFijos.innerHTML = rows || `<tr><td colspan="6" class="text-center text-muted">Sin pagos fijos</td></tr>`;
}

// Ahorros
const tbodyAhorros = document.getElementById("tbodyAhorros");
const formAhorro = document.getElementById("formAhorro");
function fillMetaOptions(selectEl){
  const opts = ['<option value="">(sin meta)</option>'].concat(
    state.goals.map(g => `<option value="${g.id}">${g.nombre}</option>`)
  );
  selectEl.innerHTML = opts.join("");
}
function renderAhorros(){
  fillMetaOptions(formAhorro.metaId);
  const rows = state.savings
    .sort((a,b)=> new Date(b.fecha) - new Date(a.fecha))
    .map(a => {
      const meta = state.goals.find(g => g.id === a.metaId);
      return `<tr>
        <td data-label="Fecha">${new Date(a.fecha).toLocaleDateString()}</td>
        <td data-label="Sobre/Cuenta">${a.sobre}</td>
        <td data-label="Monto">${fmt(a.monto)}</td>
        <td data-label="Meta">${meta ? meta.nombre : "-"}</td>
        <td data-label="">
          <div class="text-end">
            <button class="btn btn-sm btn-outline-secondary me-1" onclick="editAhorro('${a.id}')"><i class="bi bi-pencil"></i></button>
            <button class="btn btn-sm btn-outline-danger" onclick="deleteAhorro('${a.id}')"><i class="bi bi-trash"></i></button>
          </div>
        </td>
      </tr>`;
    }).join("");
  tbodyAhorros.innerHTML = rows || `<tr><td colspan="5" class="text-center text-muted">Sin aportes</td></tr>`;
}

// Metas
const tbodyMetas = document.getElementById("tbodyMetas");
function renderMetas(){
  const rows = state.goals
    .sort((a,b)=> new Date(a.fecha_meta) - new Date(b.fecha_meta))
    .map(g => {
      const saved = getSavingsForGoal(g.id);
      const sugerido = suggestedMonthlyForGoal(g);
      const faltante = Math.max(0, Number(g.monto_objetivo) - saved);
      const estado = faltante <= 0 ? badge("Completada","success") :
        (sugerido > capacityToSave(prefs.period.year, prefs.period.month) ? badge("Riesgo","danger") : badge("A tiempo","soft"));
      return `<tr>
        <td data-label="Meta">${g.nombre}</td>
        <td data-label="Objetivo">${fmt(g.monto_objetivo)}</td>
        <td data-label="Ahorro actual">${fmt(saved)}</td>
        <td data-label="Fecha límite">${new Date(g.fecha_meta).toLocaleDateString()}</td>
        <td data-label="Aporte prog.">${g.aporte_programado ? fmt(g.aporte_programado) : "-"}</td>
        <td data-label="Sugerido/mes">${fmt(sugerido)}</td>
        <td data-label="Estado">${estado}</td>
        <td data-label="">
          <div class="text-end">
            <button class="btn btn-sm btn-outline-secondary me-1" onclick="editMeta('${g.id}')"><i class="bi bi-pencil"></i></button>
            <button class="btn btn-sm btn-outline-danger" onclick="deleteMeta('${g.id}')"><i class="bi bi-trash"></i></button>
          </div>
        </td>
      </tr>`;
    }).join("");
  tbodyMetas.innerHTML = rows || `<tr><td colspan="8" class="text-center text-muted">Sin metas</td></tr>`;
}

// Presupuesto
const tbodyPresu = document.getElementById("tbodyPresu");
const btnAddCategoria = document.getElementById("btnAddCategoria");
const presuTotalInput = document.getElementById("presuTotal");
const btnGuardarPresu = document.getElementById("btnGuardarPresu");

btnAddCategoria.addEventListener("click", async () => {
  const { value: name } = await Swal.fire({
    title: "Nueva categoría", input: "text", inputLabel: "Nombre", showCancelButton: true, confirmButtonText: "Agregar"
  });
  if (!name?.trim()) return;
  const key = monthKey(prefs.period.year, prefs.period.month);
  const current = state.budgets[key] || { total: 0, categories: {} };
  if (!current.categories[name]) current.categories[name] = 0;
  await setDoc(doc(colBudgets(), key), current);
});

btnGuardarPresu.addEventListener("click", async () => {
  const key = monthKey(prefs.period.year, prefs.period.month);
  const presu = state.budgets[key] || { total: 0, categories: {} };
  presu.total = Number(presuTotalInput.value || 0);
  document.querySelectorAll("[data-presu-cat]").forEach(inp => {
    const cat = inp.getAttribute("data-presu-cat");
    presu.categories[cat] = Number(inp.value || 0);
  });
  await setDoc(doc(colBudgets(), key), presu);
  Swal.fire({ icon: "success", title: "Presupuesto guardado", timer: 1200, showConfirmButton: false });
});

function renderPresupuesto(){
  const key = monthKey(prefs.period.year, prefs.period.month);
  const presu = state.budgets[key] || { total: 0, categories: {} };
  presuTotalInput.value = presu.total || "";

  const { start, end } = getMonthRange(prefs.period.year, prefs.period.month);
  const gastoPorCat = {};
  state.expenses.forEach(g => {
    if (inRange(g.fecha, start, end)) gastoPorCat[g.categoria] = (gastoPorCat[g.categoria] || 0) + Number(g.monto);
  });

  const rows = Object.keys(presu.categories).length
    ? Object.entries(presu.categories).map(([cat, asignado]) => {
        const gastado = gastoPorCat[cat] || 0;
        const estado = asignado > 0
          ? (gastado > asignado ? badge("Excedido","danger") : badge(`${((gastado/asignado)*100).toFixed(0)}%`,"soft"))
          : badge("—","soft");
        return `<tr>
          <td data-label="Categoría">${cat}</td>
          <td data-label="Asignado"><input type="number" step="0.01" min="0" class="form-control form-control-sm" value="${asignado}" data-presu-cat="${cat}" /></td>
          <td data-label="Gastado">${fmt(gastado)}</td>
          <td data-label="Estado">${estado}</td>
          <td data-label="">
            <div class="text-end">
              <button class="btn btn-sm btn-outline-danger" onclick="deleteCat('${cat}')"><i class="bi bi-trash"></i></button>
            </div>
          </td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="5" class="text-center text-muted">Aún no tienes categorías</td></tr>`;

  tbodyPresu.innerHTML = rows;
}
window.deleteCat = async (cat) => {
  const key = monthKey(prefs.period.year, prefs.period.month);
  const presu = state.budgets[key]; if (!presu?.categories?.[cat]) return;
  delete presu.categories[cat];
  await setDoc(doc(colBudgets(), key), presu);
};

/** ========= Formularios y CRUD (Firestore) ========= */
// Ingresos
const formIngreso = document.getElementById("formIngreso");
formIngreso.addEventListener("submit", async (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!formIngreso.checkValidity()) { formIngreso.classList.add("was-validated"); return; }
  const data = Object.fromEntries(new FormData(formIngreso).entries());
  const payload = {
    id: data.id || uid(),
    fecha: data.fecha, fuente: data.fuente,
    monto: Number(data.monto),
    frecuencia: data.frecuencia || "unico",
    inicio: data.inicio || "",
    notas: data.notas || ""
  };
  await setDoc(doc(colIncomes(), payload.id), payload);
  document.querySelector("#modalIngreso .btn-close").click();
  formIngreso.reset(); formIngreso.classList.remove("was-validated");
  Swal.fire({ icon: "success", title: "Ingreso guardado", timer: 1100, showConfirmButton: false });
});
window.editIngreso = (id) => {
  const i = state.incomes.find(x => x.id === id); if (!i) return;
  formIngreso.id.value = i.id; formIngreso.fecha.value = i.fecha; formIngreso.fuente.value = i.fuente;
  formIngreso.monto.value = i.monto; formIngreso.frecuencia.value = i.frecuencia;
  formIngreso.inicio.value = i.inicio || ""; formIngreso.notas.value = i.notas || "";
  new bootstrap.Modal(document.getElementById("modalIngreso")).show();
};
window.deleteIngreso = async (id) => {
  const r = await Swal.fire({ icon:"warning", title:"Eliminar ingreso", showCancelButton:true, confirmButtonText:"Eliminar", cancelButtonText:"Cancelar" });
  if (r.isConfirmed) await deleteDoc(doc(colIncomes(), id));
};

// Gastos
const formGasto = document.getElementById("formGasto");
formGasto.addEventListener("submit", async (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!formGasto.checkValidity()) { formGasto.classList.add("was-validated"); return; }
  const data = Object.fromEntries(new FormData(formGasto).entries());
  const payload = {
    id: data.id || uid(),
    fecha: data.fecha, categoria: data.categoria, tipo: data.tipo,
    monto: Number(data.monto), etiqueta: data.etiqueta || "", notas: data.notas || ""
  };
  await setDoc(doc(colExpenses(), payload.id), payload);
  document.querySelector("#modalGasto .btn-close").click();
  formGasto.reset(); formGasto.classList.remove("was-validated");
  Swal.fire({ icon: "success", title: "Gasto guardado", timer: 1100, showConfirmButton: false });
});
window.editGasto = (id) => {
  const g = state.expenses.find(x => x.id === id); if (!g) return;
  formGasto.id.value = g.id; formGasto.fecha.value = g.fecha; formGasto.categoria.value = g.categoria;
  formGasto.tipo.value = g.tipo; formGasto.monto.value = g.monto; formGasto.etiqueta.value = g.etiqueta || "";
  formGasto.notas.value = g.notas || "";
  new bootstrap.Modal(document.getElementById("modalGasto")).show();
};
window.deleteGasto = async (id) => {
  const r = await Swal.fire({ icon:"warning", title:"Eliminar gasto", showCancelButton:true, confirmButtonText:"Eliminar", cancelButtonText:"Cancelar" });
  if (r.isConfirmed) await deleteDoc(doc(colExpenses(), id));
};

// Pagos fijos
const formFijo = document.getElementById("formFijo");
formFijo.addEventListener("submit", async (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!formFijo.checkValidity()) { formFijo.classList.add("was-validated"); return; }
  const data = Object.fromEntries(new FormData(formFijo).entries());
  const payload = {
    id: data.id || uid(),
    concepto: data.concepto, monto: Number(data.monto),
    periodicidad: data.periodicidad, proxima_fecha: data.proxima_fecha,
    metodo_pago: data.metodo_pago || "", notas: data.notas || ""
  };
  await setDoc(doc(colFixed(), payload.id), payload);
  document.querySelector("#modalFijo .btn-close").click();
  formFijo.reset(); formFijo.classList.remove("was-validated");
  Swal.fire({ icon: "success", title: "Pago fijo guardado", timer: 1100, showConfirmButton: false });
});
window.editFijo = (id) => {
  const p = state.fixedPayments.find(x => x.id === id); if (!p) return;
  formFijo.id.value = p.id; formFijo.concepto.value = p.concepto; formFijo.monto.value = p.monto;
  formFijo.periodicidad.value = p.periodicidad; formFijo.proxima_fecha.value = p.proxima_fecha;
  formFijo.metodo_pago.value = p.metodo_pago || ""; formFijo.notas.value = p.notas || "";
  new bootstrap.Modal(document.getElementById("modalFijo")).show();
};
window.deleteFijo = async (id) => {
  const r = await Swal.fire({ icon:"warning", title:"Eliminar pago fijo", showCancelButton:true, confirmButtonText:"Eliminar", cancelButtonText:"Cancelar" });
  if (r.isConfirmed) await deleteDoc(doc(colFixed(), id));
};
window.markFijoPaid = async (id) => {
  const p = state.fixedPayments.find(x => x.id === id); if (!p) return;
  const hoyIso = new Date().toISOString().slice(0,10);
  // Registrar gasto del día
  const g = {
    id: uid(), fecha: hoyIso, categoria: "Servicios", tipo: "fijo",
    monto: Number(p.monto), etiqueta: p.concepto, notas: `Pago fijo ${p.concepto} (${p.periodicidad})`
  };
  await setDoc(doc(colExpenses(), g.id), g);
  // Avanzar fecha
  const updated = { ...p, proxima_fecha: advanceDate(p.proxima_fecha, p.periodicidad) };
  await setDoc(doc(colFixed(), p.id), updated);
  Swal.fire({ icon: "success", title: "Pago registrado", timer: 1100, showConfirmButton: false });
};

// Ahorros
formAhorro.addEventListener("submit", async (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!formAhorro.checkValidity()) { formAhorro.classList.add("was-validated"); return; }
  const data = Object.fromEntries(new FormData(formAhorro).entries());
  const payload = {
    id: data.id || uid(),
    fecha: data.fecha, sobre: data.sobre, monto: Number(data.monto),
    metaId: data.metaId || "", notas: data.notas || ""
  };
  await setDoc(doc(colSavings(), payload.id), payload);
  document.querySelector("#modalAhorro .btn-close").click();
  formAhorro.reset(); formAhorro.classList.remove("was-validated");
  Swal.fire({ icon: "success", title: "Aporte registrado", timer: 1100, showConfirmButton: false });
});
window.editAhorro = (id) => {
  const a = state.savings.find(x => x.id === id); if (!a) return;
  formAhorro.id.value = a.id; formAhorro.fecha.value = a.fecha; formAhorro.sobre.value = a.sobre;
  formAhorro.monto.value = a.monto; formAhorro.metaId.value = a.metaId || ""; formAhorro.notas.value = a.notas || "";
  new bootstrap.Modal(document.getElementById("modalAhorro")).show();
};
window.deleteAhorro = async (id) => {
  const r = await Swal.fire({ icon:"warning", title:"Eliminar aporte", showCancelButton:true, confirmButtonText:"Eliminar", cancelButtonText:"Cancelar" });
  if (r.isConfirmed) await deleteDoc(doc(colSavings(), id));
};

// Metas
const formMeta = document.getElementById("formMeta");
formMeta.addEventListener("submit", async (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!formMeta.checkValidity()) { formMeta.classList.add("was-validated"); return; }
  const data = Object.fromEntries(new FormData(formMeta).entries());
  const payload = {
    id: data.id || uid(),
    nombre: data.nombre,
    monto_objetivo: Number(data.monto_objetivo),
    fecha_meta: data.fecha_meta,
    prioridad: data.prioridad || "media",
    aporte_programado: Number(data.aporte_programado || 0),
    notas: data.notas || ""
  };
  await setDoc(doc(colGoals(), payload.id), payload);
  document.querySelector("#modalMeta .btn-close").click();
  formMeta.reset(); formMeta.classList.remove("was-validated");
  Swal.fire({ icon: "success", title: "Meta guardada", timer: 1100, showConfirmButton: false });
});
window.editMeta = (id) => {
  const g = state.goals.find(x => x.id === id); if (!g) return;
  formMeta.id.value = g.id; formMeta.nombre.value = g.nombre;
  formMeta.monto_objetivo.value = g.monto_objetivo; formMeta.fecha_meta.value = g.fecha_meta;
  formMeta.prioridad.value = g.prioridad || "media"; formMeta.aporte_programado.value = g.aporte_programado || "";
  formMeta.notas.value = g.notas || "";
  new bootstrap.Modal(document.getElementById("modalMeta")).show();
};
window.deleteMeta = async (id) => {
  const r = await Swal.fire({ icon:"warning", title:"Eliminar meta", showCancelButton:true, confirmButtonText:"Eliminar", cancelButtonText:"Cancelar" });
  if (r.isConfirmed) {
    await deleteDoc(doc(colGoals(), id));
    // quitar metaId en ahorros que la referencien (se conserva el aporte)
    const affected = state.savings.filter(s => s.metaId === id);
    for (const a of affected) { await setDoc(doc(colSavings(), a.id), { ...a, metaId: "" }); }
  }
};

/** ========= Realtime listeners (Firestore -> UI) ========= */
function setupRealtime(){
  onSnapshot(colIncomes(), snap => {
    state.incomes = snap.docs.map(d => d.data());
    renderIngresos(); renderDashboard();
  });
  onSnapshot(colExpenses(), snap => {
    state.expenses = snap.docs.map(d => d.data());
    renderGastos(); renderDashboard(); renderPresupuesto();
  });
  onSnapshot(colFixed(), snap => {
    state.fixedPayments = snap.docs.map(d => d.data());
    renderFijos(); renderDashboard();
  });
  onSnapshot(colSavings(), snap => {
    state.savings = snap.docs.map(d => d.data());
    renderAhorros(); renderMetas(); renderDashboard();
  });
  onSnapshot(colGoals(), snap => {
    state.goals = snap.docs.map(d => d.data());
    renderMetas(); renderAhorros(); renderDashboard();
  });
  onSnapshot(colBudgets(), snap => {
    // Todos los meses, guardados por docId = 'YYYY-MM'
    state.budgets = Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));
    renderPresupuesto(); renderDashboard();
  });
}

/** ========= Refresh global ========= */
function refreshAll(){
  renderDashboard();
  renderIngresos();
  renderGastos();
  renderFijos();
  renderAhorros();
  renderMetas();
  renderPresupuesto();
}

/** ========= Init ========= */
(function init(){
  buildPeriodSelectors();
  setupRealtime();
  refreshAll();
})();
