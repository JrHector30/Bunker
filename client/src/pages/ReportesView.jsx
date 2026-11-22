import React, { useMemo, useState, useEffect, useCallback } from "react";
import {
  Calendar,
  ChevronDown,
  FileDown,
  FolderOpen,
  Inbox,
  X,
  Check,
  Minus,
  Clock,
  Receipt,
  Users,
  ChefHat,
  ArrowUpRight,
  AlertCircle,
  Trash2,
} from "lucide-react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { format } from "date-fns";
import { DropdownRangeDatePicker } from "../components/DropdownRangeDatePicker";
import { formatCurrency, formatNumber } from "../utils/formatters";
import { useNotification } from "../context/NotificationContext";
import { useConfirmation } from "../context/ConfirmationContext";
import { getActiveRestaurantName } from "../utils/tenant";

const WAITER_BAR_COLORS = [
  "bg-sky-500",
  "bg-blue-600",
  "bg-indigo-500",
  "bg-cyan-500",
];

const COOK_COLORS = [
  "#F26522",
  "#EF4444",
  "#F59E0B",
  "#10B981",
  "#6366F1",
  "#EC4899",
  "#8B5CF6",
  "#14B8A6",
];

function formatDateDisplay(iso) {
  if (!iso) return "";
  const parts = String(iso).split("-");
  if (parts.length < 3) return iso;
  const [y, m, d] = parts;
  return `${d}-${m}-${y}`;
}

