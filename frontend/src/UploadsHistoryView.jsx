import React, { useEffect, useMemo, useState } from 'react';
import { getUploadDetail, getUploadHistory, processUploadCorrections } from './api';

const initialResult = {
  results: [],
  pagination: { total: 0, pages: 0, page: 1 },
  summary_kpis: {
    total_lotes: 0,
    total_filas_historico: 0,
    total_aprobadas_historico: 0,
    total_rechazadas_historico: 0,
  },
};

const ROWS_PER_PAGE = 12;

function statusLabel(status) {
  return (
    {
      COMPLETADO: 'Completado',
      COMPLETADO_CON_ERRORES: 'Completado con errores',
      FALLIDO: 'Fallido',
      PROCESANDO: 'Procesando',
    }[status] || status
  );
}

function statusBadgeClass(status) {
  if (status === 'COMPLETADO') {
    return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30';
  }
  if (status === 'COMPLETADO_CON_ERRORES') {
    return 'bg-amber-500/10 text-amber-400 border-amber-500/30';
  }
  if (status === 'FALLIDO') {
    return 'bg-rose-500/10 text-rose-400 border-rose-500/30';
  }
  return 'bg-sky-500/10 text-sky-400 border-sky-500/30';
}

function escapeCsvCell(value) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadRejectedCsv(items, fileName = 'filas_rechazadas_lote.csv') {
  const headers = [
    'Fila Excel',
    'Estado',
    'Codigo Error',
    'Campo Afectado',
    'Motivo Rechazo',
    'RUT Ingresado',
    'Sugerencia RUT (Modulo 11)',
    'Nombre Ingresado',
    'Fecha Vuelo',
    'Origen',
    'Destino',
    'Aerolinea',
    'Turno',
    'Telefono Contacto',
    'Anotaciones',
  ];
  const lines = [headers.map(escapeCsvCell).join(';')];
  items.forEach((item) => {
    lines.push(
      [
        item.fila ?? '',
        item.corregido ? 'SUBSANADO' : 'RECHAZADO',
        item.code ?? '',
        item.campo_error ?? '',
        item.message ?? '',
        item.rut_ingresado ?? '',
        item.sugerencia_rut ?? '',
        item.nombre_ingresado ?? '',
        item.fecha_vuelo ?? '',
        item.origen ?? '',
        item.destino ?? '',
        item.aerolinea ?? '',
        item.turno ?? '',
        item.telefono_contacto ?? '',
        item.anotaciones ?? '',
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  });
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function UploadsHistoryView() {
  const [result, setResult] = useState(initialResult);
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Controles de la tabla de representación del archivo seleccionado
  const [rowFilter, setRowFilter] = useState('ALL'); // 'ALL' | 'APROBADO' | 'RECHAZADO'
  const [rowSearch, setRowSearch] = useState('');
  const [rowPage, setRowPage] = useState(1);

  // Corrección inline de filas rechazadas
  const [rejectedDrafts, setRejectedDrafts] = useState({});
  const [reprocessing, setReprocessing] = useState(false);
  const [correctionBanner, setCorrectionBanner] = useState(null);

  const buildDraftsFromBatch = (batch) => {
    const next = {};
    (batch?.detalle_errores || []).forEach((err) => {
      if (err?.fila === undefined || err?.fila === null) return;
      next[err.fila] = {
        fila: err.fila,
        rut: err.rut_ingresado === '—' ? '' : String(err.rut_ingresado ?? ''),
        nombre: err.nombre_ingresado === '—' ? '' : String(err.nombre_ingresado ?? ''),
        fecha_vuelo: err.fecha_vuelo === '—' ? '' : String(err.fecha_vuelo ?? ''),
        origen: err.origen === '—' ? '' : String(err.origen ?? ''),
        destino: err.destino === '—' ? '' : String(err.destino ?? ''),
        aerolinea: err.aerolinea === '—' ? '' : String(err.aerolinea ?? ''),
        turno: err.turno === '—' ? '' : String(err.turno ?? ''),
        telefono_contacto:
          err.telefono_contacto === '—' ? '' : String(err.telefono_contacto ?? ''),
        anotaciones: err.anotaciones === '—' ? '' : String(err.anotaciones ?? ''),
        datos_dinamicos: err.datos_dinamicos || {},
      };
    });
    return next;
  };

  const showDetail = async (batchId) => {
    setError('');
    setDetailLoading(true);
    setCorrectionBanner(null);
    try {
      const response = await getUploadDetail(batchId);
      setSelectedBatch(response.data);
      setRejectedDrafts(buildDraftsFromBatch(response.data));
      setRowFilter('ALL');
      setRowSearch('');
      setRowPage(1);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setDetailLoading(false);
    }
  };

  const loadHistory = async (nextPage = page, autoSelectFirst = false) => {
    setLoading(true);
    setError('');
    try {
      const response = await getUploadHistory({ page: nextPage, page_size: 10 });
      setResult(response.data);
      setPage(response.data.pagination.page);
      if (autoSelectFirst && response.data.results?.length > 0 && !selectedBatch) {
        await showDetail(response.data.results[0].id);
      }
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory(1, true);
  }, []);

  const kpis = result.summary_kpis || {
    total_lotes: result.pagination?.total || 0,
    total_filas_historico: 0,
    total_aprobadas_historico: 0,
    total_rechazadas_historico: 0,
  };

  const dynamicColumns = useMemo(() => {
    if (!selectedBatch) return [];
    if (Array.isArray(selectedBatch.columnas_dinamicas) && selectedBatch.columnas_dinamicas.length > 0) {
      return selectedBatch.columnas_dinamicas;
    }
    if (Array.isArray(selectedBatch.pipeline_trace?.columnas_dinamicas_jsonb)) {
      return selectedBatch.pipeline_trace.columnas_dinamicas_jsonb;
    }
    return [];
  }, [selectedBatch]);

  const unifiedRows = useMemo(() => {
    if (!selectedBatch) return [];
    if (Array.isArray(selectedBatch.filas_tabla) && selectedBatch.filas_tabla.length > 0) {
      return selectedBatch.filas_tabla;
    }
    const rows = [];
    (selectedBatch.registros_aprobados || []).forEach((item) => {
      rows.push({
        fila: item.fila_origen,
        estado_fila: 'APROBADO',
        faena: item.faena || 'Sin asignar',
        centro_costo: item.centro_costo || 'General',
        estado_habilitacion: item.estado_habilitacion || 'Habilitado',
        fecha_vuelo: item.fecha_vuelo || '—',
        tipo_fecha_vuelo: item.tipo_fecha_vuelo || 'No informada',
        origen: item.origen || '—',
        destino: item.destino || '—',
        aerolinea: item.aerolinea || '—',
        turno: item.turno || '—',
        telefono_contacto: item.telefono_contacto || '—',
        anotaciones: item.anotaciones || '—',
        rut_cifrado_preview: item.rut_cifrado_preview || 'gAAAAAB...',
        nombre_cifrado_preview: item.nombre_cifrado_preview || 'gAAAAAB...',
        datos_dinamicos: item.datos_dinamicos || {},
        code: 'OK',
        message: 'Identidad validada en Maestro y PII cifrada con Fernet AES-128 en JSONB.',
      });
    });
    (selectedBatch.detalle_errores || []).forEach((err) => {
      rows.push({
        fila: err.fila,
        estado_fila: 'RECHAZADO',
        faena: '—',
        centro_costo: '—',
        estado_habilitacion: err.code === 'PERSON_INACTIVE' ? 'Inhabilitado' : '—',
        fecha_vuelo: err.fecha_vuelo || '—',
        tipo_fecha_vuelo: err.tipo_fecha_vuelo || '—',
        origen: err.origen || '—',
        destino: err.destino || '—',
        aerolinea: err.aerolinea || '—',
        turno: err.turno || '—',
        telefono_contacto: err.telefono_contacto || '—',
        anotaciones: err.anotaciones || '—',
        rut_ingresado: err.rut_ingresado || '—',
        nombre_ingresado: err.nombre_ingresado || '—',
        sugerencia_rut: err.sugerencia_rut || null,
        campo_error: err.campo_error || null,
        corregido: Boolean(err.corregido),
        lote_correccion_id: err.lote_correccion_id || null,
        rut_cifrado_preview: err.rut_ingresado || 'No informado',
        nombre_cifrado_preview: err.nombre_ingresado || 'No informado',
        datos_dinamicos: err.datos_dinamicos || {},
        code: err.code || 'ERROR',
        message: err.message || 'Fila rechazada en validación.',
      });
    });
    return rows.sort((a, b) => (a.fila || 0) - (b.fila || 0));
  }, [selectedBatch]);

  const filteredRows = useMemo(() => {
    const query = rowSearch.trim().toLowerCase();
    return unifiedRows.filter((row) => {
      if (rowFilter !== 'ALL' && row.estado_fila !== rowFilter) return false;
      if (!query) return true;
      const dynamicText = Object.values(row.datos_dinamicos || {})
        .map((v) => String(v ?? ''))
        .join(' ')
        .toLowerCase();
      return (
        String(row.fila).includes(query) ||
        String(row.rut_ingresado || '').toLowerCase().includes(query) ||
        String(row.nombre_ingresado || '').toLowerCase().includes(query) ||
        String(row.faena || '').toLowerCase().includes(query) ||
        String(row.centro_costo || '').toLowerCase().includes(query) ||
        String(row.fecha_vuelo || '').toLowerCase().includes(query) ||
        String(row.origen || '').toLowerCase().includes(query) ||
        String(row.destino || '').toLowerCase().includes(query) ||
        String(row.aerolinea || '').toLowerCase().includes(query) ||
        String(row.turno || '').toLowerCase().includes(query) ||
        String(row.code || '').toLowerCase().includes(query) ||
        String(row.message || '').toLowerCase().includes(query) ||
        dynamicText.includes(query)
      );
    });
  }, [unifiedRows, rowFilter, rowSearch]);

  const updateRejectedDraftField = (fila, field, value) => {
    setRejectedDrafts((prev) => ({
      ...prev,
      [fila]: {
        ...(prev[fila] || { fila }),
        [field]: value,
      },
    }));
  };

  const handleReprocessRejected = async () => {
    if (!selectedBatch || reprocessing) return;
    const pendingErrors = (selectedBatch.detalle_errores || []).filter((item) => !item.corregido);
    if (pendingErrors.length === 0) return;

    const payloadRows = pendingErrors
      .map((item) => {
        const draft = rejectedDrafts[item.fila] || {};
        return {
          fila: item.fila,
          rut: draft.rut ?? (item.rut_ingresado === '—' ? '' : item.rut_ingresado || ''),
          nombre:
            draft.nombre ?? (item.nombre_ingresado === '—' ? '' : item.nombre_ingresado || ''),
          fecha_vuelo:
            draft.fecha_vuelo ?? (item.fecha_vuelo === '—' ? '' : item.fecha_vuelo || ''),
          origen: draft.origen ?? (item.origen === '—' ? '' : item.origen || ''),
          destino: draft.destino ?? (item.destino === '—' ? '' : item.destino || ''),
          aerolinea: draft.aerolinea ?? (item.aerolinea === '—' ? '' : item.aerolinea || ''),
          turno: draft.turno ?? (item.turno === '—' ? '' : item.turno || ''),
          telefono_contacto:
            draft.telefono_contacto ??
            (item.telefono_contacto === '—' ? '' : item.telefono_contacto || ''),
          anotaciones:
            draft.anotaciones ?? (item.anotaciones === '—' ? '' : item.anotaciones || ''),
          datos_dinamicos: draft.datos_dinamicos || item.datos_dinamicos || {},
        };
      })
      .filter((r) => r.rut || r.nombre);

    if (payloadRows.length === 0) return;

    setReprocessing(true);
    setError('');
    try {
      const response = await processUploadCorrections(payloadRows, selectedBatch.id);
      const corrData = response.data || {};
      const detailResp = await getUploadDetail(selectedBatch.id);
      setSelectedBatch(detailResp.data);
      setRejectedDrafts(buildDraftsFromBatch(detailResp.data));
      setCorrectionBanner(corrData);
      await loadHistory(page, false);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setReprocessing(false);
    }
  };

  const totalRowPages = Math.max(1, Math.ceil(filteredRows.length / ROWS_PER_PAGE));
  const paginatedRows = useMemo(() => {
    const safePage = Math.min(rowPage, totalRowPages);
    const start = (safePage - 1) * ROWS_PER_PAGE;
    return filteredRows.slice(start, start + ROWS_PER_PAGE);
  }, [filteredRows, rowPage, totalRowPages]);

  const approvalPercent = useMemo(() => {
    if (!selectedBatch || !selectedBatch.total_filas) return 0;
    return Math.round((selectedBatch.filas_procesadas / selectedBatch.total_filas) * 100);
  }, [selectedBatch]);

  const inspectionSteps = [
    { num: 1, title: 'Archivo Subido', desc: 'Metadatos y estructura del Excel' },
    { num: 2, title: 'Pipeline (4 Etapas)', desc: 'Pandas, Módulo 11, Maestro y Fernet' },
    { num: 3, title: 'Resultados del Lote', desc: 'Balance de aprobados y observados' },
    { num: 4, title: 'Tabla del Archivo', desc: 'Representación fila por fila en BD' },
  ];

  return (
    <section className="space-y-6 max-w-6xl mx-auto">
      {/* ENCABEZADO */}
      <header className="pb-5 border-b border-slate-800 flex flex-wrap justify-between items-end gap-4">
        <div>
          <span className="text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20">
            Trazabilidad de Ingesta · Rol Cargador
          </span>
          <h2 className="text-xl font-bold text-white mt-2">Mis cargas y resultados de procesamiento</h2>
          <p className="text-xs text-slate-400 mt-1">
            Revisa cada archivo Excel subido, la ejecución de las 4 etapas del motor validador y la representación tabular de sus registros.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadHistory(page, false)}
          className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition-colors cursor-pointer"
        >
          ↻ Actualizar historial
        </button>
      </header>

      {error && (
        <p className="p-3 bg-rose-950/40 border border-rose-900 rounded-lg text-xs text-rose-300">
          {error}
        </p>
      )}

      {/* TARJETAS KPI ACUMULADAS DEL CARGADOR */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl">
          <p className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Archivos Subidos</p>
          <p className="text-2xl font-black text-white mt-1">{kpis.total_lotes}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Planillas .xlsx registradas</p>
        </div>
        <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl">
          <p className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Filas Leídas Totales</p>
          <p className="text-2xl font-black text-sky-400 mt-1">{kpis.total_filas_historico}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Inspeccionadas con Pandas</p>
        </div>
        <div className="p-4 bg-emerald-950/20 border border-emerald-900/40 rounded-xl">
          <p className="text-[10px] text-emerald-400/90 uppercase tracking-wider font-semibold">Aprobadas y Cifradas</p>
          <p className="text-2xl font-black text-emerald-400 mt-1">{kpis.total_aprobadas_historico}</p>
          <p className="text-[11px] text-emerald-500/70 mt-0.5">Persistidas en JSONB (AES-128)</p>
        </div>
        <div className="p-4 bg-rose-950/20 border border-rose-900/40 rounded-xl">
          <p className="text-[10px] text-rose-400/90 uppercase tracking-wider font-semibold">Filas Rechazadas</p>
          <p className="text-2xl font-black text-rose-400 mt-1">{kpis.total_rechazadas_historico}</p>
          <p className="text-[11px] text-rose-500/70 mt-0.5">Detenidas por Módulo 11 / Maestro</p>
        </div>
      </div>

      {/* TABLA DE LOTES / ARCHIVOS SUBIDOS */}
      <div className="bg-slate-900/40 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
        <div className="px-4 py-3 bg-slate-900/80 border-b border-slate-800 flex flex-wrap justify-between items-center gap-2">
          <div>
            <h3 className="text-xs font-bold text-white uppercase tracking-wider">
              Historial de Plantillas Excel Subidas
            </h3>
            <p className="text-[11px] text-slate-400">
              Selecciona cualquier carga para desplegar abajo su radiografía paso a paso y su tabla de datos.
            </p>
          </div>
          <span className="text-[11px] text-slate-400 font-mono">
            {result.pagination.total || 0} cargas registradas
          </span>
        </div>

        {loading ? (
          <p className="p-6 text-sm text-slate-400">Cargando historial...</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="bg-slate-900/90 text-slate-400 uppercase text-[11px] border-b border-slate-800">
                  <tr>
                    <th className="p-3.5">Archivo Excel Subido</th>
                    <th className="p-3.5">Estado del Lote</th>
                    <th className="p-3.5">Balance de Filas</th>
                    <th className="p-3.5">Progreso de Validación</th>
                    <th className="p-3.5">Fecha y Hora</th>
                    <th className="p-3.5 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {result.results.map((batch) => {
                    const isSelected = selectedBatch?.id === batch.id;
                    const pct =
                      batch.total_filas > 0
                        ? Math.round((batch.filas_procesadas / batch.total_filas) * 100)
                        : 0;
                    return (
                      <tr
                        key={batch.id}
                        onClick={() => showDetail(batch.id)}
                        className={`transition-colors cursor-pointer ${
                          isSelected ? 'bg-amber-500/10' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="p-3.5">
                          <div className="flex items-center gap-2.5">
                            <span className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-sm flex-shrink-0">
                              📊
                            </span>
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-bold text-white">{batch.nombre_archivo_origen}</p>
                                {batch.es_archivo_duplicado && (
                                  <span
                                    title={batch.duplicate_warning?.message || 'Re-subida de archivo previamente registrado'}
                                    className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40"
                                  >
                                    ⚠️ RE-CARGA / DUPLICADO
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] font-mono text-slate-500">
                                Lote #{String(batch.id).slice(0, 8)}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="p-3.5">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold border ${statusBadgeClass(
                              batch.estado
                            )}`}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-current" />
                            {statusLabel(batch.estado)}
                          </span>
                        </td>
                        <td className="p-3.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[11px] border border-slate-700">
                              Total: {batch.total_filas}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 font-mono text-[11px] border border-emerald-500/20">
                              ✓ {batch.filas_procesadas}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-rose-500/10 text-rose-300 font-mono text-[11px] border border-rose-500/20">
                              ✕ {batch.filas_rechazadas}
                            </span>
                          </div>
                        </td>
                        <td className="p-3.5 min-w-[140px]">
                          <div className="flex justify-between text-[10px] mb-1">
                            <span className="text-slate-400">Aprobación</span>
                            <span className="font-mono font-bold text-emerald-400">{pct}%</span>
                          </div>
                          <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden flex">
                            <div
                              className="bg-emerald-500 h-full transition-all"
                              style={{ width: `${pct}%` }}
                            />
                            <div
                              className="bg-rose-500 h-full transition-all"
                              style={{ width: `${100 - pct}%` }}
                            />
                          </div>
                        </td>
                        <td className="p-3.5 text-slate-300 whitespace-nowrap">
                          {new Date(batch.fecha_inicio).toLocaleString('es-CL')}
                        </td>
                        <td className="p-3.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              showDetail(batch.id);
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-amber-600 text-white border-amber-500 shadow-md shadow-amber-950/30'
                                : 'bg-slate-800 hover:bg-slate-700 text-amber-400 border-slate-700'
                            }`}
                          >
                            {isSelected ? 'Inspeccionando' : 'Ver detalle'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!result.results.length && (
              <div className="p-10 text-center space-y-2">
                <p className="text-2xl">📭</p>
                <p className="text-sm text-slate-300 font-semibold">Todavía no tienes cargas registradas.</p>
                <p className="text-xs text-slate-500">
                  Cuando subas una planilla Excel en la sección &ldquo;Cargar Excel&rdquo;, aparecerá aquí con su desglose visual completo.
                </p>
              </div>
            )}
          </>
        )}
      </div>

      {/* PAGINACIÓN DE LOTES */}
      <div className="flex flex-wrap justify-between items-center gap-3 text-xs text-slate-400">
        <span>{result.pagination.total || 0} cargas en total</span>
        <div className="space-x-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => loadHistory(page - 1, false)}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded disabled:opacity-40 cursor-pointer"
          >
            Anterior
          </button>
          <span>
            Página {page} de {result.pagination.pages || 1}
          </span>
          <button
            type="button"
            disabled={page >= (result.pagination.pages || 1)}
            onClick={() => loadHistory(page + 1, false)}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded disabled:opacity-40 cursor-pointer"
          >
            Siguiente
          </button>
        </div>
      </div>

      {/* DETALLE VISUAL PASO A PASO DEL LOTE SELECCIONADO */}
      {detailLoading && (
        <div className="p-8 bg-slate-900/60 border border-slate-800 rounded-xl text-center text-xs text-slate-400">
          Reconstruyendo trazabilidad y tabla de registros del lote...
        </div>
      )}

      {!detailLoading && selectedBatch && (
        <div className="space-y-6 pt-4 border-t border-slate-800 animate-in fade-in duration-300">
          {/* CABECERA DEL REPORTE DE INSPECCIÓN */}
          <div className="flex flex-wrap justify-between items-center gap-3">
            <div>
              <span className="text-[10px] font-mono uppercase tracking-widest text-amber-400">
                Radiografía Completa de la Subida
              </span>
              <h3 className="text-lg font-bold text-white flex items-center gap-2 mt-0.5">
                <span>📄</span> Detalle: {selectedBatch.nombre_archivo_origen}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedBatch(null)}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 hover:text-white rounded-lg border border-slate-700 cursor-pointer"
            >
              ✕ Cerrar inspección
            </button>
          </div>

          {/* STEPPER VISUAL DE LOS 4 BLOQUES DE INSPECCIÓN (ESTILO SGP-30) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-900/50 p-3.5 rounded-xl border border-slate-800">
            {inspectionSteps.map((s) => (
              <div
                key={s.num}
                className="flex items-center gap-3 p-3 rounded-lg border bg-emerald-500/5 border-emerald-500/20 text-emerald-300"
              >
                <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                  ✓
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold truncate">
                    Paso {s.num}: {s.title}
                  </p>
                  <p className="text-[10px] text-slate-400 truncate">{s.desc}</p>
                </div>
              </div>
            ))}
          </div>

          {/* PASO 1: FICHA DEL ARCHIVO SUBIDO Y ESTRUCTURA DETECTADA */}
          <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-4">
            <div className="flex flex-wrap justify-between items-center gap-2 pb-3 border-b border-slate-800">
              <div>
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>1️⃣</span> Paso 1: Archivo Subido y Estructura Detectada
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Información de origen del archivo Excel procesado y columnas preservadas en PostgreSQL.
                </p>
              </div>
              <span
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border ${statusBadgeClass(
                  selectedBatch.estado
                )}`}
              >
                {statusLabel(selectedBatch.estado)}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3.5 bg-slate-950/60 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase">Archivo Origen (.xlsx)</p>
                <p className="text-xs font-bold text-white truncate mt-1" title={selectedBatch.nombre_archivo_origen}>
                  {selectedBatch.nombre_archivo_origen}
                </p>
                <p className="text-[10px] font-mono text-slate-500 mt-1">
                  ID: {selectedBatch.id}
                </p>
              </div>
              <div className="p-3.5 bg-slate-950/60 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase">Fecha de Procesamiento</p>
                <p className="text-xs font-bold text-sky-400 mt-1">
                  {new Date(selectedBatch.fecha_inicio).toLocaleString('es-CL')}
                </p>
                <p className="text-[10px] text-slate-500 mt-1">
                  Término:{' '}
                  {selectedBatch.fecha_termino
                    ? new Date(selectedBatch.fecha_termino).toLocaleTimeString('es-CL')
                    : 'Inmediato'}
                </p>
              </div>
              <div className="p-3.5 bg-slate-950/60 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase">Campos del Esquema de Pasajes</p>
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/10 text-amber-300 border border-amber-500/30">
                    🔒 RUT (AES-128)
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-sky-500/10 text-sky-300 border border-sky-500/30">
                    🔒 Nombre (AES-128)
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                    ✈️ Fecha Vuelo
                  </span>
                </div>
              </div>
              <div className="p-3.5 bg-slate-950/60 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase">
                  Columnas Dinámicas JSONB ({dynamicColumns.length})
                </p>
                {dynamicColumns.length > 0 ? (
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {dynamicColumns.map((col) => (
                      <span
                        key={col}
                        className="px-2 py-0.5 rounded bg-slate-800 text-[10px] text-slate-200 border border-slate-700 font-mono"
                      >
                        {col}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 italic mt-1">
                    Solo columnas base obligatorias
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* PASO 2: TRAZABILIDAD DE LAS 4 ETAPAS DEL PIPELINE BACKEND */}
          {selectedBatch.pipeline_trace && (
            <div className="p-5 bg-slate-900/80 border border-slate-800 rounded-xl space-y-4 shadow-xl">
              <div className="flex flex-wrap justify-between items-center gap-2 pb-2 border-b border-slate-800">
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <span>2️⃣</span> Paso 2: Trazabilidad del Pipeline Backend (4 Fases Ejecutadas)
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Desglose técnico de lo ocurrido internamente con el archivo durante la ingesta.
                  </p>
                </div>
                <span className="text-[10px] px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-semibold">
                  Transacción Atómica PostgreSQL
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200">Fase 1: Pandas</span>
                    <span className="text-xs">🧹</span>
                  </div>
                  <p className="text-[11px] text-emerald-400 font-bold">
                    {selectedBatch.pipeline_trace.filas_leidas_excel} filas leídas
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {selectedBatch.pipeline_trace.filas_vacias_ignoradas} descartadas por vacías
                  </p>
                  <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                    Lectura dtype=object
                  </span>
                </div>

                <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200">Fase 2: Módulo 11</span>
                    <span className="text-xs">🧮</span>
                  </div>
                  <p className="text-[11px] text-emerald-400 font-bold">
                    {selectedBatch.pipeline_trace.aprobadas_modulo11} RUTs válidos
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {selectedBatch.pipeline_trace.rechazadas_modulo11} con DV erróneo
                  </p>
                  <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                    Algoritmo matemático
                  </span>
                </div>

                <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200">Fase 3: Maestro</span>
                    <span className="text-xs">🔍</span>
                  </div>
                  <p className="text-[11px] text-emerald-400 font-bold">
                    {selectedBatch.pipeline_trace.aprobadas_maestro_y_faena} validados con faena
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {selectedBatch.pipeline_trace.rechazadas_maestro} no habilitados / sin match
                  </p>
                  <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                    Cruce Unicode estricto
                  </span>
                </div>

                <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200">Fase 4: Fernet AES</span>
                    <span className="text-xs">🔐</span>
                  </div>
                  <p className="text-[11px] text-emerald-400 font-bold">
                    {selectedBatch.pipeline_trace.campos_pii_cifrados_fernet} campos cifrados
                  </p>
                  <p
                    className="text-[10px] font-mono text-slate-400 truncate"
                    title={selectedBatch.pipeline_trace.ejemplo_token_cifrado}
                  >
                    Muestra: {selectedBatch.pipeline_trace.ejemplo_token_cifrado || 'gAAAAAB...'}
                  </p>
                  <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                    Ley 19.628 · JSONB
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* PASO 3: RESULTADOS DE LA SUBIDA (TARJETAS DE BALANCE DEL LOTE) */}
          <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-4">
            <div className="flex flex-wrap justify-between items-center gap-2 pb-2 border-b border-slate-800">
              <div>
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>3️⃣</span> Paso 3: Resultados de la Subida
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  {selectedBatch.filas_procesadas} procesadas · {selectedBatch.filas_rechazadas} rechazadas
                </p>
              </div>
              <span className="text-xs font-mono font-bold text-emerald-400">
                {approvalPercent}% de aprobación efectiva
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="col-span-2 md:col-span-1 p-4 bg-slate-950/60 border border-slate-800 rounded-xl flex flex-col justify-center">
                <p className="text-[10px] text-slate-400 uppercase tracking-wider">Respuesta de Ingesta</p>
                <p
                  className={`text-sm font-bold mt-1 ${
                    selectedBatch.filas_rechazadas > 0 ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {selectedBatch.filas_rechazadas > 0
                    ? 'Procesamiento Parcial (HTTP 207)'
                    : 'Procesamiento Exitoso (HTTP 200)'}
                </p>
                <p className="text-[10px] text-slate-500 mt-1">Tolerancia parcial a fallos</p>
              </div>
              <div className="p-4 bg-slate-950/60 border border-slate-800 rounded-xl text-center">
                <p className="text-2xl font-black text-white">{selectedBatch.total_filas}</p>
                <p className="text-[10px] text-slate-400 uppercase tracking-widest mt-1">Filas en Excel</p>
              </div>
              <div className="p-4 bg-emerald-950/20 border border-emerald-900/50 rounded-xl text-center">
                <p className="text-2xl font-black text-emerald-400">{selectedBatch.filas_procesadas}</p>
                <p className="text-[10px] text-emerald-400/80 uppercase tracking-widest mt-1">Aprobadas en BD</p>
              </div>
              <div className="p-4 bg-rose-950/20 border border-rose-900/50 rounded-xl text-center">
                <p className="text-2xl font-black text-rose-400">{selectedBatch.filas_rechazadas}</p>
                <p className="text-[10px] text-rose-400/80 uppercase tracking-widest mt-1">Rechazadas</p>
              </div>
            </div>
          </div>

          {/* PASO 4: REPRESENTACIÓN EN TABLA DEL ARCHIVO SUBIDO */}
          <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-4 shadow-xl">
            <div className="flex flex-wrap justify-between items-center gap-3 pb-3 border-b border-slate-800">
              <div>
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>4️⃣</span> Paso 4: Representación en Tabla de los Registros del Archivo
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Visualización fila por fila del archivo subido con sus columnas dinámicas, faena asignada, resguardo criptográfico Fernet y diagnóstico de validación.
                </p>
              </div>

              {/* Pestañas de filtro rápido */}
              <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/80 p-1 rounded-lg border border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setRowFilter('ALL');
                    setRowPage(1);
                  }}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                    rowFilter === 'ALL'
                      ? 'bg-amber-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Todas ({unifiedRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRowFilter('APROBADO');
                    setRowPage(1);
                  }}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                    rowFilter === 'APROBADO'
                      ? 'bg-emerald-600 text-white'
                      : 'text-emerald-400 hover:bg-emerald-500/10'
                  }`}
                >
                  ✓ Aprobadas ({selectedBatch.filas_procesadas})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRowFilter('RECHAZADO');
                    setRowPage(1);
                  }}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                    rowFilter === 'RECHAZADO'
                      ? 'bg-rose-600 text-white'
                      : 'text-rose-400 hover:bg-rose-500/10'
                  }`}
                >
                  ✕ Rechazadas ({selectedBatch.filas_rechazadas})
                </button>
              </div>
            </div>

            {/* Buscador dentro de la tabla del lote */}
            <div className="flex flex-wrap justify-between items-center gap-3">
              <input
                type="text"
                value={rowSearch}
                onChange={(e) => {
                  setRowSearch(e.target.value);
                  setRowPage(1);
                }}
                placeholder="Buscar por # fila, RUT/nombre en filas rechazadas, faena, código o columna dinámica..."
                className="flex-1 min-w-[240px] bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
              />
              <span className="text-[11px] text-slate-400">
                Mostrando <strong className="text-white">{filteredRows.length}</strong> de{' '}
                {unifiedRows.length} filas del archivo
              </span>
            </div>

            {/* Tabla unificada del archivo */}
            <div className="border border-slate-800 rounded-xl overflow-hidden shadow-lg shadow-black/20">
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left text-xs text-slate-300 whitespace-nowrap">
                  <thead className="bg-slate-900 text-slate-400 uppercase tracking-wider sticky top-0 z-10 border-b border-slate-800 text-[11px]">
                    <tr>
                      <th className="p-3 w-20 font-mono text-slate-500"># Fila Excel</th>
                      <th className="p-3">Estado</th>
                      <th className="p-3 text-amber-400">RUT (Protección PII)</th>
                      <th className="p-3 text-sky-400">Nombre (Protección PII)</th>
                      <th className="p-3 text-emerald-400">Habilitación</th>
                      <th className="p-3 text-emerald-400">Faena</th>
                      <th className="p-3 text-emerald-400">Centro Costo</th>
                      <th className="p-3 text-emerald-400">Fecha Vuelo</th>
                      <th className="p-3 text-slate-300">Origen</th>
                      <th className="p-3 text-slate-300">Destino</th>
                      <th className="p-3 text-slate-300">Aerolínea</th>
                      <th className="p-3 text-slate-300">Turno</th>
                      <th className="p-3 text-slate-300">Teléfono</th>
                      <th className="p-3 text-slate-300">Anotaciones</th>
                      {dynamicColumns.map((col) => (
                        <th key={col} className="p-3 font-normal text-amber-300">
                          {col} <span className="text-[10px] text-amber-500/80 font-mono">(JSONB)</span>
                        </th>
                      ))}
                      <th className="p-3">Diagnóstico / Trazabilidad</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 bg-slate-950/40">
                    {paginatedRows.map((row, idx) => {
                      const isApproved = row.estado_fila === 'APROBADO';
                      const isRutErr =
                        !isApproved && (row.campo_error === 'rut' || row.campo_error === 'rut_nombre');
                      const isNombreErr =
                        !isApproved &&
                        (row.campo_error === 'nombre' || row.campo_error === 'rut_nombre');

                      return (
                        <tr
                          key={`${row.fila}-${row.estado_fila}-${idx}`}
                          className={
                            isApproved
                              ? 'hover:bg-slate-800/30 transition-colors'
                              : row.corregido
                                ? 'bg-emerald-950/15 hover:bg-emerald-950/25 transition-colors'
                                : 'bg-rose-950/15 hover:bg-rose-950/25 transition-colors'
                          }
                        >
                          <td className="p-3 font-mono font-bold text-slate-400">#{row.fila}</td>
                          <td className="p-3">
                            {isApproved ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                                ✓ APROBADO
                              </span>
                            ) : row.corregido ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                ↻ SUBSANADO
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/10 text-rose-400 border border-rose-500/30">
                                ✕ RECHAZADO
                              </span>
                            )}
                          </td>
                          <td className="p-3">
                            {isApproved ? (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono bg-amber-500/10 text-amber-300 border border-amber-500/20"
                                title="Token cifrado con Fernet AES-128-CBC + HMAC-SHA256"
                              >
                                🔒 {row.rut_cifrado_preview}
                              </span>
                            ) : (
                              <div className="flex flex-col gap-0.5">
                                <span
                                  className={`font-mono text-xs px-1.5 py-0.5 rounded inline-block w-fit ${
                                    isRutErr
                                      ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40 font-semibold'
                                      : 'text-amber-200'
                                  }`}
                                  title="Valor recuperado temporalmente en RAM para corrección del propietario (resguardado con Fernet en PostgreSQL)"
                                >
                                  {row.rut_ingresado && row.rut_ingresado !== '—'
                                    ? row.rut_ingresado
                                    : 'No informado'}
                                </span>
                                {row.sugerencia_rut && !row.corregido && (
                                  <span className="text-[10px] font-mono text-amber-300">
                                    Sugerencia Módulo 11: <strong>{row.sugerencia_rut}</strong>
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="p-3">
                            {isApproved ? (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono bg-sky-500/10 text-sky-300 border border-sky-500/20"
                                title="Token cifrado con Fernet AES-128-CBC + HMAC-SHA256"
                              >
                                🔒 {row.nombre_cifrado_preview}
                              </span>
                            ) : (
                              <span
                                className={`text-xs px-1.5 py-0.5 rounded inline-block ${
                                  isNombreErr
                                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40 font-semibold'
                                    : 'text-slate-200'
                                }`}
                              >
                                {row.nombre_ingresado && row.nombre_ingresado !== '—'
                                  ? row.nombre_ingresado
                                  : 'No informado'}
                              </span>
                            )}
                          </td>
                          <td className="p-3">
                            {isApproved ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 text-[10px] font-semibold">
                                ✓ {row.estado_habilitacion || 'Habilitado'}
                              </span>
                            ) : row.code === 'PERSON_INACTIVE' ? (
                              <span className="px-2 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[10px] font-semibold">
                                ✕ Inhabilitado
                              </span>
                            ) : row.code === 'PERSON_NOT_FOUND' ? (
                              <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25 text-[10px] font-semibold">
                                ? No registrado en Maestro
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="p-3">
                            {isApproved ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 text-[11px] font-medium">
                                {row.faena}
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="p-3 font-mono text-[11px] text-slate-300">
                            {isApproved ? row.centro_costo || 'General' : '—'}
                          </td>
                          <td className="p-3">
                            {row.fecha_vuelo && row.fecha_vuelo !== '—' ? (
                              <div className="flex flex-col gap-0.5">
                                <span
                                  className={`font-mono font-semibold ${
                                    isApproved ? 'text-emerald-300' : 'text-amber-200'
                                  }`}
                                >
                                  {row.fecha_vuelo}
                                </span>
                                {row.tipo_fecha_vuelo && row.tipo_fecha_vuelo !== 'No informada' && row.tipo_fecha_vuelo !== '—' && (
                                  <span className="text-[9px] text-slate-400">
                                    {row.tipo_fecha_vuelo}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="p-3 text-slate-300">{row.origen || '—'}</td>
                          <td className="p-3 text-slate-300">{row.destino || '—'}</td>
                          <td className="p-3 text-slate-300">{row.aerolinea || '—'}</td>
                          <td className="p-3 text-slate-300">{row.turno || '—'}</td>
                          <td className="p-3 text-slate-300 font-mono text-[11px]">
                            {row.telefono_contacto || '—'}
                          </td>
                          <td className="p-3 text-slate-300">{row.anotaciones || '—'}</td>
                          {dynamicColumns.map((col) => (
                            <td key={col} className="p-3 text-amber-200/90 font-mono text-[11px]">
                              {row.datos_dinamicos?.[col] ?? '—'}
                            </td>
                          ))}
                          <td className="p-3">
                            {isApproved ? (
                              <span className="text-[11px] text-emerald-300/90">
                                {row.message}
                              </span>
                            ) : row.corregido ? (
                              <span className="text-[11px] text-emerald-300 font-semibold">
                                ✓ Subsanada posteriormente en Lote{' '}
                                <span className="font-mono">
                                  {String(row.lote_correccion_id || '').slice(0, 8)}
                                </span>
                              </span>
                            ) : (
                              <span className="text-[11px] text-rose-300">
                                <strong className="font-mono text-rose-400">
                                  [{row.code}]
                                </strong>{' '}
                                Fila {row.fila}: {row.message}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!paginatedRows.length && (
                <p className="p-6 text-center text-xs text-slate-400">
                  No hay filas que coincidan con el filtro seleccionado.
                </p>
              )}
            </div>

            {/* Paginación de la tabla de registros del lote */}
            {filteredRows.length > ROWS_PER_PAGE && (
              <div className="flex flex-wrap justify-between items-center gap-3 text-xs text-slate-400 pt-1">
                <span>
                  Página {rowPage} de {totalRowPages} ({filteredRows.length} filas)
                </span>
                <div className="space-x-2">
                  <button
                    type="button"
                    disabled={rowPage <= 1}
                    onClick={() => setRowPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 bg-slate-800 hover:bg-slate-700 rounded disabled:opacity-40 cursor-pointer"
                  >
                    Anterior
                  </button>
                  <button
                    type="button"
                    disabled={rowPage >= totalRowPages}
                    onClick={() => setRowPage((p) => Math.min(totalRowPages, p + 1))}
                    className="px-3 py-1 bg-slate-800 hover:bg-slate-700 rounded disabled:opacity-40 cursor-pointer"
                  >
                    Siguiente
                  </button>
                </div>
              </div>
            )}

            {/* Subsanación y Corrección Directa de Filas Rechazadas */}
            {selectedBatch.detalle_errores?.length > 0 && (
              <div className="border border-rose-900/40 rounded-xl overflow-hidden bg-slate-900/40 mt-4">
                <div className="bg-rose-950/35 border-b border-rose-900/30 px-4 py-3 flex flex-wrap justify-between items-center gap-3">
                  <div>
                    <h5 className="text-xs font-bold text-rose-300 uppercase tracking-wider">
                      Corrección y Reprocesamiento de Filas Rechazadas ({selectedBatch.detalle_errores.length})
                    </h5>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Edita aquí los campos con error de este lote histórico o descarga las filas observadas en CSV para corregirlas y reenviarlas sin recargar el archivo completo.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadRejectedCsv(
                          selectedBatch.detalle_errores,
                          `rechazados_${String(selectedBatch.id || 'lote').slice(0, 8)}.csv`
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                    >
                      ⬇ Descargar Rechazados (.CSV)
                    </button>
                    {selectedBatch.detalle_errores.some((err) => !err.corregido) && (
                      <button
                        type="button"
                        disabled={reprocessing}
                        onClick={handleReprocessRejected}
                        className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-[11px] font-bold shadow cursor-pointer"
                      >
                        {reprocessing ? 'Reprocesando...' : '↻ Reprocesar Fila(s) Corregida(s)'}
                      </button>
                    )}
                  </div>
                </div>

                {correctionBanner && (
                  <div className="px-4 py-2.5 bg-emerald-950/30 border-b border-emerald-500/30 text-xs text-emerald-300">
                    ✓ Subsanación ejecutada en Lote{' '}
                    <span className="font-mono font-bold">{correctionBanner.lote_id}</span>:{' '}
                    {correctionBanner.total_procesados} fila(s) aprobada(s) y{' '}
                    {correctionBanner.total_errores} aún observada(s).
                  </div>
                )}

                <div className="overflow-x-auto max-h-72">
                  <table className="w-full text-left text-xs text-slate-300 whitespace-nowrap">
                    <thead className="bg-slate-900 text-slate-400 uppercase tracking-wider text-[10px] border-b border-slate-800">
                      <tr>
                        <th className="p-2.5 font-mono"># Fila</th>
                        <th className="p-2.5 text-rose-300">Motivo / Estado</th>
                        <th className="p-2.5 text-amber-400">RUT Ingresado</th>
                        <th className="p-2.5 text-sky-400">Nombre Ingresado</th>
                        <th className="p-2.5 text-emerald-400">Fecha Vuelo</th>
                        <th className="p-2.5">Origen</th>
                        <th className="p-2.5">Destino</th>
                        <th className="p-2.5">Aerolínea</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50">
                      {selectedBatch.detalle_errores.map((item, idx) => {
                        const draft = rejectedDrafts[item.fila] || {};
                        const isFixed = Boolean(item.corregido);
                        const isRutErr =
                          item.campo_error === 'rut' || item.campo_error === 'rut_nombre';
                        const isNombreErr =
                          item.campo_error === 'nombre' || item.campo_error === 'rut_nombre';

                        return (
                          <tr
                            key={`fix-${item.fila}-${idx}`}
                            className={isFixed ? 'bg-emerald-950/15' : 'bg-rose-950/10'}
                          >
                            <td className="p-2.5 font-mono font-bold text-rose-300">#{item.fila}</td>
                            <td className="p-2.5 whitespace-normal min-w-[240px] max-w-sm">
                              {isFixed ? (
                                <span className="text-emerald-300 font-semibold">
                                  ✓ Subsanada en Lote{' '}
                                  {String(item.lote_correccion_id || '').slice(0, 8)}
                                </span>
                              ) : (
                                <span className="text-[11px] text-rose-300">
                                  <strong className="font-mono">[{item.code}]</strong>{' '}
                                  {item.message}
                                </span>
                              )}
                            </td>
                            <td className="p-2.5">
                              <div className="flex flex-col gap-1">
                                <input
                                  type="text"
                                  disabled={isFixed}
                                  value={
                                    draft.rut ??
                                    (item.rut_ingresado === '—' ? '' : item.rut_ingresado || '')
                                  }
                                  onChange={(e) =>
                                    updateRejectedDraftField(item.fila, 'rut', e.target.value)
                                  }
                                  className={`w-32 px-2 py-1 rounded text-xs font-mono bg-slate-900 border focus:outline-none disabled:opacity-60 ${
                                    !isFixed && isRutErr
                                      ? 'border-rose-500 text-rose-200'
                                      : 'border-slate-700 text-white'
                                  }`}
                                />
                                {!isFixed && item.sugerencia_rut && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateRejectedDraftField(
                                        item.fila,
                                        'rut',
                                        item.sugerencia_rut
                                      )
                                    }
                                    className="text-left text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-mono cursor-pointer"
                                  >
                                    Usar {item.sugerencia_rut}
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="p-2.5">
                              <input
                                type="text"
                                disabled={isFixed}
                                value={
                                  draft.nombre ??
                                  (item.nombre_ingresado === '—' ? '' : item.nombre_ingresado || '')
                                }
                                onChange={(e) =>
                                  updateRejectedDraftField(item.fila, 'nombre', e.target.value)
                                }
                                className={`w-44 px-2 py-1 rounded text-xs bg-slate-900 border focus:outline-none disabled:opacity-60 ${
                                  !isFixed && isNombreErr
                                    ? 'border-amber-500 text-amber-200'
                                    : 'border-slate-700 text-slate-200'
                                }`}
                              />
                            </td>
                            <td className="p-2.5">
                              <input
                                type="text"
                                disabled={isFixed}
                                value={
                                  draft.fecha_vuelo ??
                                  (item.fecha_vuelo === '—' ? '' : item.fecha_vuelo || '')
                                }
                                onChange={(e) =>
                                  updateRejectedDraftField(item.fila, 'fecha_vuelo', e.target.value)
                                }
                                placeholder="YYYY-MM-DD"
                                className="w-28 px-2 py-1 rounded text-xs font-mono bg-slate-900 border border-slate-700 text-emerald-300 focus:outline-none disabled:opacity-60"
                              />
                            </td>
                            <td className="p-2.5 text-slate-300">{item.origen || '—'}</td>
                            <td className="p-2.5 text-slate-300">{item.destino || '—'}</td>
                            <td className="p-2.5 text-slate-300">{item.aerolinea || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Resumen de errores para compatibilidad visual rápida */}
            {selectedBatch.detalle_errores?.length === 0 && (
              <p className="text-xs text-emerald-300 font-medium">
                ✓ La carga no tiene filas rechazadas. Todos los registros del archivo fueron validados y cifrados exitosamente.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
