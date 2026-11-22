import React, { useState, useEffect } from 'react';
import { X, Printer } from 'lucide-react';
import CloseButton from './ui/CloseButton';
import { useNotification } from '../context/NotificationContext';
import { enqueueTicket } from '../utils/printer';
import { networkStatus, offlineCashService } from '../offline';
import { getActiveRestaurantName } from '../utils/tenant';
import { formatCurrency } from '../utils/formatters';

export function SummaryTicketModal({ isOpen, onClose, arqueoId }) {
  const { showToast } = useNotification();
  const [loading, setLoading] = useState(false);
  const [summaryData, setSummaryData] = useState(null);
  const restaurantTitle = (getActiveRestaurantName() || 'BUNKER RESTOBAR').toUpperCase();

  useEffect(() => {
    if (isOpen && arqueoId) {
      setLoading(true);
      setSummaryData(null);

      const loadData = async () => {
        try {
          if (networkStatus.isOffline()) {
            const data = await offlineCashService.getArqueoDetails(arqueoId);
            setSummaryData(data);
          } else {
            const res = await fetch(`/api/cashier/arqueo/${arqueoId}`);
            if (res.ok) {
              const data = await res.json();
              setSummaryData(data);
            } else {
              showToast('Error al obtener el resumen de caja.', 'error');
              onClose();
            }
          }
        } catch (err) {
          console.error('[SummaryTicketModal] Error cargando resumen:', err);
          showToast('Error al obtener el resumen de caja.', 'error');
          onClose();
        } finally {
          setLoading(false);
        }
      };

      loadData();
    }
  }, [isOpen, arqueoId, showToast, onClose]);

  if (!isOpen) return null;

  const formatDate = (dateString) => {
    if (!dateString) return "--:--";
    const d = new Date(dateString);
    return d.toLocaleString('es-PE');
  };

  const getResponsable = (data) => {
    if (!data) return 'ADMINISTRACIÓN';
    return (
      data.responsable ||
      data.usuario?.nombre ||
      (typeof data.usuario === 'string' ? data.usuario : '') ||
      'ADMINISTRACIÓN'
    ).toUpperCase();
  };

  const getVentasTotal = (data) => {
    return (
      (data.ingresos?.efectivo || 0) +
      (data.ingresos?.tarjeta || 0) +
      (data.ingresos?.yape || 0) +
      (data.ingresos?.plin || 0) +
      (data.ingresos?.izipay || 0) +
      (data.ingresos?.niubiz || 0)
    );
  };

  const handlePrint = async () => {
    try {
      const respName = getResponsable(summaryData);
      const content = {
        type: 'arqueo',
        responsable: respName,
        restauranteNombre: restaurantTitle,
        ...summaryData
      };
      await enqueueTicket(summaryData.id, respName, content, 'Caja');
      showToast('Resumen de caja encolado para impresión en la nube.', 'success');
    } catch (err) {
      console.error(err);
      showToast(`Error al imprimir en la nube: ${err.message}. Intentando impresión de navegador...`, 'warning');
      window.print();
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      {/* Backdrop (hidden on print) */}
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs no-print" onClick={onClose} />

      <div className="flex min-h-full items-center justify-center p-4 text-center">
        {/* Container */}
        <div className="relative transform overflow-hidden rounded-lg bg-[var(--bg-surface)] text-left shadow-lg transition-all border border-[var(--glass-border)] w-full max-w-sm font-sans no-print text-[var(--text-main)]">

          {/* Header */}
          <div className="bg-[var(--bg-surface)] border-b border-[var(--glass-border)] px-6 py-4 flex justify-between items-center text-[var(--text-main)]">
            <div>
              <h3 className="text-base font-bold text-[var(--text-main)]">Resumen de Caja</h3>
              <p className="text-[11px] text-[var(--text-muted)] font-sans">Previsualización de Ticket</p>
            </div>
            <CloseButton onClick={onClose} className="scale-90" />
          </div>

          {/* Ticket Display Container */}
          <div className="p-6 overflow-y-auto max-h-[70vh] flex flex-col items-center bg-slate-50">

            {/* The printable ticket element (WYSIWYG replica of thermal ESC/POS print) */}
            <div className="print-ticket bg-white text-black w-[320px] shadow-sm border border-slate-200 p-6 font-mono text-[11.5px] leading-tight select-none">
              {loading ? (
                <div className="text-center py-6 text-slate-500">
                  Cargando resumen...
                </div>
              ) : !summaryData ? (
                <div className="text-center py-6 text-rose-500">
                  Error de datos.
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="text-center font-bold tracking-tight text-slate-400">================================</div>
                  <div className="text-center font-bold tracking-wider text-[13px]">{restaurantTitle}</div>
                  <div className="text-center font-bold text-[12px]">RESUMEN DE CAJA</div>
                  <div className="text-center font-bold tracking-tight text-slate-400">================================</div>

                  <div className="pt-1 space-y-0.5">
                    <div className="flex justify-between">
                      <span className="font-semibold">FECHA IMP:</span>
                      <span>{new Date().toLocaleString('es-PE')}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-semibold">TURNO N°:</span>
                      <span className="font-bold">{summaryData.numeroSesion || summaryData.id}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-semibold">RESPONSABLE:</span>
                      <span className="font-bold">{getResponsable(summaryData)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-semibold">ESTADO:</span>
                      <span className="font-bold">{summaryData.estado?.toUpperCase()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-semibold">INICIO:</span>
                      <span>{formatDate(summaryData.fechaInicio)}</span>
                    </div>
                    {summaryData.fechaFin && (
                      <div className="flex justify-between">
                        <span className="font-semibold">CIERRE:</span>
                        <span>{formatDate(summaryData.fechaFin)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-bold pt-1">
                      <span>M. INICIAL:</span>
                      <span>S/. {formatCurrency(summaryData.montoInicial || 0)}</span>
                    </div>
                  </div>

                  <div className="text-center tracking-tight text-slate-400">--------------------------------</div>

                  <div className="space-y-0.5">
                    <div className="font-bold">DESGLOSE DE INGRESOS:</div>
                    <div className="flex justify-between pl-2">
                      <span>EFECTIVO:</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.efectivo || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>TARJETA (POS):</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.tarjeta || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>YAPE:</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.yape || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>PLIN:</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.plin || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>IZIPAY:</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.izipay || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>NIUBIZ:</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.niubiz || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>MANUALES:</span>
                      <span>S/. {formatCurrency(summaryData.ingresos?.manual || 0)}</span>
                    </div>
                  </div>

                  <div className="text-center tracking-tight text-slate-400">--------------------------------</div>

                  <div className="flex justify-between font-bold">
                    <span>TOTAL VENTAS:</span>
                    <span>S/. {formatCurrency(getVentasTotal(summaryData))}</span>
                  </div>

                  <div className="text-center tracking-tight text-slate-400">--------------------------------</div>

                  <div className="space-y-0.5">
                    <div className="font-bold">RESUMEN EFECTIVO NETO:</div>
                    <div className="flex justify-between pl-2">
                      <span>INGRESO TOTAL:</span>
                      <span>S/. {formatCurrency((summaryData.ingresos?.efectivo || 0) + (summaryData.ingresos?.manual || 0))}</span>
                    </div>
                    <div className="flex justify-between pl-2">
                      <span>EGRESO TOTAL:</span>
                      <span>S/. {formatCurrency(summaryData.egresos || 0)}</span>
                    </div>
                    <div className="flex justify-between pl-2 font-bold">
                      <span>NETO EN CAJA:</span>
                      <span>S/. {formatCurrency(summaryData.totalCaja || 0)}</span>
                    </div>
                  </div>

                  <div className="text-center tracking-tight text-slate-400">--------------------------------</div>
                  <div className="text-center text-[11px] font-bold">NO POSEE VALIDEZ FISCAL.</div>
                  <div className="text-center font-bold tracking-tight text-slate-400">================================</div>
                </div>
              )}
            </div>

          </div>

          {/* Footer Action Buttons */}
          <div className="bg-[var(--bg-secondary)] px-6 py-4 flex gap-3 border-t border-[var(--glass-border)] justify-end rounded-b-lg no-print">
            <button
              onClick={onClose}
              className="glass-button text-xs font-bold px-4 py-2"
              style={{ borderRadius: '8px' }}
            >
              Cancelar
            </button>
            <button
              onClick={handlePrint}
              disabled={loading || !summaryData}
              className="py-2 px-4 rounded-lg text-xs font-bold text-white bg-[var(--primary)] hover:opacity-90 active:opacity-100 transition-colors cursor-pointer border-none flex items-center gap-1.5 disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              Imprimir Ticket
            </button>
          </div>

        </div>
      </div>
    </div>
  );
}