export default function ReportesView({
  sessions: initialSessions,
  onNotify,
  onExportPdf,
}) {
  const { showToast } = useNotification();
  const { showConfirmation } = useConfirmation();

  // State
  const [date, setDate] = useState(new Date());
  const [sessions, setSessions] = useState([]);
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [requiresSelection, setRequiresSelection] = useState(false);
  const [arqueoInfo, setArqueoInfo] = useState(null);
  const [rawComandas, setRawComandas] = useState([]);
  const [movimientosInsumo, setMovimientosInsumo] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Filters & Tabs
  const [dayRangeFilter, setDayRangeFilter] = useState("TODO");
  const [activeTab, setActiveTab] = useState("mozos");
  const [expandedChefs, setExpandedChefs] = useState({});
  const [expandedWaiters, setExpandedWaiters] = useState({});
  const [expandedComandas, setExpandedComandas] = useState({});

  const notifyUser = useCallback(
    (msg, type = "info") => {
      if (onNotify) {
        onNotify(msg);
      } else {
        showToast(msg, type);
      }
    },
    [onNotify, showToast]
  );

  const dateQueryStr = useMemo(() => {
    if (!date) return format(new Date(), "yyyy-MM-dd");
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }, [date]);

  const dateDisplayStr = useMemo(() => {
    if (!date) return format(new Date(), "dd-MM-yyyy");
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${d}-${m}-${y}`;
  }, [date]);

  // Fetch stats for specific arqueo
  const fetchArqueoStats = useCallback((arqueoId, showLoading = true) => {
    if (showLoading) setLoading(true);
    fetch(`/api/staff/stats?arqueoId=${arqueoId}&_t=${Date.now()}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Error de servidor (Status: ${res.status})`);
        const contentType = res.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          throw new TypeError("Respuesta de servidor no es JSON válido");
        }
        return res.json();
      })
      .then((data) => {
        setError(null);
        if (data.arqueo) {
          setArqueoInfo(data.arqueo);
          setRawComandas(data.comandas || []);
          setMovimientosInsumo(data.movimientosInsumo || []);
        } else {
          setArqueoInfo(null);
          setRawComandas([]);
          setMovimientosInsumo([]);
        }
      })
      .catch((err) => {
        console.error("Error al obtener estadísticas del arqueo:", err);
        setError(err.message || "Error al conectar con el servidor");
      })
      .finally(() => {
        if (showLoading) setLoading(false);
      });
  }, []);

  // Fetch sessions for the selected date
  useEffect(() => {
    if (initialSessions && initialSessions.length > 0) {
      setSessions(initialSessions);
      return;
    }

    setSessions([]);
    setSelectedSessionId(null);
    setRequiresSelection(false);
    setArqueoInfo(null);
    setRawComandas([]);
    setDayRangeFilter("TODO");
    setError(null);

    setLoading(true);
    fetch(`/api/staff/stats/sessions?date=${dateQueryStr}&_t=${Date.now()}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Error de servidor (Status: ${res.status})`);
        const contentType = res.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          throw new TypeError("Respuesta de servidor no es JSON válido");
        }
        return res.json();
      })
      .then((data) => {
        setError(null);
        setSessions(data || []);
        if (!data || data.length === 0) {
          setRequiresSelection(false);
          setLoading(false);
        } else if (data.length === 1) {
          setRequiresSelection(false);
          setSelectedSessionId(data[0].id);
          fetchArqueoStats(data[0].id, true);
        } else {
          setRequiresSelection(true);
          setLoading(false);
        }
      })
      .catch((err) => {
        console.error("Error cargando sesiones de caja:", err);
        setError(err.message || "Error al conectar con el servidor");
        setLoading(false);
      });
  }, [dateQueryStr, initialSessions, fetchArqueoStats]);

  // Polling if session is open
  useEffect(() => {
    if (!selectedSessionId) return;

    let interval = null;
    const currentArqueo = sessions.find((s) => s.id === selectedSessionId);
    if (currentArqueo && currentArqueo.estado === "abierto") {
      interval = setInterval(() => {
        fetchArqueoStats(selectedSessionId, false);
      }, 20000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [selectedSessionId, sessions, fetchArqueoStats]);

  // Range of days in arqueo
  const rangeDays = useMemo(() => {
    if (!arqueoInfo) return [];
    const days = [];
    const start = new Date(arqueoInfo.fechaInicio);
    const end = arqueoInfo.fechaFin ? new Date(arqueoInfo.fechaFin) : new Date();

    const currentDate = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    const endDate = new Date(end.getFullYear(), end.getMonth(), end.getDate());

    let safety = 0;
    while (currentDate <= endDate && safety < 100) {
      const y = currentDate.getFullYear();
      const m = String(currentDate.getMonth() + 1).padStart(2, "0");
      const d = String(currentDate.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      if (!days.includes(key)) days.push(key);
      currentDate.setDate(currentDate.getDate() + 1);
      safety++;
    }
    return days;
  }, [arqueoInfo]);

  // Available days for filter
  const availableDays = useMemo(() => {
    if (rangeDays.length > 0) return rangeDays;
    const setOfDays = new Set();
    rawComandas.forEach((c) => {
      if (c.fecha) {
        const d = new Date(c.fecha);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const dt = String(d.getDate()).padStart(2, "0");
        setOfDays.add(`${y}-${m}-${dt}`);
      }
    });
    return Array.from(setOfDays).sort();
  }, [rangeDays, rawComandas]);

  // Active consolidated session data
  const activeSession = useMemo(() => {
    if (!arqueoInfo) return null;

    const numero = arqueoInfo.numeroSesion != null ? arqueoInfo.numeroSesion : arqueoInfo.id;
    const startStr = format(new Date(arqueoInfo.fechaInicio), "HH:mm");
    const endStr = arqueoInfo.fechaFin ? format(new Date(arqueoInfo.fechaFin), "HH:mm") : "Activa";
    const horario = `${startStr} - ${endStr}`;
    const matchedSess = sessions.find((s) => s.id === arqueoInfo.id);
    const responsable = matchedSess?.usuario?.nombre || arqueoInfo.usuario?.nombre || "Hector";
    const estado = arqueoInfo.estado === "abierto" ? "Abierta" : "Cerrada";

    // Ventas Diarias
    const dailyMap = {};
    rangeDays.forEach((dayStr) => {
      const parts = dayStr.split("-");
      dailyMap[dayStr] = {
        label: `${parts[2]}/${parts[1]}`,
        dateStr: dayStr,
        monto: 0,
      };
    });

    rawComandas.forEach((c) => {
      const cDate = new Date(c.fecha);
      const y = cDate.getFullYear();
      const m = String(cDate.getMonth() + 1).padStart(2, "0");
      const d = String(cDate.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      if (dailyMap[key]) {
        dailyMap[key].monto += c.total || 0;
      } else {
        dailyMap[key] = {
          label: `${d}/${m}`,
          dateStr: key,
          monto: c.total || 0,
        };
      }
    });

    const ventasDiarias = Object.values(dailyMap).map((item) => ({
      ...item,
      monto: parseFloat(item.monto.toFixed(2)),
    }));

    // Target comandas filtered by dayRangeFilter
    const targetComandas =
      dayRangeFilter === "TODO"
        ? rawComandas
        : rawComandas.filter((c) => {
            const cDate = new Date(c.fecha);
            const y = cDate.getFullYear();
            const m = String(cDate.getMonth() + 1).padStart(2, "0");
            const d = String(cDate.getDate()).padStart(2, "0");
            return `${y}-${m}-${d}` === dayRangeFilter;
          });

    const ventaTotal = targetComandas.reduce((sum, c) => sum + (c.total || 0), 0);
    const pedidosAtendidos = targetComandas.length;

    // Ventas por mozo
    const waitersMap = {};
    targetComandas.forEach((c) => {
      const uName = c.usuarioNombre || (c.usuarioRol === "admin" ? "Administrador" : "Sin mozo asignado");
      if (!waitersMap[uName]) {
        waitersMap[uName] = { mozo: uName, pedidos: 0, total: 0 };
      }
      waitersMap[uName].pedidos += 1;
      waitersMap[uName].total += c.total || 0;
    });
    const ventasPorMozo = Object.values(waitersMap).map((w) => ({
      ...w,
      total: parseFloat(w.total.toFixed(2)),
    }));

    // Platos por cocinero
    const cooksMap = {};
    targetComandas.forEach((c) => {
      const uName = c.usuarioNombre || "Sin mozo asignado";
      (c.detalles || []).forEach((d) => {
        if (
          d.cocineroId &&
          (!d.estado ||
            d.estado.toLowerCase() === "listo" ||
            d.estado.toLowerCase() === "entregado" ||
            d.estado.toLowerCase() === "entregada")
        ) {
          const cid = d.cocineroId;
          const cName = d.cocineroNombre || "Cocinero";
          if (!cooksMap[cid]) {
            cooksMap[cid] = {
              id: cid,
              cocinero: cName,
              platos: 0,
              totalTimeMs: 0,
              countTime: 0,
              itemsDetalle: [],
            };
          }
          cooksMap[cid].platos += d.cantidad || 1;

          const prepTime =
            d.fechaPreparacion && d.fechaListo
              ? Math.max(0, (new Date(d.fechaListo) - new Date(d.fechaPreparacion)) / 60000)
              : 0;

          const readyTimeStr = d.fechaListo
            ? new Date(d.fechaListo).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" })
            : "N/A";

          cooksMap[cid].itemsDetalle.push({
            plato: d.descripcion,
            cantidad: d.cantidad || 1,
            comanda: `#${c.numeroComanda || c.id}`,
            mesa: c.mesaNum ? `Mesa ${c.mesaNum}` : "Sin mesa",
            mozo: uName,
            tiempo: prepTime > 0 ? `${prepTime.toFixed(1)} min` : "-",
            horaListo: readyTimeStr,
          });

          if (d.fechaPreparacion && d.fechaListo) {
            const diff = new Date(d.fechaListo) - new Date(d.fechaPreparacion);
            if (diff > 0) {
              cooksMap[cid].totalTimeMs += diff;
              cooksMap[cid].countTime++;
            }
          }
        }
      });
    });

    const totalCookDishes = Object.values(cooksMap).reduce((acc, c) => acc + c.platos, 0);
    const platosPorCocinero = Object.values(cooksMap).map((c, idx) => {
      const pct = totalCookDishes > 0 ? Math.round((c.platos / totalCookDishes) * 100) : 0;
      const avg = c.countTime > 0 ? c.totalTimeMs / c.countTime / 60000 : 0;
      return {
        id: c.id,
        cocinero: c.cocinero,
        platos: c.platos,
        porcentaje: pct,
        tiempoPromMin: parseFloat(avg.toFixed(2)),
        color: COOK_COLORS[idx % COOK_COLORS.length],
        itemsDetalle: c.itemsDetalle,
      };
    });

    // Auditoría de comandas
    const comandas = targetComandas.map((c) => {
      const cDate = new Date(c.fecha);
      const y = cDate.getFullYear();
      const m = String(cDate.getMonth() + 1).padStart(2, "0");
      const d = String(cDate.getDate()).padStart(2, "0");
      const diaIso = `${y}-${m}-${d}`;
      const fechaHora = `${cDate.toLocaleDateString("es-PE")} ${cDate.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" })}`;
      const horaCorta = cDate.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });

      const items = (c.detalles || []).map((det, idx) => {
        let kardexStatus = "No afecta inventario";
        if (det.recetaCount > 0) {
          if (c.estado && c.estado !== "cerrada") {
            kardexStatus = "Pendiente de cobro";
          } else {
            const hasMovement = movimientosInsumo.some(
              (k) => k.motivo && (k.motivo.includes(`Comanda ID: ${c.id}`) || k.motivo.includes(`Comanda #${c.id}`))
            );
            kardexStatus = hasMovement ? "Stock descontado" : "Stock verificado";
          }
        } else {
          kardexStatus = "Sin receta configurada";
        }

        return {
          id: `ci-${c.id}-${idx}`,
          cantidad: det.cantidad || 1,
          nombre: det.descripcion,
          precio: det.precio || 0,
          cocinero: det.cocineroId ? det.cocineroNombre : "No aplica / No enviado a cocina",
          kardexStatus,
          estado: det.estado || "entregado",
          subtotal: (det.precio || 0) * (det.cantidad || 1),
        };
      });

      return {
        id: String(c.id),
        numero: c.numeroComanda || c.id,
        mesa: c.mesaNum,
        fechaHora,
        horaCorta,
        diaIso,
        mozo: c.usuarioNombre || (c.usuarioRol === "admin" ? "Administrador" : "Sin mozo asignado"),
        total: c.total || 0,
        items,
      };
    });

    return {
      id: arqueoInfo.id,
      numero,
      fechaIso: dateQueryStr,
      horario,
      estado,
      responsable,
      ventaTotal: parseFloat(ventaTotal.toFixed(2)),
      pedidosAtendidos,
      ventasDiarias,
      ventasPorMozo,
      platosPorCocinero,
      comandas,
    };
  }, [arqueoInfo, sessions, rangeDays, rawComandas, dayRangeFilter, movimientosInsumo, dateQueryStr]);

  // Handle Date changes
  const handleDateChange = (nextDate) => {
    if (!nextDate) return;
    setDate(new Date(nextDate));
    setSelectedSessionId(null);
    setRequiresSelection(false);
    setDayRangeFilter("TODO");
  };

  const handleClear = () => {
    setDate(new Date());
    setSelectedSessionId(null);
    setRequiresSelection(false);
    setDayRangeFilter("TODO");
  };

  // Visible Comandas for current filter
  const visibleComandas = useMemo(() => {
    if (!activeSession) return [];
    if (dayRangeFilter === "TODO") return activeSession.comandas;
    return activeSession.comandas.filter((c) => c.diaIso === dayRangeFilter);
  }, [activeSession, dayRangeFilter]);

  // Grouped comandas by mozo
  const filteredWaiterGroups = useMemo(() => {
    if (!activeSession) return [];
    const map = new Map();
    for (const cmd of visibleComandas) {
      const existing = map.get(cmd.mozo);
      if (existing) {
        existing.total += cmd.total;
        existing.comandas.push(cmd);
      } else {
        map.set(cmd.mozo, { mozo: cmd.mozo, total: cmd.total, comandas: [cmd] });
      }
    }
    return Array.from(map.values());
  }, [activeSession, visibleComandas]);

  // Calculation helpers
  const maxDailySale = useMemo(() => {
    if (!activeSession || activeSession.ventasDiarias.length === 0) return 120;
    return Math.max(120, ...activeSession.ventasDiarias.map((d) => d.monto));
  }, [activeSession]);

  const maxWaiterSale = useMemo(() => {
    if (!activeSession || activeSession.ventasPorMozo.length === 0) return 140;
    return Math.max(1, ...activeSession.ventasPorMozo.map((w) => w.total));
  }, [activeSession]);

  const totalDishesPrepared = useMemo(() => {
    if (!activeSession) return 0;
    return activeSession.platosPorCocinero.reduce((acc, c) => acc + c.platos, 0);
  }, [activeSession]);

  const avgTicket = useMemo(() => {
    if (!activeSession || activeSession.pedidosAtendidos === 0) return 0;
    return activeSession.ventaTotal / activeSession.pedidosAtendidos;
  }, [activeSession]);

  const avgPrepTime = useMemo(() => {
    if (!activeSession || activeSession.platosPorCocinero.length === 0) return 0;
    const sum = activeSession.platosPorCocinero.reduce((acc, c) => acc + c.tiempoPromMin, 0);
    return sum / activeSession.platosPorCocinero.length;
  }, [activeSession]);

  // Export PDF Handler
  const handleExportPdfClick = () => {
    if (!activeSession || !arqueoInfo) return;

    if (onExportPdf) {
      onExportPdf(activeSession);
      notifyUser(
        `Reporte PDF de Arqueo #${activeSession.numero} (${formatDateDisplay(activeSession.fechaIso)}) generado.`,
        "success"
      );
      return;
    }

    // Generate real PDF with jsPDF and autoTable
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const restName = getActiveRestaurantName();
    const rangeLabel = arqueoInfo.fechaFin
      ? `${format(new Date(arqueoInfo.fechaInicio), "dd/MM/yy HH:mm")} a ${format(new Date(arqueoInfo.fechaFin), "dd/MM/yy HH:mm")}`
      : `${format(new Date(arqueoInfo.fechaInicio), "dd/MM/yy HH:mm")} a Abierta`;
    const sesionNum = activeSession.numero;

    // Header banner
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, 210, 36, "F");

    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(18);
    doc.text(restName.toUpperCase(), 14, 15);

    doc.setFontSize(10);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(148, 163, 184);
    doc.text("REPORTE INTEGRAL DE RENDIMIENTO & AUDITORÍA DE VENTAS", 14, 22);
    doc.text(
      `Arqueo N° ${sesionNum} (${activeSession.estado.toUpperCase()})  •  Período: ${rangeLabel}`,
      14,
      29
    );

    // KPIs cards
    const startY = 44;
    const cardWidth = 43;
    const cardHeight = 18;
    const kpis = [
      { label: "VENTAS TOTALES", val: `S/. ${formatCurrency(activeSession.ventaTotal)}`, color: [16, 185, 129] },
      { label: "COMANDAS COBRADAS", val: `${formatNumber(activeSession.pedidosAtendidos)}`, color: [14, 165, 233] },
      { label: "PLATOS COCINA", val: `${formatNumber(totalDishesPrepared)}`, color: [168, 85, 247] },
      { label: "FILTRO FECHA", val: dayRangeFilter === "TODO" ? "Todo el rango" : dayRangeFilter, color: [245, 158, 11] },
    ];

    kpis.forEach((kpi, idx) => {
      const x = 14 + idx * (cardWidth + 3);
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(x, startY, cardWidth, cardHeight, 2, 2, "FD");

      doc.setFontSize(7);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(100, 116, 139);
      doc.text(kpi.label, x + 3, startY + 5);

      doc.setFontSize(10);
      doc.setTextColor(kpi.color[0], kpi.color[1], kpi.color[2]);
      doc.text(kpi.val, x + 3, startY + 13);
    });

    let currentY = 68;

    // Table 1: Mozos
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("1. Rendimiento del Personal de Salón (Mozos)", 14, currentY);

    const waiterRows = activeSession.ventasPorMozo.map((w) => {
      const avg = w.pedidos > 0 ? (w.total / w.pedidos) : 0;
      return [w.mozo, `${formatNumber(w.pedidos)}`, `S/. ${formatCurrency(avg)}`, `S/. ${formatCurrency(w.total)}`];
    });

    autoTable(doc, {
      startY: currentY + 4,
      head: [["Nombre del Mozo", "Comandas Atendidas", "Ticket Promedio", "Venta Total Cobrada"]],
      body: waiterRows.length > 0 ? waiterRows : [["Sin datos de mozos", "-", "-", "0.00"]],
      theme: "striped",
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold", fontSize: 9 },
      bodyStyles: { fontSize: 8.5, textColor: 50 },
      margin: { left: 14, right: 14 },
    });

    currentY = doc.lastAutoTable.finalY + 10;

    // Table 2: Cocina
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("2. Eficiencia y Despacho en Cocina", 14, currentY);

    const cookRows = activeSession.platosPorCocinero.map((c) => [
      c.cocinero,
      `${formatNumber(c.platos)}`,
      `${c.porcentaje}%`,
      c.tiempoPromMin > 0 ? `${c.tiempoPromMin.toFixed(2)} min` : "Sin tiempo",
    ]);

    autoTable(doc, {
      startY: currentY + 4,
      head: [["Cocinero", "Platos Despachados", "% Participación", "Tiempo Promedio de Prep."]],
      body: cookRows.length > 0 ? cookRows : [["Sin datos de cocina", "-", "-", "-"]],
      theme: "striped",
      headStyles: { fillColor: [249, 115, 22], textColor: 255, fontStyle: "bold", fontSize: 9 },
      bodyStyles: { fontSize: 8.5, textColor: 50 },
      margin: { left: 14, right: 14 },
    });

    currentY = doc.lastAutoTable.finalY + 10;

    // Table 3: Auditoría
    if (currentY > 230) {
      doc.addPage();
      currentY = 20;
    }

    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("3. Auditoría Detallada de Comandas del Arqueo", 14, currentY);

    const auditoriaRows = [];
    visibleComandas.forEach((cmd) => {
      (cmd.items || []).forEach((item) => {
        auditoriaRows.push([
          `#${cmd.numero}`,
          `Mesa ${cmd.mesa}`,
          cmd.mozo,
          cmd.horaCorta,
          `${item.cantidad}× ${item.nombre}`,
          item.cocinero,
          item.kardexStatus,
          `S/. ${formatCurrency(item.subtotal)}`,
        ]);
      });
    });

    autoTable(doc, {
      startY: currentY + 4,
      head: [["Comanda", "Mesa", "Mozo", "Hora", "Producto", "Cocinero", "Kardex", "Subtotal"]],
      body: auditoriaRows.length > 0 ? auditoriaRows : [["Sin comandas auditadas", "-", "-", "-", "-", "-", "-", "0.00"]],
      theme: "grid",
      headStyles: { fillColor: [16, 185, 129], textColor: 255, fontStyle: "bold", fontSize: 8.5 },
      bodyStyles: { fontSize: 7.5, textColor: 50 },
      margin: { left: 14, right: 14 },
    });

    // Page numbers
    const totalPages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Página ${i} de ${totalPages}  •  ${restName}  •  Generado el ${new Date().toLocaleString("es-PE")}`,
        14,
        290
      );
    }

    const safeName = restName.replace(/[^a-zA-Z0-9]/g, "_");
    doc.save(`${safeName}_Reporte_Arqueo_${sesionNum}.pdf`);

    notifyUser(
      `Reporte PDF de Arqueo #${sesionNum} (${dateDisplayStr}) descargado exitosamente.`,
      "success"
    );
  };

  // Danger delete action for day
  const handleCleanDay = async () => {
    if (!arqueoInfo) return;
    const arqueoLabel = `Arqueo N° ${arqueoInfo.numeroSesion != null ? arqueoInfo.numeroSesion : arqueoInfo.id}`;
    if (
      !(await showConfirmation(
        `⚠ PELIGRO:\n\n¿Estás seguro de ELIMINAR PERMANENTEMENTE todas las ventas y registros asociados a la sesión de caja del día ${dateDisplayStr} (${arqueoLabel})?\n\nEsta acción NO se puede deshacer.`,
        { type: "danger" }
      ))
    )
      return;

    try {
      const res = await fetch(`/api/staff/stats/daily?date=${dateQueryStr}`, { method: "DELETE" });
      const data = await res.json();
      if (res.ok) {
        notifyUser(data.message || "Ventas eliminadas correctamente", "error");
        setDate(new Date());
      } else {
        notifyUser("Error: " + data.error, "error");
      }
    } catch {
      notifyUser("Error de conexión al eliminar datos", "error");
    }
  };

  const detailTabs = activeSession
    ? [
        { id: "mozos", label: "Mozos", count: activeSession.ventasPorMozo.length },
        { id: "cocina", label: "Cocina", count: activeSession.platosPorCocinero.length },
        { id: "por-mozo", label: "Comandas por mozo", count: filteredWaiterGroups.length },
        { id: "auditoria", label: "Auditoría", count: visibleComandas.length },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 pb-5 border-0 border-b border-solid border-neutral-200/80 dark:border-neutral-800">
        <div className="min-w-0">
          <h1 className="m-0 text-[22px] sm:text-[26px] font-semibold text-neutral-950 dark:text-white tracking-tight leading-tight">
            Reportes
          </h1>
          {activeSession ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              <span className="font-medium text-neutral-800 dark:text-neutral-200">
                Arqueo #{activeSession.numero}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeSession.estado}</span>
              <span aria-hidden="true">·</span>
              <span>{activeSession.horario}</span>
              <span aria-hidden="true">·</span>
              <span>Responsable: {activeSession.responsable}</span>
            </div>
          ) : (
            <p className="mt-1.5 mb-0 text-xs text-neutral-500 dark:text-neutral-400">
              Ventas por arqueo, rendimiento de mozos, cocina y auditoría de comandas.
            </p>
          )}
        </div>

        {/* Barra de controles con DropdownRangeDatePicker propio */}
        <div className="flex flex-wrap items-center gap-2 shrink-0 relative z-30">
          {sessions.length > 1 && (
            <div className="relative flex-1 sm:flex-initial min-w-[215px]">
              <select
                value={selectedSessionId ?? ""}
                onChange={(e) => {
                  const val = e.target.value ? parseInt(e.target.value) : null;
                  setSelectedSessionId(val);
                  if (val) {
                    setRequiresSelection(false);
                    fetchArqueoStats(val, true);
                  } else {
                    setArqueoInfo(null);
                    setRequiresSelection(true);
                  }
                }}
                aria-label="Seleccionar sesión de caja"
                className="w-full h-9 pl-3 pr-8 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium text-neutral-800 dark:text-neutral-200 appearance-none cursor-pointer hover:border-neutral-300 dark:hover:border-neutral-700 focus:outline-none focus:border-neutral-900 dark:focus:border-neutral-200 transition-colors"
              >
                {!activeSession && <option value="">Seleccionar arqueo...</option>}
                {sessions.map((s) => {
                  const num = s.numeroSesion != null ? s.numeroSesion : s.id;
                  const startStr = format(new Date(s.fechaInicio), "HH:mm");
                  const endStr = s.fechaFin ? format(new Date(s.fechaFin), "HH:mm") : "Activa";
                  const userName = s.usuario?.nombre || "Hector";
                  return (
                    <option key={s.id} value={s.id}>
                      Arqueo #{num} ({startStr} - {endStr}) · {userName}
                    </option>
                  );
                })}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-neutral-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          )}

          {/* Date Picker propio del sistema */}
          <div className="relative flex-1 sm:flex-initial min-w-[180px]">
            <DropdownRangeDatePicker
              mode="single"
              value={date}
              onChange={(selectedDate) => {
                if (selectedDate) {
                  setDate(selectedDate);
                  setSelectedSessionId(null);
                  setFilteredDay("TODO");
                  setDayRangeFilter("TODO");
                }
              }}
              placeholder="Seleccionar Fecha"
              triggerClassName="!h-9 !rounded-lg text-xs font-medium !border-neutral-200 dark:!border-neutral-800 !bg-white dark:!bg-neutral-950 text-neutral-800 dark:text-neutral-200"
            />
          </div>

          <button
            type="button"
            onClick={handleClear}
            title="Restablecer a hoy"
            aria-label="Restablecer fecha"
            className="w-9 h-9 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-50 dark:hover:bg-neutral-900 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>

          {activeSession && (
            <>
              <button
                type="button"
                onClick={handleExportPdfClick}
                className="h-9 px-3.5 rounded-lg border-0 bg-neutral-950 dark:bg-white hover:bg-neutral-800 dark:hover:bg-neutral-200 text-white dark:text-neutral-950 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap transition-colors"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>Exportar PDF</span>
              </button>

              <button
                type="button"
                onClick={handleCleanDay}
                title="Eliminar registros de este arqueo"
                aria-label="Eliminar registros"
                className="w-9 h-9 rounded-lg border border-solid border-rose-200 dark:border-rose-900/50 bg-white dark:bg-neutral-950 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Loading state */}
      {loading && (
        <div className="flex justify-center py-16">
          <div className="border-3 border-neutral-200 border-t-neutral-800 dark:border-neutral-800 dark:border-t-white rounded-full w-8 h-8 animate-spin" />
        </div>
      )}

      {/* Error state */}
      {!loading && error && (
        <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-rose-200 dark:border-rose-900/40 p-8 text-center max-w-lg mx-auto">
          <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-500 flex items-center justify-center mx-auto mb-3">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h3 className="text-base font-semibold text-neutral-950 dark:text-white">Error de conexión</h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1 mb-4">{error}</p>
          <button
            type="button"
            onClick={() => (selectedSessionId ? fetchArqueoStats(selectedSessionId, true) : setDate(new Date(date)))}
            className="h-8 px-3 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-900 cursor-pointer"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* ESTADO 1: Sin sesión de caja */}
      {!loading && !error && sessions.length === 0 && (
        <section className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 px-6 py-14 sm:py-20 text-center">
          <div className="w-11 h-11 rounded-xl border border-solid border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-500 dark:text-neutral-400 flex items-center justify-center mx-auto">
            <Inbox className="w-5 h-5 stroke-[1.75]" />
          </div>
          <h2 className="mt-4 mb-0 text-base font-semibold text-neutral-950 dark:text-white">
            No hay sesión de caja registrada
          </h2>
          <p className="mt-1.5 mb-0 text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            No se encontró apertura de caja para el {dateDisplayStr}. Selecciona otra fecha o consulta un arqueo reciente.
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleClear}
              className="h-9 px-3.5 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-neutral-50 dark:hover:bg-neutral-900 text-xs font-medium text-neutral-700 dark:text-neutral-200 cursor-pointer whitespace-nowrap transition-colors"
            >
              Ir a Hoy ({formatDateDisplay(format(new Date(), "yyyy-MM-dd"))})
            </button>
          </div>
        </section>
      )}

      {/* ESTADO 2: Múltiples sesiones detectadas */}
      {!loading && !error && (sessions.length > 1 && (!activeSession || requiresSelection)) && (
        <section className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-6 sm:p-10">
          <div className="max-w-lg">
            <div className="w-10 h-10 rounded-xl border border-solid border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 flex items-center justify-center">
              <FolderOpen className="w-5 h-5 stroke-[1.75]" />
            </div>
            <h2 className="mt-4 mb-0 text-base font-semibold text-neutral-950 dark:text-white">
              Múltiples sesiones detectadas
            </h2>
            <p className="mt-1 mb-0 text-xs sm:text-sm text-neutral-500 dark:text-neutral-400">
              Se abrieron {sessions.length} arqueos de caja el {dateDisplayStr}. Elige una sesión para inspeccionar su detalle.
            </p>
          </div>

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {sessions.map((sess) => {
              const num = sess.numeroSesion != null ? sess.numeroSesion : sess.id;
              const startStr = format(new Date(sess.fechaInicio), "HH:mm");
              const endStr = sess.fechaFin ? format(new Date(sess.fechaFin), "HH:mm") : "Activa";
              const userName = sess.usuario?.nombre || "Hector";
              return (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => {
                    setRequiresSelection(false);
                    setSelectedSessionId(sess.id);
                    fetchArqueoStats(sess.id, true);
                  }}
                  className="group rounded-xl border border-solid border-neutral-200/90 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/40 hover:bg-white dark:hover:bg-neutral-900 hover:border-neutral-900 dark:hover:border-neutral-300 p-4 text-left transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-neutral-950 dark:text-white tabular-nums">
                      Arqueo #{num}
                    </span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400 group-hover:text-neutral-950 dark:group-hover:text-white transition-colors" />
                  </div>
                  <p className="mt-2 mb-0 text-lg font-semibold text-neutral-900 dark:text-neutral-100 tabular-nums">
                    {sess.totalVentas != null
                      ? `S/. ${formatCurrency(sess.totalVentas)}`
                      : sess.estado === "abierto"
                      ? "En curso"
                      : "Cerrada"}
                  </p>
                  <div className="mt-2.5 pt-2.5 border-0 border-t border-solid border-neutral-200/70 dark:border-neutral-800 flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400 tabular-nums">
                    <span>
                      {startStr} - {endStr}
                    </span>
                    <span>{userName}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* ESTADO 3: Reporte Completo (cuando se selecciona una Caja) */}
      {!loading && !error && activeSession && (
        <div className="space-y-6">
          {/* Franja unificada de 4 KPIs */}
          <section
            aria-label="Indicadores principales del arqueo"
            className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x-0 sm:divide-x divide-neutral-200/80 dark:divide-neutral-800"
          >
            <div className="p-5">
              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span>Venta total</span>
                <Receipt className="w-3.5 h-3.5 text-neutral-400" />
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                S/. {formatCurrency(activeSession.ventaTotal)}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                Cobrado en arqueo #{activeSession.numero}
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span>Pedidos atendidos</span>
                <Users className="w-3.5 h-3.5 text-neutral-400" />
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                {formatNumber(activeSession.pedidosAtendidos)}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                Comandas finalizadas
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span>Ticket promedio</span>
                <span className="text-[11px] font-mono text-neutral-400">AVG</span>
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                S/. {formatCurrency(avgTicket)}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                Por comanda cobrada
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span>Producción cocina</span>
                <Clock className="w-3.5 h-3.5 text-neutral-400" />
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                {formatNumber(totalDishesPrepared)}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500 tabular-nums">
                Promedio {avgPrepTime.toFixed(2)} min / plato
              </p>
            </div>
          </section>

          {/* 3 Gráficos Estadísticos (con color) */}
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Gráfico 1: Ventas Diarias */}
            <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-5 flex flex-col justify-between">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="m-0 text-sm font-semibold text-neutral-950 dark:text-white">
                  Ventas diarias
                </h2>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span>S/. por jornada</span>
                </span>
              </div>

              <div className="mt-5 relative h-40 flex items-end justify-around gap-3 px-1">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex flex-col justify-between"
                >
                  <div className="border-0 border-b border-dashed border-neutral-200/70 dark:border-neutral-800/80" />
                  <div className="border-0 border-b border-dashed border-neutral-200/70 dark:border-neutral-800/80" />
                  <div className="border-0 border-b border-solid border-neutral-200 dark:border-neutral-800" />
                </div>

                {activeSession.ventasDiarias.length === 0 ? (
                  <div className="relative z-10 w-full text-center text-xs text-neutral-400 my-auto">
                    Sin ventas registradas
                  </div>
                ) : (
                  activeSession.ventasDiarias.map((d) => {
                    const pct =
                      d.monto > 0
                        ? Math.max(8, Math.round((d.monto / maxDailySale) * 100))
                        : 0;
                    const isSelected = dayRangeFilter === d.dateStr;
                    return (
                      <div
                        key={d.label}
                        onClick={() => {
                          if (d.dateStr) {
                            setDayRangeFilter((prev) => (prev === d.dateStr ? "TODO" : d.dateStr));
                          }
                        }}
                        className="relative z-10 flex-1 flex flex-col items-center justify-end h-full group cursor-pointer"
                        title={`${d.label}: S/. ${formatCurrency(d.monto)}`}
                      >
                        {d.monto > 0 && (
                          <span className="text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums mb-1.5 opacity-90 group-hover:opacity-100 transition-opacity">
                            {formatNumber(d.monto)}
                          </span>
                        )}
                        <div
                          style={{ height: d.monto > 0 ? `${pct}%` : "2px" }}
                          className={`w-full max-w-[26px] rounded-t-sm transition-colors ${
                            isSelected
                              ? "bg-neutral-950 dark:bg-white"
                              : d.monto > 0
                              ? "bg-emerald-500 group-hover:bg-emerald-600"
                              : "bg-neutral-200 dark:bg-neutral-800"
                          }`}
                        />
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex justify-around gap-1 pt-2.5 text-[11px] text-neutral-400 tabular-nums">
                {activeSession.ventasDiarias.map((d) => (
                  <span key={d.label}>{d.label}</span>
                ))}
              </div>
            </div>

            {/* Gráfico 2: Ventas por Mozo */}
            <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-5 flex flex-col justify-between">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="m-0 text-sm font-semibold text-neutral-950 dark:text-white">
                  Ventas por mozo
                </h2>
                <span className="text-[11px] text-neutral-400 tabular-nums">
                  {activeSession.ventasPorMozo.length} activos
                </span>
              </div>

              <div className="mt-5 flex-1 flex flex-col justify-center space-y-4">
                {activeSession.ventasPorMozo.length === 0 ? (
                  <div className="py-6 text-center text-xs text-neutral-400">
                    Sin ventas de mozo registradas
                  </div>
                ) : (
                  activeSession.ventasPorMozo.map((w, idx) => {
                    const pct = Math.max(8, Math.round((w.total / maxWaiterSale) * 100));
                    return (
                      <div key={w.mozo} className="space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="font-medium text-neutral-900 dark:text-neutral-100 truncate">
                            {w.mozo}
                            <span className="ml-1.5 text-[11px] font-normal text-neutral-400 tabular-nums">
                              · {formatNumber(w.pedidos)} {w.pedidos === 1 ? "pedido" : "pedidos"}
                            </span>
                          </span>
                          <span className="font-semibold text-neutral-950 dark:text-white tabular-nums shrink-0">
                            S/. {formatCurrency(w.total)}
                          </span>
                        </div>
                        <div className="h-2.5 w-full rounded-full bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
                          <div
                            style={{ width: `${pct}%` }}
                            className={`h-full rounded-full transition-all duration-300 ${
                              WAITER_BAR_COLORS[idx % WAITER_BAR_COLORS.length]
                            }`}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-4 pt-3 border-0 border-t border-solid border-neutral-100 dark:border-neutral-900 flex items-center justify-between text-[11px] text-neutral-400 tabular-nums">
                <span>Participación total</span>
                <span>100%</span>
              </div>
            </div>

            {/* Gráfico 3: Platos por Cocinero */}
            <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-5 flex flex-col justify-between">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="m-0 text-sm font-semibold text-neutral-950 dark:text-white">
                  Platos por cocinero
                </h2>
                <span className="text-[11px] text-neutral-400 tabular-nums">
                  {totalDishesPrepared} totales
                </span>
              </div>

              <div className="my-4 flex items-center justify-center gap-6">
                <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
                  <svg
                    viewBox="0 0 120 120"
                    className="w-full h-full -rotate-90"
                    aria-label="Distribución de platos por cocinero"
                  >
                    {activeSession.platosPorCocinero.length === 0 || totalDishesPrepared === 0 ? (
                      <circle
                        cx="60"
                        cy="60"
                        r={46}
                        fill="transparent"
                        stroke="currentColor"
                        className="text-neutral-200 dark:text-neutral-800"
                        strokeWidth="12"
                      />
                    ) : (
                      (() => {
                        let cumulative = 0;
                        const r = 46;
                        const c = 2 * Math.PI * r;
                        return activeSession.platosPorCocinero.map((chef) => {
                          const dash = (chef.porcentaje / 100) * c;
                          const offset = -cumulative;
                          cumulative += dash;
                          return (
                            <circle
                              key={chef.cocinero}
                              cx="60"
                              cy="60"
                              r={r}
                              fill="transparent"
                              stroke={chef.color}
                              strokeWidth="12"
                              strokeDasharray={`${Math.max(0, dash - 2)} ${c}`}
                              strokeDashoffset={offset}
                            />
                          );
                        });
                      })()
                    )}
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <span className="text-xl font-semibold text-neutral-950 dark:text-white tabular-nums leading-none">
                      {totalDishesPrepared}
                    </span>
                    <span className="mt-1 text-[10px] text-neutral-400">platos</span>
                  </div>
                </div>

                <div className="flex-1 min-w-0 space-y-2.5">
                  {activeSession.platosPorCocinero.length === 0 ? (
                    <div className="text-xs text-neutral-400">Sin datos de cocina</div>
                  ) : (
                    activeSession.platosPorCocinero.map((chef) => (
                      <div
                        key={chef.cocinero}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            style={{ backgroundColor: chef.color }}
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                          />
                          <span className="text-neutral-700 dark:text-neutral-300 truncate">
                            {chef.cocinero}
                          </span>
                        </div>
                        <span className="text-neutral-950 dark:text-white font-medium tabular-nums shrink-0">
                          {chef.porcentaje}%
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="pt-3 border-0 border-t border-solid border-neutral-100 dark:border-neutral-900 flex items-center justify-between text-[11px] text-neutral-400 tabular-nums">
                <span>Tiempo prom. general</span>
                <span>{avgPrepTime.toFixed(2)} min</span>
              </div>
            </div>
          </section>

          {/* Panel Unificado de Detalle por Pestañas */}
          <section className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 overflow-hidden">
            {/* Toolbar: Pestañas + Filtro de Día */}
            <div className="px-4 sm:px-5 py-3 border-0 border-b border-solid border-neutral-200/80 dark:border-neutral-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div
                role="tablist"
                aria-label="Secciones de detalle del reporte"
                className="inline-flex items-center gap-1 p-1 rounded-lg bg-neutral-100/80 dark:bg-neutral-900 overflow-x-auto max-w-full"
              >
                {detailTabs.map((tab) => {
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTab(tab.id)}
                      className={`px-3 py-1.5 rounded-md border-0 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                        active
                          ? "bg-white dark:bg-neutral-800 text-neutral-950 dark:text-white shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                          : "bg-transparent text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200"
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`text-[11px] tabular-nums ${
                          active
                            ? "text-neutral-500 dark:text-neutral-400"
                            : "text-neutral-400 dark:text-neutral-500"
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] text-neutral-400 whitespace-nowrap hidden sm:inline">
                  Día de caja:
                </span>
                <div className="relative w-full sm:w-52">
                  <select
                    value={dayRangeFilter}
                    onChange={(e) => setDayRangeFilter(e.target.value)}
                    aria-label="Filtrar reporte por día de caja"
                    className="w-full h-8 pl-2.5 pr-7 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium text-neutral-700 dark:text-neutral-200 appearance-none cursor-pointer focus:outline-none focus:border-neutral-900 dark:focus:border-neutral-300"
                  >
                    <option value="TODO">Rango completo</option>
                    {availableDays.map((day) => (
                      <option key={day} value={day}>
                        {formatDateDisplay(day).replace(/-/g, "/")}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-neutral-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>
            </div>

            {/* TAB 1: Mozos */}
            {activeTab === "mozos" && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-0 border-b border-solid border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/40 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                      <th className="py-2.5 px-5">Mozo</th>
                      <th className="py-2.5 px-4 text-right">Pedidos</th>
                      <th className="py-2.5 px-4 text-right">Ticket prom.</th>
                      <th className="py-2.5 px-5 text-right">Venta total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/80 text-xs sm:text-[13px]">
                    {activeSession.ventasPorMozo.length === 0 ? (
                      <tr>
                        <td colSpan="4" className="py-8 text-center text-xs text-neutral-400">
                          Sin datos de mozos registrados
                        </td>
                      </tr>
                    ) : (
                      activeSession.ventasPorMozo.map((w) => {
                        const waiterAvg = w.pedidos > 0 ? w.total / w.pedidos : 0;
                        return (
                          <tr
                            key={w.mozo}
                            className="hover:bg-neutral-50/60 dark:hover:bg-neutral-900/40 transition-colors"
                          >
                            <td className="py-3.5 px-5 font-medium text-neutral-950 dark:text-white">
                              {w.mozo}
                            </td>
                            <td className="py-3.5 px-4 text-right text-neutral-600 dark:text-neutral-300 tabular-nums">
                              {formatNumber(w.pedidos)}
                            </td>
                            <td className="py-3.5 px-4 text-right text-neutral-500 dark:text-neutral-400 tabular-nums">
                              S/. {formatCurrency(waiterAvg)}
                            </td>
                            <td className="py-3.5 px-5 text-right font-semibold text-neutral-950 dark:text-white tabular-nums">
                              S/. {formatCurrency(w.total)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* TAB 2: Cocina */}
            {activeTab === "cocina" && (
              <div className="divide-y divide-neutral-200/70 dark:divide-neutral-800/80">
                {activeSession.platosPorCocinero.length === 0 ? (
                  <div className="py-12 text-center text-xs text-neutral-400">
                    No hay platos preparados registrados para la cocina.
                  </div>
                ) : (
                  activeSession.platosPorCocinero.map((chef) => {
                    const isOpen = !!expandedChefs[chef.cocinero];
                    return (
                      <div key={chef.cocinero}>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedChefs((prev) => ({
                              ...prev,
                              [chef.cocinero]: !prev[chef.cocinero],
                            }))
                          }
                          className={`w-full px-5 py-3.5 border-0 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors ${
                            isOpen
                              ? "bg-neutral-100/75 dark:bg-neutral-900/80"
                              : "bg-transparent hover:bg-neutral-50/70 dark:hover:bg-neutral-900/40"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ChefHat className="w-4 h-4 text-neutral-500 dark:text-neutral-400 shrink-0" />
                            <span className="text-[13px] font-semibold text-neutral-950 dark:text-white truncate">
                              {chef.cocinero}
                            </span>
                            <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0">
                              · {formatNumber(chef.platos)} {chef.platos === 1 ? "plato" : "platos"}
                            </span>
                          </div>

                          <div className="flex items-center gap-3 shrink-0 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                            <span>Prom. {chef.tiempoPromMin.toFixed(2)} min</span>
                            <ChevronDown
                              className={`w-4 h-4 text-neutral-400 transition-transform duration-150 ${
                                isOpen ? "rotate-180 text-neutral-900 dark:text-white" : ""
                              }`}
                            />
                          </div>
                        </button>

                        {isOpen && (
                          <div className="border-0 border-t border-solid border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950">
                            {/* Desktop */}
                            <div className="hidden md:block overflow-x-auto">
                              <table className="w-full text-left border-collapse">
                                <thead>
                                  <tr className="border-0 border-b border-solid border-neutral-200/70 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/40 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                                    <th className="py-2 pl-11 pr-3">Comanda</th>
                                    <th className="py-2 px-3">Plato</th>
                                    <th className="py-2 px-3 text-right">Cant.</th>
                                    <th className="py-2 px-3">Mesa</th>
                                    <th className="py-2 px-3">Mozo</th>
                                    <th className="py-2 px-3 text-right">Tiempo</th>
                                    <th className="py-2 px-5 text-right">Hora listo</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60 text-xs">
                                  {chef.itemsDetalle.map((dish, idx) => (
                                    <tr
                                      key={`${dish.comanda}-${idx}`}
                                      className="hover:bg-neutral-50/60 dark:hover:bg-neutral-900/30 transition-colors"
                                    >
                                      <td className="py-2.5 pl-11 pr-3 font-mono font-semibold text-neutral-950 dark:text-white tabular-nums">
                                        {dish.comanda}
                                      </td>
                                      <td className="py-2.5 px-3 text-neutral-700 dark:text-neutral-300">
                                        {dish.plato}
                                      </td>
                                      <td className="py-2.5 px-3 text-right text-neutral-600 dark:text-neutral-300 tabular-nums">
                                        {dish.cantidad}
                                      </td>
                                      <td className="py-2.5 px-3 text-neutral-500 dark:text-neutral-400">
                                        {dish.mesa}
                                      </td>
                                      <td className="py-2.5 px-3 text-neutral-500 dark:text-neutral-400">
                                        {dish.mozo}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-medium text-neutral-900 dark:text-neutral-100 tabular-nums">
                                        {dish.tiempo}
                                      </td>
                                      <td className="py-2.5 px-5 text-right text-neutral-500 tabular-nums">
                                        {dish.horaListo}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            {/* Mobile */}
                            <div className="md:hidden divide-y divide-neutral-100 dark:divide-neutral-800/70 px-5">
                              {chef.itemsDetalle.map((dish, idx) => (
                                <div
                                  key={`${dish.comanda}-${idx}`}
                                  className="py-3 flex items-start justify-between gap-3 text-xs"
                                >
                                  <div className="min-w-0">
                                    <p className="m-0 font-mono text-[11.5px] font-semibold text-neutral-950 dark:text-white tabular-nums">
                                      Comanda {dish.comanda} · {dish.mesa}
                                    </p>
                                    <p className="mt-0.5 mb-0 text-neutral-700 dark:text-neutral-300">
                                      {dish.cantidad}× {dish.plato}
                                    </p>
                                    <p className="mt-0.5 mb-0 text-[11px] text-neutral-400">
                                      Mozo: {dish.mozo}
                                    </p>
                                  </div>
                                  <div className="text-right shrink-0 tabular-nums">
                                    <p className="m-0 font-medium text-neutral-900 dark:text-neutral-100">
                                      {dish.tiempo}
                                    </p>
                                    <p className="mt-0.5 mb-0 text-[11px] text-neutral-400">
                                      {dish.horaListo}
                                    </p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* TAB 3: Comandas por Mozo */}
            {activeTab === "por-mozo" && (
              <div className="divide-y divide-neutral-200/70 dark:divide-neutral-800/80">
                {filteredWaiterGroups.length === 0 ? (
                  <div className="py-12 text-center text-xs text-neutral-400">
                    No hay comandas registradas para el día seleccionado.
                  </div>
                ) : (
                  filteredWaiterGroups.map((grp) => {
                    const isOpen = !!expandedWaiters[grp.mozo];
                    return (
                      <div key={grp.mozo}>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedWaiters((prev) => ({
                              ...prev,
                              [grp.mozo]: !prev[grp.mozo],
                            }))
                          }
                          className={`w-full px-5 py-3.5 border-0 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors ${
                            isOpen
                              ? "bg-neutral-100/75 dark:bg-neutral-900/80"
                              : "bg-transparent hover:bg-neutral-50/70 dark:hover:bg-neutral-900/40"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Users className="w-4 h-4 text-neutral-500 dark:text-neutral-400 shrink-0" />
                            <span className="text-[13px] font-semibold text-neutral-950 dark:text-white truncate">
                              {grp.mozo}
                            </span>
                            <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0">
                              · {grp.comandas.length}{" "}
                              {grp.comandas.length === 1 ? "comanda" : "comandas"}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-[13px] font-semibold text-neutral-950 dark:text-white tabular-nums">
                              S/. {formatCurrency(grp.total)}
                            </span>
                            <ChevronDown
                              className={`w-4 h-4 text-neutral-400 transition-transform duration-150 ${
                                isOpen ? "rotate-180 text-neutral-900 dark:text-white" : ""
                              }`}
                            />
                          </div>
                        </button>

                        {isOpen && (
                          <div className="border-0 border-t border-solid border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/80 dark:bg-neutral-900/40 p-3 sm:p-4 space-y-3">
                            {grp.comandas.map((cmd) => (
                              <div
                                key={cmd.id}
                                className="rounded-lg bg-white dark:bg-neutral-950 border border-solid border-neutral-200/90 dark:border-neutral-800 overflow-hidden"
                              >
                                {/* Cabecera diferenciada de Comanda */}
                                <div className="px-4 py-2.5 bg-neutral-100/80 dark:bg-neutral-900 border-0 border-b border-solid border-neutral-200/80 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                                    <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-neutral-950 dark:text-white tabular-nums">
                                      <Receipt className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400 shrink-0" />
                                      <span>Comanda</span>
                                      <span className="font-mono font-bold tracking-tight">
                                        #{cmd.numero}
                                      </span>
                                    </span>
                                    <span aria-hidden="true" className="text-neutral-300 dark:text-neutral-700">
                                      /
                                    </span>
                                    <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300 tabular-nums">
                                      Mesa {cmd.mesa}
                                    </span>
                                    <span aria-hidden="true" className="text-neutral-300 dark:text-neutral-700">
                                      ·
                                    </span>
                                    <span className="text-[11.5px] text-neutral-500 dark:text-neutral-400 tabular-nums">
                                      {cmd.fechaHora}
                                    </span>
                                  </div>
                                  <span className="text-xs font-semibold text-neutral-950 dark:text-white tabular-nums shrink-0">
                                    Total S/. {formatCurrency(cmd.total)}
                                  </span>
                                </div>

                                {/* Tabla de Productos (Desktop) */}
                                <div className="hidden md:block overflow-x-auto">
                                  <table className="w-full text-left border-collapse">
                                    <thead>
                                      <tr className="border-0 border-b border-solid border-neutral-100 dark:border-neutral-800/80 text-[11px] font-medium text-neutral-400">
                                        <th className="py-2 pl-4 pr-3">
                                          Productos ({cmd.items.length})
                                        </th>
                                        <th className="py-2 px-3 text-right">Precio</th>
                                        <th className="py-2 px-3">Cocinero</th>
                                        <th className="py-2 px-3">Kardex</th>
                                        <th className="py-2 pl-3 pr-4 text-right">Subtotal</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60 text-xs">
                                      {cmd.items.map((item) => (
                                        <tr
                                          key={item.id}
                                          className="hover:bg-neutral-50/50 dark:hover:bg-neutral-900/30 transition-colors"
                                        >
                                          <td className="py-2.5 pl-4 pr-3 text-neutral-700 dark:text-neutral-300">
                                            <span className="font-mono font-medium text-neutral-500 dark:text-neutral-400 tabular-nums mr-2">
                                              {item.cantidad}×
                                            </span>
                                            <span>{item.nombre}</span>
                                          </td>
                                          <td className="py-2.5 px-3 text-right text-neutral-500 tabular-nums">
                                            S/. {formatCurrency(item.precio)}
                                          </td>
                                          <td className="py-2.5 px-3 text-neutral-500">{item.cocinero}</td>
                                          <td className="py-2.5 px-3">
                                            <span
                                              className={`inline-flex items-center gap-1 text-[11px] ${
                                                item.kardexStatus === "Stock verificado" ||
                                                item.kardexStatus === "Stock descontado"
                                                  ? "text-neutral-800 dark:text-neutral-200 font-medium"
                                                  : "text-neutral-400"
                                              }`}
                                            >
                                              {item.kardexStatus === "Stock verificado" ||
                                              item.kardexStatus === "Stock descontado" ? (
                                                <Check className="w-3 h-3 text-emerald-500" />
                                              ) : (
                                                <Minus className="w-3 h-3" />
                                              )}
                                              <span>{item.kardexStatus}</span>
                                            </span>
                                          </td>
                                          <td className="py-2.5 pl-3 pr-4 text-right font-medium text-neutral-800 dark:text-neutral-200 tabular-nums">
                                            S/. {formatCurrency(item.subtotal)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>

                                {/* Filas de Productos (Mobile) */}
                                <div className="md:hidden divide-y divide-neutral-100 dark:divide-neutral-800/70 px-4">
                                  {cmd.items.map((item) => (
                                    <div
                                      key={item.id}
                                      className="py-2.5 flex items-start justify-between gap-2 text-xs"
                                    >
                                      <div className="min-w-0">
                                        <p className="m-0 text-neutral-800 dark:text-neutral-200">
                                          <span className="font-mono font-medium text-neutral-500 mr-1.5 tabular-nums">
                                            {item.cantidad}×
                                          </span>
                                          {item.nombre}
                                        </p>
                                        <p className="mt-0.5 mb-0 text-[11px] text-neutral-400">
                                          {item.cocinero} · {item.kardexStatus}
                                        </p>
                                      </div>
                                      <span className="font-medium text-neutral-800 dark:text-neutral-200 tabular-nums shrink-0">
                                        S/. {formatCurrency(item.subtotal)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* TAB 4: Auditoría */}
            {activeTab === "auditoria" && (
              <div className="divide-y divide-neutral-200/70 dark:divide-neutral-800/80">
                {visibleComandas.length === 0 ? (
                  <div className="py-12 text-center text-xs text-neutral-400">
                    No hay comandas registradas para el filtro actual.
                  </div>
                ) : (
                  visibleComandas.map((cmd) => {
                    const isOpen = !!expandedComandas[cmd.id];
                    return (
                      <div key={cmd.id}>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedComandas((prev) => ({
                              ...prev,
                              [cmd.id]: !prev[cmd.id],
                            }))
                          }
                          className={`w-full px-5 py-3.5 border-0 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors ${
                            isOpen
                              ? "bg-neutral-100/85 dark:bg-neutral-900"
                              : "bg-transparent hover:bg-neutral-50/70 dark:hover:bg-neutral-900/40"
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                            <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-neutral-950 dark:text-white tabular-nums">
                              <Receipt className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400 shrink-0" />
                              <span>Comanda</span>
                              <span className="font-mono font-bold tracking-tight">
                                #{cmd.numero}
                              </span>
                            </span>
                            <span aria-hidden="true" className="text-neutral-300 dark:text-neutral-700">
                              /
                            </span>
                            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300 tabular-nums">
                              Mesa {cmd.mesa}
                            </span>
                            <span aria-hidden="true" className="text-neutral-300 dark:text-neutral-700">
                              ·
                            </span>
                            <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                              {cmd.horaCorta} · {cmd.mozo}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-[13px] font-semibold text-neutral-950 dark:text-white tabular-nums">
                              S/. {formatCurrency(cmd.total)}
                            </span>
                            <ChevronDown
                              className={`w-4 h-4 text-neutral-400 transition-transform duration-150 ${
                                isOpen ? "rotate-180 text-neutral-900 dark:text-white" : ""
                              }`}
                            />
                          </div>
                        </button>

                        {isOpen && (
                          <div className="border-0 border-t border-solid border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950">
                            {/* Desktop */}
                            <div className="hidden md:block overflow-x-auto">
                              <table className="w-full text-left border-collapse">
                                <thead>
                                  <tr className="border-0 border-b border-solid border-neutral-100 dark:border-neutral-800/80 bg-neutral-50/60 dark:bg-neutral-900/30 text-[11px] font-medium text-neutral-400">
                                    <th className="py-2 pl-11 pr-3">
                                      Productos ({cmd.items.length})
                                    </th>
                                    <th className="py-2 px-3">Cocinero</th>
                                    <th className="py-2 px-3">Kardex</th>
                                    <th className="py-2 px-3">Estado</th>
                                    <th className="py-2 px-5 text-right">Subtotal</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60 text-xs">
                                  {cmd.items.map((item) => (
                                    <tr
                                      key={item.id}
                                      className="hover:bg-neutral-50/50 dark:hover:bg-neutral-900/30 transition-colors"
                                    >
                                      <td className="py-2.5 pl-11 pr-3 text-neutral-700 dark:text-neutral-300">
                                        <span className="font-mono font-medium text-neutral-500 dark:text-neutral-400 tabular-nums mr-2">
                                          {item.cantidad}×
                                        </span>
                                        <span>{item.nombre}</span>
                                      </td>
                                      <td className="py-2.5 px-3 text-neutral-500">{item.cocinero}</td>
                                      <td className="py-2.5 px-3 text-neutral-500">{item.kardexStatus}</td>
                                      <td className="py-2.5 px-3">
                                        <span className="inline-flex items-center gap-1 text-neutral-800 dark:text-neutral-200 capitalize font-medium">
                                          <Check className="w-3 h-3 text-emerald-500" />
                                          {item.estado}
                                        </span>
                                      </td>
                                      <td className="py-2.5 px-5 text-right font-medium text-neutral-800 dark:text-neutral-200 tabular-nums">
                                        S/. {formatCurrency(item.subtotal)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            {/* Mobile */}
                            <div className="md:hidden divide-y divide-neutral-100 dark:divide-neutral-800/70 pl-9 pr-5">
                              {cmd.items.map((item) => (
                                <div
                                  key={item.id}
                                  className="py-3 flex items-start justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0">
                                    <p className="m-0 text-neutral-800 dark:text-neutral-200">
                                      <span className="font-mono font-medium text-neutral-500 mr-1.5 tabular-nums">
                                        {item.cantidad}×
                                      </span>
                                      {item.nombre}
                                    </p>
                                    <p className="mt-0.5 mb-0 text-[11px] text-neutral-400">
                                      {item.cocinero} · {item.kardexStatus}
                                    </p>
                                    <p className="mt-1 mb-0 inline-flex items-center gap-1 text-[11px] font-medium text-neutral-700 dark:text-neutral-300 capitalize">
                                      <Check className="w-3 h-3 text-emerald-500" />
                                      {item.estado}
                                    </p>
                                  </div>
                                  <span className="font-medium text-neutral-800 dark:text-neutral-200 tabular-nums shrink-0">
                                    S/. {formatCurrency(item.subtotal)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
