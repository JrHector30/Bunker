import React, { useMemo, useState, useEffect, useCallback } from "react";
import {
  Calendar,
  ChevronDown,
  FileDown,
  FolderOpen,
  Inbox,
  Check,
  Minus,
  Clock,
  Receipt,
  Users,
  ChefHat,
  ArrowUpRight,
  AlertCircle,
  HelpCircle,
} from "lucide-react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { format } from "date-fns";
import { DropdownRangeDatePicker } from "../components/DropdownRangeDatePicker";
import { useNotification } from "../context/NotificationContext";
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

  // Date Range state (mode="range", default to today)
  const [dateRange, setDateRange] = useState(() => {
    const today = new Date();
    return { from: today, to: today };
  });

  // Sessions and Active Arqueo state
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

  // Formatting date range query parameters
  const startDateStr = useMemo(() => {
    if (!dateRange?.from) return format(new Date(), "yyyy-MM-dd");
    return format(dateRange.from, "yyyy-MM-dd");
  }, [dateRange]);

  const endDateStr = useMemo(() => {
    if (!dateRange?.from) return format(new Date(), "yyyy-MM-dd");
    return dateRange.to ? format(dateRange.to, "yyyy-MM-dd") : format(dateRange.from, "yyyy-MM-dd");
  }, [dateRange]);

  const dateRangeDisplayStr = useMemo(() => {
    if (!dateRange?.from) return format(new Date(), "dd-MM-yyyy");
    const start = format(dateRange.from, "dd-MM-yyyy");
    if (dateRange.to && dateRange.to.getTime() !== dateRange.from.getTime()) {
      const end = format(dateRange.to, "dd-MM-yyyy");
      return `${start} a ${end}`;
    }
    return start;
  }, [dateRange]);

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

  // Fetch cashier sessions (arqueos) for the selected date range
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
    fetch(
      `/api/staff/stats/sessions?startDate=${startDateStr}&endDate=${endDateStr}&_t=${Date.now()}`
    )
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
  }, [startDateStr, endDateStr, initialSessions, fetchArqueoStats]);

  // Polling if current session is open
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

  // Available days for filter inside the active session
  const availableDays = useMemo(() => {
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

    if (arqueoInfo?.fechaInicio) {
      const dStart = new Date(arqueoInfo.fechaInicio);
      const yS = dStart.getFullYear();
      const mS = String(dStart.getMonth() + 1).padStart(2, "0");
      const dtS = String(dStart.getDate()).padStart(2, "0");
      setOfDays.add(`${yS}-${mS}-${dtS}`);
    }

    return Array.from(setOfDays).sort();
  }, [rawComandas, arqueoInfo]);

  // Active consolidated session data
  const activeSession = useMemo(() => {
    if (!arqueoInfo) return null;

    const numero = arqueoInfo.numeroSesion != null ? arqueoInfo.numeroSesion : arqueoInfo.id;
    const startStr = format(new Date(arqueoInfo.fechaInicio), "dd/MM HH:mm");
    const endStr = arqueoInfo.fechaFin
      ? format(new Date(arqueoInfo.fechaFin), "dd/MM HH:mm")
      : "Activa";
    const horario = `${startStr} - ${endStr}`;
    const matchedSess = sessions.find((s) => s.id === arqueoInfo.id);
    const responsable = matchedSess?.usuario?.nombre || arqueoInfo.usuario?.nombre || "Hector";
    const estado = arqueoInfo.estado === "abierto" ? "Abierta" : "Cerrada";

    // Ventas Diarias: Build cleanly only for days with sales or active session dates
    const dailyMap = {};
    rawComandas.forEach((c) => {
      const cDate = new Date(c.fecha);
      const y = cDate.getFullYear();
      const m = String(cDate.getMonth() + 1).padStart(2, "0");
      const d = String(cDate.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      if (!dailyMap[key]) {
        dailyMap[key] = {
          label: `${d}/${m}`,
          dateStr: key,
          monto: 0,
        };
      }
      dailyMap[key].monto += c.total || 0;
    });

    // If no comandas exist, add opening day
    if (Object.keys(dailyMap).length === 0 && arqueoInfo?.fechaInicio) {
      const dStart = new Date(arqueoInfo.fechaInicio);
      const yS = dStart.getFullYear();
      const mS = String(dStart.getMonth() + 1).padStart(2, "0");
      const dtS = String(dStart.getDate()).padStart(2, "0");
      const key = `${yS}-${mS}-${dtS}`;
      dailyMap[key] = {
        label: `${dtS}/${mS}`,
        dateStr: key,
        monto: 0,
      };
    }

    // Sort chronologically and format
    const ventasDiarias = Object.values(dailyMap)
      .sort((a, b) => a.dateStr.localeCompare(b.dateStr))
      .map((item) => ({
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
      const uName =
        c.usuarioNombre || (c.usuarioRol === "admin" ? "Administrador" : "Sin mozo asignado");
      if (!waitersMap[uName]) {
        waitersMap[uName] = { mozo: uName, pedidos: 0, propinas: 0, total: 0 };
      }
      waitersMap[uName].pedidos += 1;
      waitersMap[uName].propinas += parseFloat(c.propina || 0);
      waitersMap[uName].total += c.total || 0;
    });
    const ventasPorMozo = Object.values(waitersMap).map((w) => ({
      ...w,
      propinas: parseFloat(w.propinas.toFixed(2)),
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
              (k) =>
                k.motivo &&
                (k.motivo.includes(`Comanda ID: ${c.id}`) || k.motivo.includes(`Comanda #${c.id}`))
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
      fechaIso: startDateStr,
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
  }, [
    arqueoInfo,
    sessions,
    rawComandas,
    dayRangeFilter,
    movimientosInsumo,
    startDateStr,
  ]);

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
        `Reporte PDF de Arqueo #${activeSession.numero} (${dateRangeDisplayStr}) generado.`,
        "success"
      );
      return;
    }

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
      { label: "VENTAS TOTALES", val: `S/. ${activeSession.ventaTotal.toFixed(2)}`, color: [16, 185, 129] },
      { label: "COMANDAS COBRADAS", val: `${activeSession.pedidosAtendidos}`, color: [14, 165, 233] },
      { label: "PLATOS COCINA", val: `${totalDishesPrepared}`, color: [168, 85, 247] },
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

    // Table 1: Mozos (centered)
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("1. Rendimiento del Personal de Salón (Mozos)", 14, currentY);

    const waiterRows = activeSession.ventasPorMozo.map((w) => {
      const avg = w.pedidos > 0 ? (w.total / w.pedidos).toFixed(2) : "0.00";
      return [w.mozo, `${w.pedidos}`, `S/. ${avg}`, `S/. ${(w.propinas || 0).toFixed(2)}`, `S/. ${w.total.toFixed(2)}`];
    });

    autoTable(doc, {
      startY: currentY + 4,
      head: [["Nombre del Mozo", "Comandas Atendidas", "Ticket Promedio", "Propinas", "Venta Total Cobrada"]],
      body: waiterRows.length > 0 ? waiterRows : [["Sin datos de mozos", "-", "-", "0.00", "0.00"]],
      theme: "striped",
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold", fontSize: 9, halign: "center" },
      bodyStyles: { fontSize: 8.5, textColor: 50, halign: "center" },
      margin: { left: 14, right: 14 },
    });

    currentY = doc.lastAutoTable.finalY + 10;

    // Table 2: Cocina (centered)
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(30, 41, 59);
    doc.text("2. Eficiencia y Despacho en Cocina", 14, currentY);

    const cookRows = activeSession.platosPorCocinero.map((c) => [
      c.cocinero,
      `${c.platos}`,
      `${c.porcentaje}%`,
      c.tiempoPromMin > 0 ? `${c.tiempoPromMin.toFixed(2)} min` : "Sin tiempo",
    ]);

    autoTable(doc, {
      startY: currentY + 4,
      head: [["Cocinero", "Platos Despachados", "% Participación", "Tiempo Promedio de Prep."]],
      body: cookRows.length > 0 ? cookRows : [["Sin datos de cocina", "-", "-", "-"]],
      theme: "striped",
      headStyles: { fillColor: [249, 115, 22], textColor: 255, fontStyle: "bold", fontSize: 9, halign: "center" },
      bodyStyles: { fontSize: 8.5, textColor: 50, halign: "center" },
      margin: { left: 14, right: 14 },
    });

    currentY = doc.lastAutoTable.finalY + 10;

    // Table 3: Auditoría (centered)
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
          `S/. ${item.subtotal.toFixed(2)}`,
        ]);
      });
    });

    autoTable(doc, {
      startY: currentY + 4,
      head: [["Comanda", "Mesa", "Mozo", "Hora", "Producto", "Cocinero", "Kardex", "Subtotal"]],
      body: auditoriaRows.length > 0 ? auditoriaRows : [["Sin comandas auditadas", "-", "-", "-", "-", "-", "-", "0.00"]],
      theme: "grid",
      headStyles: { fillColor: [16, 185, 129], textColor: 255, fontStyle: "bold", fontSize: 8.5, halign: "center" },
      bodyStyles: { fontSize: 7.5, textColor: 50, halign: "center" },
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
      `Reporte PDF de Arqueo #${sesionNum} (${dateRangeDisplayStr}) descargado exitosamente.`,
      "success"
    );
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
              <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                Arqueo #{activeSession.numero}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={`font-medium ${
                  activeSession.estado === "Abierta"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-neutral-600 dark:text-neutral-400"
                }`}
              >
                {activeSession.estado}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeSession.horario}</span>
              <span aria-hidden="true">·</span>
              <span>Responsable: {activeSession.responsable}</span>
            </div>
          ) : (
            <p className="mt-1.5 mb-0 text-xs text-neutral-500 dark:text-neutral-400">
              Ventas por rango de caja, rendimiento de mozos, cocina y auditoría de comandas.
            </p>
          )}
        </div>

        {/* Barra de controles: Selector de Arqueo + DropdownRangeDatePicker en modo range */}
        <div className="flex flex-wrap items-center gap-2 shrink-0 relative z-30">
          {sessions.length > 1 && (
            <div className="relative flex-1 sm:flex-initial min-w-[220px]">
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
                  const startStr = format(new Date(s.fechaInicio), "dd/MM HH:mm");
                  const user = s.usuario?.nombre || "Hector";
                  const totalStr = s.totalVentas != null ? `S/. ${s.totalVentas.toFixed(2)}` : "";
                  return (
                    <option key={s.id} value={s.id}>
                      Arqueo #{num} ({startStr}) {totalStr ? `· ${totalStr}` : ""} · {user}
                    </option>
                  );
                })}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-neutral-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          )}

          {/* Date Picker en modo RANGO (exactamente como en Caja) */}
          <div className="relative flex-1 sm:flex-initial min-w-[210px]">
            <DropdownRangeDatePicker
              mode="range"
              value={dateRange}
              onChange={(range) => {
                setDateRange(range);
                setSelectedSessionId(null);
                setDayRangeFilter("TODO");
              }}
              placeholder="Filtrar por Fecha"
              triggerClassName="!h-9 !rounded-lg text-xs font-medium !border-neutral-200 dark:!border-neutral-800 !bg-white dark:!bg-neutral-950 text-neutral-800 dark:text-neutral-200"
            />
          </div>

          {activeSession && (
            <button
              type="button"
              onClick={handleExportPdfClick}
              className="h-9 px-3.5 rounded-lg border-0 bg-neutral-950 dark:bg-white hover:bg-neutral-800 dark:hover:bg-neutral-200 text-white dark:text-neutral-950 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap transition-colors"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Exportar PDF</span>
            </button>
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
            onClick={() =>
              selectedSessionId
                ? fetchArqueoStats(selectedSessionId, true)
                : setDateRange({ from: new Date(), to: new Date() })
            }
            className="h-8 px-3 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-900 cursor-pointer"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* ESTADO 1: Sin sesiones de caja en el rango */}
      {!loading && !error && sessions.length === 0 && (
        <section className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 px-6 py-14 sm:py-20 text-center">
          <div className="w-11 h-11 rounded-xl border border-solid border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-500 dark:text-neutral-400 flex items-center justify-center mx-auto">
            <Inbox className="w-5 h-5 stroke-[1.75]" />
          </div>
          <h2 className="mt-4 mb-0 text-base font-semibold text-neutral-950 dark:text-white">
            No se encontraron aperturas de caja
          </h2>
          <p className="mt-1.5 mb-0 text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            No hay arqueos registrados en el rango de fechas ({dateRangeDisplayStr}). Prueba seleccionando otro rango o vuelve al día de hoy.
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                const today = new Date();
                setDateRange({ from: today, to: today });
              }}
              className="h-9 px-3.5 rounded-lg border border-solid border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-neutral-50 dark:hover:bg-neutral-900 text-xs font-medium text-neutral-700 dark:text-neutral-200 cursor-pointer whitespace-nowrap transition-colors"
            >
              Ir al día de hoy ({format(new Date(), "dd-MM-yyyy")})
            </button>
          </div>
        </section>
      )}

      {/* ESTADO 2: Múltiples sesiones detectadas en el rango */}
      {!loading && !error && sessions.length > 1 && (!activeSession || requiresSelection) && (
        <section className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-6 sm:p-10">
          <div className="max-w-lg">
            <div className="w-10 h-10 rounded-xl border border-solid border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 flex items-center justify-center">
              <FolderOpen className="w-5 h-5 stroke-[1.75]" />
            </div>
            <h2 className="mt-4 mb-0 text-base font-semibold text-neutral-950 dark:text-white">
              Cajas aperturadas y cerradas ({sessions.length})
            </h2>
            <p className="mt-1 mb-0 text-xs sm:text-sm text-neutral-500 dark:text-neutral-400">
              Se encontraron {sessions.length} sesiones de caja en el período {dateRangeDisplayStr}. Elige una para ver su reporte detallado.
            </p>
          </div>

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {sessions.map((sess) => {
              const num = sess.numeroSesion != null ? sess.numeroSesion : sess.id;
              const startStr = format(new Date(sess.fechaInicio), "dd/MM/yy HH:mm");
              const endStr = sess.fechaFin ? format(new Date(sess.fechaFin), "dd/MM/yy HH:mm") : "Activa";
              const userName = sess.usuario?.nombre || "Hector";
              const isClosed = sess.estado === "cerrado" || sess.estado === "cerrada";

              return (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => {
                    setRequiresSelection(false);
                    setSelectedSessionId(sess.id);
                    fetchArqueoStats(sess.id, true);
                  }}
                  className="group rounded-xl border border-solid border-neutral-200/90 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/40 hover:bg-white dark:hover:bg-neutral-900 hover:border-neutral-900 dark:hover:border-neutral-300 p-4 text-left transition-all cursor-pointer flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-neutral-950 dark:text-white tabular-nums">
                        Arqueo #{num}
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                          !isClosed
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-neutral-200/80 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                        }`}
                      >
                        {!isClosed ? "Abierta" : "Cerrada"}
                      </span>
                    </div>

                    <p className="mt-2.5 mb-0 text-xl font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
                      S/. {sess.totalVentas != null ? sess.totalVentas.toFixed(2) : "0.00"}
                    </p>

                    <p className="mt-1 mb-0 text-[11px] text-neutral-400">
                      {sess.pedidosCount != null ? `${sess.pedidosCount} comandas cobradas` : "Sin comandas"}
                    </p>
                  </div>

                  <div className="mt-3 pt-2.5 border-0 border-t border-solid border-neutral-200/70 dark:border-neutral-800 flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400 tabular-nums">
                    <span className="truncate mr-2" title={`${startStr} a ${endStr}`}>
                      {startStr}
                    </span>
                    <span className="font-medium shrink-0">{userName}</span>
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
          {/* Mensaje informativo si el arqueo seleccionado no tuvo comandas */}
          {activeSession.pedidosAtendidos === 0 && (
            <div className="rounded-xl border border-solid border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-900/40 p-5 text-center">
              <div className="flex items-center justify-center gap-2 text-neutral-700 dark:text-neutral-300 font-medium text-sm">
                <HelpCircle className="w-4 h-4 text-neutral-400" />
                <span>
                  El Arqueo #{activeSession.numero} no registró ventas ni comandas cobradas durante su período ({activeSession.horario}).
                </span>
              </div>
              <p className="mt-1 mb-0 text-xs text-neutral-400">
                Puedes cambiar a otro arqueo en el selector superior o elegir un rango de fechas con mayor actividad.
              </p>
            </div>
          )}

          {/* Franja unificada de 4 KPIs */}
          <section
            aria-label="Indicadores principales del arqueo"
            className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x-0 sm:divide-x divide-neutral-200/80 dark:divide-neutral-800 text-center"
          >
            <div className="p-5">
              <div className="flex items-center justify-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                <span>Venta total</span>
                <Receipt className="w-3.5 h-3.5 text-neutral-400" />
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                S/. {activeSession.ventaTotal.toFixed(2)}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                Cobrado en arqueo #{activeSession.numero}
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                <span>Pedidos atendidos</span>
                <Users className="w-3.5 h-3.5 text-neutral-400" />
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                {activeSession.pedidosAtendidos}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                Comandas finalizadas
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                <span>Ticket promedio</span>
                <span className="text-[11px] font-mono text-neutral-400">AVG</span>
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                S/. {avgTicket.toFixed(2)}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                Por comanda cobrada
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                <span>Producción cocina</span>
                <Clock className="w-3.5 h-3.5 text-neutral-400" />
              </div>
              <p className="mt-2 mb-0 text-2xl sm:text-[28px] font-semibold tracking-tight text-neutral-950 dark:text-white tabular-nums">
                {totalDishesPrepared}
              </p>
              <p className="mt-1 mb-0 text-[11px] text-neutral-400 dark:text-neutral-500 tabular-nums">
                Promedio {avgPrepTime.toFixed(2)} min / plato
              </p>
            </div>
          </section>

          {/* 3 Gráficos Estadísticos (con color y diseño compacto sin desbordamiento) */}
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Gráfico 1: Ventas Diarias */}
            <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-5 flex flex-col justify-between overflow-hidden">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="m-0 text-sm font-semibold text-neutral-950 dark:text-white">
                  Ventas diarias
                </h2>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span>S/. por jornada</span>
                </span>
              </div>

              {/* Contenedor compacto con columna unificada (monto + barra + fecha) */}
              <div className="mt-5 relative h-44 flex items-end justify-around gap-2 px-1 overflow-x-auto min-w-0">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex flex-col justify-between pb-7"
                >
                  <div className="border-0 border-b border-dashed border-neutral-200/70 dark:border-neutral-800/80" />
                  <div className="border-0 border-b border-dashed border-neutral-200/70 dark:border-neutral-800/80" />
                  <div className="border-0 border-b border-solid border-neutral-200 dark:border-neutral-800" />
                </div>

                {activeSession.ventasDiarias.length === 0 ? (
                  <div className="relative z-10 w-full text-center text-xs text-neutral-400 my-auto pb-6">
                    Sin ventas registradas en este período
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
                        className="relative z-10 flex flex-col items-center justify-end h-full min-w-[32px] max-w-[48px] flex-1 group cursor-pointer"
                        title={`${d.label}: S/. ${d.monto.toFixed(2)}`}
                      >
                        {/* Monto arriba de la barra */}
                        <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums mb-1 opacity-90 group-hover:opacity-100 transition-opacity truncate max-w-full">
                          {d.monto > 0 ? d.monto : ""}
                        </span>

                        {/* Barra vertical */}
                        <div
                          style={{ height: d.monto > 0 ? `${pct}%` : "2px" }}
                          className={`w-full max-w-[24px] rounded-t-sm transition-colors ${
                            isSelected
                              ? "bg-neutral-950 dark:bg-white"
                              : d.monto > 0
                              ? "bg-emerald-500 group-hover:bg-emerald-600"
                              : "bg-neutral-200 dark:bg-neutral-800"
                          }`}
                        />

                        {/* Fecha exactamente debajo de su respectiva barra */}
                        <span className="mt-2 text-[10.5px] text-neutral-400 dark:text-neutral-500 tabular-nums whitespace-nowrap text-center select-none">
                          {d.label}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Gráfico 2: Ventas por Mozo */}
            <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-5 flex flex-col justify-between overflow-hidden">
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
                              · {w.pedidos} {w.pedidos === 1 ? "pedido" : "pedidos"}
                            </span>
                          </span>
                          <span className="font-semibold text-neutral-950 dark:text-white tabular-nums shrink-0">
                            S/. {w.total.toFixed(2)}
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
            <div className="rounded-xl bg-white dark:bg-neutral-950 border border-solid border-neutral-200/80 dark:border-neutral-800 p-5 flex flex-col justify-between overflow-hidden">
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
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                    <span className="text-xl font-semibold text-neutral-950 dark:text-white tabular-nums leading-none">
                      {totalDishesPrepared}
                    </span>
                    <span className="mt-1 text-[10px] text-neutral-400">platos</span>
                  </div>
                </div>

                <div className="flex-1 min-w-0 space-y-2.5">
                  {activeSession.platosPorCocinero.length === 0 ? (
                    <div className="text-xs text-neutral-400 text-center">Sin datos de cocina</div>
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

            {/* TAB 1: Mozos (Todas las columnas y contenidos centrados al medio) */}
            {activeTab === "mozos" && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-0 border-b border-solid border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/40 text-[11px] font-medium text-neutral-500 dark:text-neutral-400 !text-center">
                      <th className="py-2.5 px-4 !text-center">Mozo</th>
                      <th className="py-2.5 px-4 !text-center">Pedidos</th>
                      <th className="py-2.5 px-4 !text-center">Ticket prom.</th>
                      <th className="py-2.5 px-4 !text-center">Propinas</th>
                      <th className="py-2.5 px-4 !text-center">Venta total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/80 text-xs sm:text-[13px] !text-center">
                    {activeSession.ventasPorMozo.length === 0 ? (
                      <tr>
                        <td colSpan="5" className="py-8 !text-center text-xs text-neutral-400">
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
                            <td className="py-3.5 px-4 !text-center font-medium text-neutral-950 dark:text-white align-middle">
                              {w.mozo}
                            </td>
                            <td className="py-3.5 px-4 !text-center text-neutral-600 dark:text-neutral-300 tabular-nums align-middle">
                              {w.pedidos}
                            </td>
                            <td className="py-3.5 px-4 !text-center text-neutral-500 dark:text-neutral-400 tabular-nums align-middle">
                              S/. {waiterAvg.toFixed(2)}
                            </td>
                            <td className="py-3.5 px-4 !text-center font-medium text-amber-600 dark:text-amber-400 tabular-nums align-middle">
                              S/. {(w.propinas || 0).toFixed(2)}
                            </td>
                            <td className="py-3.5 px-4 !text-center font-semibold text-neutral-950 dark:text-white tabular-nums align-middle">
                              S/. {w.total.toFixed(2)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* TAB 2: Cocina (Todas las columnas y contenidos centrados al medio) */}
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
                              · {chef.platos} {chef.platos === 1 ? "plato" : "platos"}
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
                            {/* Desktop (Centrado) */}
                            <div className="hidden md:block overflow-x-auto">
                              <table className="w-full border-collapse">
                                <thead>
                                  <tr className="border-0 border-b border-solid border-neutral-200/70 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/40 text-[11px] font-medium text-neutral-500 dark:text-neutral-400 !text-center">
                                    <th className="py-2 px-3 !text-center">Comanda</th>
                                    <th className="py-2 px-3 !text-center">Plato</th>
                                    <th className="py-2 px-3 !text-center">Cant.</th>
                                    <th className="py-2 px-3 !text-center">Mesa</th>
                                    <th className="py-2 px-3 !text-center">Mozo</th>
                                    <th className="py-2 px-3 !text-center">Tiempo</th>
                                    <th className="py-2 px-3 !text-center">Hora listo</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60 text-xs !text-center">
                                  {chef.itemsDetalle.map((dish, idx) => (
                                    <tr
                                      key={`${dish.comanda}-${idx}`}
                                      className="hover:bg-neutral-50/60 dark:hover:bg-neutral-900/30 transition-colors"
                                    >
                                      <td className="py-2.5 px-3 !text-center font-mono font-semibold text-neutral-950 dark:text-white tabular-nums align-middle">
                                        {dish.comanda}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-700 dark:text-neutral-300 align-middle">
                                        {dish.plato}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-600 dark:text-neutral-300 tabular-nums align-middle">
                                        {dish.cantidad}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-500 dark:text-neutral-400 align-middle">
                                        {dish.mesa}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-500 dark:text-neutral-400 align-middle">
                                        {dish.mozo}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center font-medium text-neutral-900 dark:text-neutral-100 tabular-nums align-middle">
                                        {dish.tiempo}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-500 tabular-nums align-middle">
                                        {dish.horaListo}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            {/* Mobile (Centrado) */}
                            <div className="md:hidden divide-y divide-neutral-100 dark:divide-neutral-800/70 px-5">
                              {chef.itemsDetalle.map((dish, idx) => (
                                <div
                                  key={`${dish.comanda}-${idx}`}
                                  className="py-3 flex flex-col items-center justify-center text-center gap-1.5 text-xs"
                                >
                                  <p className="m-0 font-mono text-[12px] font-semibold text-neutral-950 dark:text-white tabular-nums">
                                    Comanda {dish.comanda} · {dish.mesa}
                                  </p>
                                  <p className="m-0 text-neutral-700 dark:text-neutral-300 font-medium">
                                    {dish.cantidad}× {dish.plato}
                                  </p>
                                  <p className="m-0 text-[11px] text-neutral-400">
                                    Mozo: {dish.mozo} · Tiempo: {dish.tiempo} · Listo: {dish.horaListo}
                                  </p>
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

            {/* TAB 3: Comandas por Mozo (Todas las columnas y contenidos centrados al medio) */}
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
                              S/. {grp.total.toFixed(2)}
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
                                {/* Cabecera de comanda centrada */}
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
                                    Total S/. {cmd.total.toFixed(2)}
                                  </span>
                                </div>

                                {/* Tabla de Productos (Desktop - Centrado) */}
                                <div className="hidden md:block overflow-x-auto">
                                  <table className="w-full border-collapse">
                                    <thead>
                                      <tr className="border-0 border-b border-solid border-neutral-100 dark:border-neutral-800/80 text-[11px] font-medium text-neutral-400 !text-center">
                                        <th className="py-2 px-3 !text-center">
                                          Productos ({cmd.items.length})
                                        </th>
                                        <th className="py-2 px-3 !text-center">Precio</th>
                                        <th className="py-2 px-3 !text-center">Cocinero</th>
                                        <th className="py-2 px-3 !text-center">Kardex</th>
                                        <th className="py-2 px-3 !text-center">Subtotal</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60 text-xs !text-center">
                                      {cmd.items.map((item) => (
                                        <tr
                                          key={item.id}
                                          className="hover:bg-neutral-50/50 dark:hover:bg-neutral-900/30 transition-colors"
                                        >
                                          <td className="py-2.5 px-3 !text-center text-neutral-700 dark:text-neutral-300 align-middle">
                                            <span className="font-mono font-medium text-neutral-500 dark:text-neutral-400 tabular-nums mr-1.5">
                                              {item.cantidad}×
                                            </span>
                                            <span>{item.nombre}</span>
                                          </td>
                                          <td className="py-2.5 px-3 !text-center text-neutral-500 tabular-nums align-middle">
                                            S/. {item.precio.toFixed(2)}
                                          </td>
                                          <td className="py-2.5 px-3 !text-center text-neutral-500 align-middle">
                                            {item.cocinero}
                                          </td>
                                          <td className="py-2.5 px-3 !text-center align-middle">
                                            <span
                                              className={`inline-flex items-center justify-center gap-1 text-[11px] ${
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
                                          <td className="py-2.5 px-3 !text-center font-medium text-neutral-800 dark:text-neutral-200 tabular-nums align-middle">
                                            S/. {item.subtotal.toFixed(2)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>

                                {/* Filas de Productos (Mobile - Centrado) */}
                                <div className="md:hidden divide-y divide-neutral-100 dark:divide-neutral-800/70 px-4">
                                  {cmd.items.map((item) => (
                                    <div
                                      key={item.id}
                                      className="py-2.5 flex flex-col items-center justify-center text-center gap-1 text-xs"
                                    >
                                      <p className="m-0 text-neutral-800 dark:text-neutral-200">
                                        <span className="font-mono font-medium text-neutral-500 mr-1.5 tabular-nums">
                                          {item.cantidad}×
                                        </span>
                                        {item.nombre}
                                      </p>
                                      <p className="m-0 text-[11px] text-neutral-400">
                                        {item.cocinero} · {item.kardexStatus}
                                      </p>
                                      <span className="font-semibold text-neutral-800 dark:text-neutral-200 tabular-nums">
                                        Subtotal: S/. {item.subtotal.toFixed(2)}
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

            {/* TAB 4: Auditoría (Todas las columnas y contenidos centrados al medio) */}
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
                              S/. {cmd.total.toFixed(2)}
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
                            {/* Desktop (Centrado) */}
                            <div className="hidden md:block overflow-x-auto">
                              <table className="w-full border-collapse">
                                <thead>
                                  <tr className="border-0 border-b border-solid border-neutral-100 dark:border-neutral-800/80 bg-neutral-50/60 dark:bg-neutral-900/30 text-[11px] font-medium text-neutral-400 !text-center">
                                    <th className="py-2 px-3 !text-center">
                                      Productos ({cmd.items.length})
                                    </th>
                                    <th className="py-2 px-3 !text-center">Cocinero</th>
                                    <th className="py-2 px-3 !text-center">Kardex</th>
                                    <th className="py-2 px-3 !text-center">Estado</th>
                                    <th className="py-2 px-3 !text-center">Subtotal</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60 text-xs !text-center">
                                  {cmd.items.map((item) => (
                                    <tr
                                      key={item.id}
                                      className="hover:bg-neutral-50/50 dark:hover:bg-neutral-900/30 transition-colors"
                                    >
                                      <td className="py-2.5 px-3 !text-center text-neutral-700 dark:text-neutral-300 align-middle">
                                        <span className="font-mono font-medium text-neutral-500 dark:text-neutral-400 tabular-nums mr-1.5">
                                          {item.cantidad}×
                                        </span>
                                        <span>{item.nombre}</span>
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-500 align-middle">
                                        {item.cocinero}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center text-neutral-500 align-middle">
                                        {item.kardexStatus}
                                      </td>
                                      <td className="py-2.5 px-3 !text-center align-middle">
                                        <span className="inline-flex items-center justify-center gap-1 text-neutral-800 dark:text-neutral-200 capitalize font-medium">
                                          <Check className="w-3 h-3 text-emerald-500" />
                                          {item.estado}
                                        </span>
                                      </td>
                                      <td className="py-2.5 px-3 !text-center font-medium text-neutral-800 dark:text-neutral-200 tabular-nums align-middle">
                                        S/. {item.subtotal.toFixed(2)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            {/* Mobile (Centrado) */}
                            <div className="md:hidden divide-y divide-neutral-100 dark:divide-neutral-800/70 px-5">
                              {cmd.items.map((item) => (
                                <div
                                  key={item.id}
                                  className="py-3 flex flex-col items-center justify-center text-center gap-1.5 text-xs"
                                >
                                  <p className="m-0 text-neutral-800 dark:text-neutral-200">
                                    <span className="font-mono font-medium text-neutral-500 mr-1.5 tabular-nums">
                                      {item.cantidad}×
                                    </span>
                                    {item.nombre}
                                  </p>
                                  <p className="m-0 text-[11px] text-neutral-400">
                                    {item.cocinero} · {item.kardexStatus}
                                  </p>
                                  <p className="m-0 inline-flex items-center justify-center gap-1 text-[11px] font-medium text-neutral-700 dark:text-neutral-300 capitalize">
                                    <Check className="w-3 h-3 text-emerald-500" />
                                    {item.estado}
                                  </p>
                                  <span className="font-semibold text-neutral-800 dark:text-neutral-200 tabular-nums">
                                    Subtotal: S/. {item.subtotal.toFixed(2)}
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
