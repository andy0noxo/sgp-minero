import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { getAuditLogs, downloadAuditReport } from './api';

const EXPORT_COLUMNS_CATALOG = [
  { key: 'id', label: 'ID Evento', defaultChecked: true },
  { key: 'timestamp', label: 'Fecha / Hora', defaultChecked: true },
  { key: 'user', label: 'Usuario Responsable', defaultChecked: true },
  { key: 'role', label: 'Rol Operativo', defaultChecked: true },
  { key: 'user_email', label: 'Correo Corporativo', defaultChecked: false },
  { key: 'rut', label: 'RUT', defaultChecked: true },
  { key: 'ip', label: 'IP Origen', defaultChecked: true },
  { key: 'module', label: 'Módulo', defaultChecked: true },
  { key: 'action', label: 'Acción', defaultChecked: true },
  { key: 'resultado', label: 'Resultado', defaultChecked: true },
  { key: 'severity_label', label: 'Nivel Severidad', defaultChecked: false },
  { key: 'archivo_origen', label: 'Archivo / Recurso', defaultChecked: true },
  { key: 'lote_id', label: 'ID Lote / Referencia', defaultChecked: false },
  { key: 'duplicidad', label: 'Control Duplicidad', defaultChecked: true },
  { key: 'details', label: 'Detalles Operativos', defaultChecked: true },
  { key: 'hash', label: 'Firma Criptográfica', defaultChecked: true },
];

const STANDARD_10_KEYS = [
  'id',
  'timestamp',
  'user',
  'rut',
  'ip',
  'module',
  'action',
  'resultado',
  'details',
  'hash',
];

const EXECUTIVE_KEYS = [
  'timestamp',
  'user',
  'role',
  'module',
  'action',
  'severity_label',
  'details',
];

const ALL_16_KEYS = EXPORT_COLUMNS_CATALOG.map((c) => c.key);

const REAL_WORLD_PRESETS = [
  {
    id: 'all',
    label: '🔍 Todos los Eventos',
    desc: 'Vista general completa del registro inmutable',
    filters: { module: 'all', action: 'all', role: 'all', status: 'all' },
  },
  {
    id: 'duplicates',
    label: '⚠️ Archivos Duplicados y Re-cargas',
    desc: 'Detecciones en pre-inspección y re-subidas confirmadas por Cargadores',
    filters: { module: 'INGESTA', action: 'DUPLICADOS', role: 'all', status: 'all' },
  },
  {
    id: 'security',
    label: '🚨 Incidentes de Seguridad y Accesos',
    desc: 'Intentos de login fallidos y bloqueos preventivos de cuenta',
    filters: { module: 'AUTENTICACION', action: 'all', role: 'all', status: 'danger' },
  },
  {
    id: 'ingesta',
    label: '📊 Cargas de Nóminas de Viajes',
    desc: 'Procesamiento de planillas Excel y trazabilidad del pipeline',
    filters: { module: 'INGESTA', action: 'PROCESAR_CARGA_VIAJES', role: 'Cargador', status: 'all' },
  },
  {
    id: 'governance',
    label: '👥 Usuarios y Maestro de Personas',
    desc: 'Creación/edición de cuentas y sincronización del padrón maestro',
    filters: { module: 'USUARIOS', action: 'all', role: 'Administrador', status: 'all' },
  },
  {
    id: 'exports',
    label: '📥 Descargas de Auditoría',
    desc: 'Trazabilidad de reportes CSV y JSON exportados por Administradores',
    filters: { module: 'AUDITORIA', action: 'EXPORTAR_AUDITORIA', role: 'all', status: 'all' },
  },
];

function formatIsoDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getActionBadgeStyle(action, metadata) {
  if (action === 'DETECCION_ARCHIVO_DUPLICADO' || action === 'RECARGA_ARCHIVO_DUPLICADO') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  if (metadata?.es_archivo_duplicado) {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  if (action === 'LOGIN_FALLIDO' || action === 'LOGIN_BLOQUEADO' || action === 'CUENTA_BLOQUEADA') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
  }
  if (action === 'PROCESAR_CARGA_VIAJES' || action === 'SINCRONIZAR_MAESTRO_PERSONAS') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (action === 'EXPORTAR_AUDITORIA') {
    return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
  return 'bg-slate-800 text-slate-200 border-slate-700';
}

const AuditView = () => {
  const [logs, setLogs] = useState([]);
  const [counts, setCounts] = useState({
    total: 0,
    exitosas: 0,
    fallidos: 0,
    seguridad: 0,
    advertencias: 0,
    duplicados: 0,
  });
  const [pagination, setPagination] = useState({
    page: 1,
    pages: 1,
    total: 0,
    page_size: 25,
  });
  const [loading, setLoading] = useState(true);

  // Filtros avanzados
  const [activePreset, setActivePreset] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [filterModule, setFilterModule] = useState('all');
  const [filterAction, setFilterAction] = useState('all');
  const [filterRole, setFilterRole] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [pageSize, setPageSize] = useState(25);

  // Visualización de Ficha Forense y Selección de Filas
  const [selectedLog, setSelectedLog] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);

  // Panel de Descarga Personalizada
  const [showExportPanel, setShowExportPanel] = useState(false);
  const [exportFormat, setExportFormat] = useState('csv');
  const [exportScope, setExportScope] = useState('filtered'); // 'filtered' | 'selected'
  const [exportColumns, setExportColumns] = useState(
    EXPORT_COLUMNS_CATALOG.filter((c) => c.defaultChecked).map((c) => c.key)
  );
  const [customFilename, setCustomFilename] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const buildQueryParams = useCallback(
    (pageOverride = 1) => {
      const params = { page: pageOverride, page_size: pageSize };
      if (searchTerm && searchTerm.trim()) params.search = searchTerm.trim();
      if (filterModule && filterModule !== 'all') params.modulo = filterModule;
      if (filterAction && filterAction !== 'all') params.accion = filterAction;
      if (filterRole && filterRole !== 'all') params.rol = filterRole;
      if (filterStatus && filterStatus !== 'all') params.status = filterStatus;
      if (dateFrom) params.from = dateFrom;
      if (dateTo) params.to = dateTo;
      return params;
    },
    [searchTerm, filterModule, filterAction, filterRole, filterStatus, dateFrom, dateTo, pageSize]
  );

  const loadLogs = useCallback(
    async (pageVal = 1) => {
      try {
        setLoading(true);
        const params = buildQueryParams(pageVal);
        const response = await getAuditLogs(params);
        const data = response?.data || {};
        const fetchedLogs = data.results || [];
        setLogs(fetchedLogs);
        if (data.pagination) setPagination(data.pagination);
        if (data.counts) setCounts((prev) => ({ ...prev, ...data.counts }));
        if (selectedLog) {
          const updatedSelected = fetchedLogs.find((item) => item.id === selectedLog.id);
          if (updatedSelected) setSelectedLog(updatedSelected);
        }
      } catch (err) {
        const msg =
          err.error?.message ||
          err.message ||
          'No fue posible cargar las pistas de auditoría.';
        setToast({ type: 'error', title: 'Error de conexión', message: msg });
      } finally {
        setLoading(false);
      }
    },
    [buildQueryParams, selectedLog]
  );

  useEffect(() => {
    const handler = setTimeout(() => {
      loadLogs(1);
    }, 220);
    return () => clearTimeout(handler);
  }, [searchTerm, filterModule, filterAction, filterRole, filterStatus, dateFrom, dateTo, pageSize]);

  const handlePageChange = (newPage) => {
    if (newPage < 1 || newPage > pagination.pages) return;
    setPagination((prev) => ({ ...prev, page: newPage }));
    loadLogs(newPage);
  };

  const applyPreset = (preset) => {
    setActivePreset(preset.id);
    setFilterModule(preset.filters.module);
    setFilterAction(preset.filters.action);
    setFilterRole(preset.filters.role);
    setFilterStatus(preset.filters.status);
  };

  const clearAllFilters = () => {
    setActivePreset('all');
    setSearchTerm('');
    setFilterModule('all');
    setFilterAction('all');
    setFilterRole('all');
    setFilterStatus('all');
    setDateFrom('');
    setDateTo('');
  };

  const applyDateShortcut = (days) => {
    if (days === null) {
      setDateFrom('');
      setDateTo('');
      return;
    }
    const now = new Date();
    const toStr = formatIsoDate(now);
    const start = new Date(now);
    start.setDate(start.getDate() - days);
    setDateFrom(formatIsoDate(start));
    setDateTo(toStr);
  };

  const toggleSelectRow = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const allVisibleSelected = useMemo(() => {
    if (!logs.length) return false;
    return logs.every((l) => selectedIds.includes(l.id));
  }, [logs, selectedIds]);

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(logs.map((l) => l.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      const merged = new Set([...selectedIds, ...logs.map((l) => l.id)]);
      setSelectedIds(Array.from(merged));
    }
  };

  const toggleExportColumn = (key) => {
    setExportColumns((prev) => {
      if (prev.includes(key)) {
        if (prev.length <= 1) return prev;
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  };

  const handleQuickExportCsv = async () => {
    try {
      setIsExporting(true);
      const params = buildQueryParams(1);
      delete params.page;
      delete params.page_size;
      await downloadAuditReport({
        ...params,
        format: 'csv',
        cols: STANDARD_10_KEYS,
      });
      setToast({
        type: 'success',
        title: 'Exportación rápida completada',
        message: 'Pistas de auditoría certificadas (.CSV UTF-8 BOM) descargadas exitosamente.',
      });
      await loadLogs(pagination.page);
    } catch (err) {
      setToast({
        type: 'error',
        title: 'Error de exportación',
        message: err.message || 'Error al exportar archivo de auditoría.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleCustomExport = async () => {
    if (exportScope === 'selected' && selectedIds.length === 0) {
      setToast({
        type: 'error',
        title: 'Sin registros seleccionados',
        message: 'Selecciona al menos un evento en la tabla o elige exportar el filtro actual.',
      });
      return;
    }
    try {
      setIsExporting(true);
      const params = buildQueryParams(1);
      delete params.page;
      delete params.page_size;

      await downloadAuditReport({
        ...params,
        format: exportFormat,
        cols: exportColumns,
        ids: exportScope === 'selected' ? selectedIds : [],
        filename: customFilename,
      });
      setToast({
        type: 'success',
        title: `Reporte ${exportFormat.toUpperCase()} generado`,
        message: `Descarga personalizada completada (${exportColumns.length} columnas incluidas).`,
      });
      setShowExportPanel(false);
      await loadLogs(pagination.page);
    } catch (err) {
      setToast({
        type: 'error',
        title: 'Error de exportación',
        message: err.message || 'Error al descargar el reporte personalizado.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchTerm.trim()) count += 1;
    if (filterModule !== 'all') count += 1;
    if (filterAction !== 'all') count += 1;
    if (filterRole !== 'all') count += 1;
    if (filterStatus !== 'all') count += 1;
    if (dateFrom || dateTo) count += 1;
    return count;
  }, [searchTerm, filterModule, filterAction, filterRole, filterStatus, dateFrom, dateTo]);

  return (
    <div className="space-y-6 max-w-6xl mx-auto relative">
      {/* Notificación Toast */}
      {toast && (
        <aside
          role="alert"
          className={`fixed top-4 left-4 right-4 sm:left-auto sm:top-6 sm:right-6 sm:max-w-sm z-50 bg-slate-900 border rounded-xl shadow-2xl p-4 flex items-start gap-3 transition-all ${
            toast.type === 'error'
              ? 'border-l-4 border-rose-500 border-rose-500/30 text-rose-200'
              : 'border-l-4 border-emerald-500 border-emerald-500/30 text-emerald-200'
          }`}
        >
          <div
            className={`flex-shrink-0 mt-0.5 ${
              toast.type === 'error' ? 'text-rose-400' : 'text-emerald-400'
            }`}
          >
            {toast.type === 'error' ? '⚠️' : '✓'}
          </div>
          <div className="flex-1">
            <h4 className="text-xs font-bold text-white">{toast.title}</h4>
            <p className="text-xs mt-0.5 opacity-90">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white ml-1 text-xs"
            aria-label="Cerrar notificación"
          >
            ✕
          </button>
        </aside>
      )}

      {/* Encabezado Principal */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-slate-800">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-white tracking-tight">
              Centro Forense de Auditoría y Trazabilidad Operativa
            </h2>
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/30">
              Solo Administrador
            </span>
            <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              Ley N° 19.628 · SHA-256
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Inspección detallada de eventos de seguridad, control de archivos Excel duplicados, sincronización de nóminas y descarga personalizada.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowExportPanel((prev) => !prev)}
            className={`flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
              showExportPanel
                ? 'bg-amber-600 text-white border-amber-500 shadow-lg shadow-amber-950/30'
                : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/40'
            }`}
          >
            <span>⚙️</span>
            <span>Descarga Personalizada (.CSV / .JSON)</span>
          </button>

          <button
            type="button"
            onClick={handleQuickExportCsv}
            disabled={isExporting}
            className="flex items-center space-x-2 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold rounded-lg transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
          >
            <span>🔒</span>
            <span>
              {isExporting ? 'Generando...' : 'Exportar Pistas de Auditoría (.CSV)'}
            </span>
          </button>
        </div>
      </div>

      {/* Tarjetas KPI Interactivas (5 Indicadores Clave) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <button
          type="button"
          onClick={clearAllFilters}
          className="text-left p-4 bg-slate-900/60 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-xl transition-all cursor-pointer"
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Total Eventos Registrados
          </span>
          <p className="text-2xl font-bold text-white mt-1">{counts.total}</p>
          <span className="text-[10px] text-slate-500">Click para ver todo el historial</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActivePreset('all');
            setFilterStatus('success');
            setFilterAction('all');
          }}
          className={`text-left p-4 bg-slate-900/60 hover:bg-slate-900 border rounded-xl transition-all cursor-pointer ${
            filterStatus === 'success' ? 'border-emerald-400 bg-emerald-950/20' : 'border-emerald-500/30'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
            Operaciones Conformes
          </span>
          <p className="text-2xl font-bold text-emerald-400 mt-1">{counts.exitosas}</p>
          <span className="text-[10px] text-slate-500">
            {counts.total > 0
              ? `${((counts.exitosas / counts.total) * 100).toFixed(1)}% de conformidad`
              : '100% de conformidad'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActivePreset('all');
            setFilterStatus('warning');
            setFilterAction('all');
          }}
          className={`text-left p-4 bg-slate-900/60 hover:bg-slate-900 border rounded-xl transition-all cursor-pointer ${
            filterStatus === 'warning' ? 'border-amber-400 bg-amber-950/20' : 'border-amber-500/30'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-400">
            Advertencias Operativas
          </span>
          <p className="text-2xl font-bold text-amber-400 mt-1">{counts.advertencias}</p>
          <span className="text-[10px] text-slate-500">Filas rechazadas o alertas</span>
        </button>

        <button
          type="button"
          onClick={() => applyPreset(REAL_WORLD_PRESETS[1])}
          className={`text-left p-4 bg-slate-900/60 hover:bg-slate-900 border rounded-xl transition-all cursor-pointer ${
            filterAction === 'DUPLICADOS' ? 'border-amber-400 bg-amber-950/25' : 'border-amber-500/40'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
            Archivos Duplicados
          </span>
          <p className="text-2xl font-bold text-amber-300 mt-1">{counts.duplicados ?? 0}</p>
          <span className="text-[10px] text-slate-400">Detecciones y re-cargas Excel</span>
        </button>

        <button
          type="button"
          onClick={() => applyPreset(REAL_WORLD_PRESETS[2])}
          className={`col-span-2 lg:col-span-1 text-left p-4 bg-slate-900/60 hover:bg-slate-900 border rounded-xl transition-all cursor-pointer ${
            filterStatus === 'danger' && filterModule === 'AUTENTICACION'
              ? 'border-rose-400 bg-rose-950/25'
              : 'border-rose-500/30'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-rose-400">
            Eventos de Seguridad
          </span>
          <p className="text-2xl font-bold text-rose-400 mt-1">{counts.seguridad}</p>
          <span className="text-[10px] text-slate-500">Accesos denegados / bloqueos</span>
        </button>
      </div>

      {/* Configurador Desplegable de Descarga Personalizada */}
      {showExportPanel && (
        <section
          aria-label="Configurador de descarga personalizada"
          className="p-5 bg-slate-900/90 border-2 border-amber-500/50 rounded-xl space-y-5 shadow-2xl animate-in fade-in duration-200"
        >
          <div className="flex flex-wrap justify-between items-start gap-3 pb-3 border-b border-slate-800">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span>📥</span> Descarga Personalizada de Pistas de Auditoría
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Configura el formato del archivo, el alcance de los eventos, las columnas específicas a incluir y el nombre del reporte.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowExportPanel(false)}
              className="text-xs text-slate-400 hover:text-white px-2 py-1"
            >
              Cerrar ✕
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* 1. Alcance de los datos */}
            <div className="p-3.5 bg-slate-950/70 border border-slate-800 rounded-lg space-y-2">
              <p className="text-xs font-bold text-slate-200">1. Alcance de Registros</p>
              <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="exportScope"
                  checked={exportScope === 'filtered'}
                  onChange={() => setExportScope('filtered')}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  Todos los registros del filtro actual ({pagination.total} eventos)
                </span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="exportScope"
                  checked={exportScope === 'selected'}
                  onChange={() => setExportScope('selected')}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  Solo filas marcadas en la tabla ({selectedIds.length} seleccionadas)
                </span>
              </label>
            </div>

            {/* 2. Formato de salida */}
            <div className="p-3.5 bg-slate-950/70 border border-slate-800 rounded-lg space-y-2">
              <p className="text-xs font-bold text-slate-200">2. Formato de Exportación</p>
              <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="exportFormat"
                  checked={exportFormat === 'csv'}
                  onChange={() => setExportFormat('csv')}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  <strong>CSV UTF-8 con BOM</strong> (Compatible directo con Microsoft Excel)
                </span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="exportFormat"
                  checked={exportFormat === 'json'}
                  onChange={() => setExportFormat('json')}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  <strong>JSON Forense Estructurado</strong> (Incluye árbol completo de metadata)
                </span>
              </label>
            </div>

            {/* 3. Nombre de archivo */}
            <div className="p-3.5 bg-slate-950/70 border border-slate-800 rounded-lg space-y-2">
              <p className="text-xs font-bold text-slate-200">3. Nombre del Archivo (Opcional)</p>
              <input
                type="text"
                value={customFilename}
                onChange={(e) => setCustomFilename(e.target.value)}
                placeholder="Ej: auditoria_duplicados_turno_norte"
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              <p className="text-[10px] text-slate-500">
                Se añadirá automáticamente la extensión .{exportFormat} y quedará traza en Auditoría.
              </p>
            </div>
          </div>

          {/* 4. Selector de Columnas */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <p className="text-xs font-bold text-slate-200">
                4. Columnas a Incluir en el Reporte ({exportColumns.length} de {EXPORT_COLUMNS_CATALOG.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setExportColumns(STANDARD_10_KEYS)}
                  className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-[11px] border border-slate-700 cursor-pointer"
                >
                  Estándar Oficial (10 cols)
                </button>
                <button
                  type="button"
                  onClick={() => setExportColumns(ALL_16_KEYS)}
                  className="px-2.5 py-1 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 rounded text-[11px] border border-amber-500/30 cursor-pointer"
                >
                  Completo Forense (16 cols)
                </button>
                <button
                  type="button"
                  onClick={() => setExportColumns(EXECUTIVE_KEYS)}
                  className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-[11px] border border-slate-700 cursor-pointer"
                >
                  Resumen Ejecutivo (7 cols)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {EXPORT_COLUMNS_CATALOG.map((col) => {
                const checked = exportColumns.includes(col.key);
                return (
                  <label
                    key={col.key}
                    className={`flex items-center gap-2 p-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'bg-amber-500/10 border-amber-500/40 text-amber-200 font-medium'
                        : 'bg-slate-950/60 border-slate-800 text-slate-400'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleExportColumn(col.key)}
                      className="accent-amber-500 rounded"
                    />
                    <span className="truncate">{col.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end items-center gap-3 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setShowExportPanel(false)}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-lg"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleCustomExport}
              disabled={isExporting}
              className="px-5 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold rounded-lg shadow-lg shadow-amber-950/30 cursor-pointer"
            >
              {isExporting
                ? 'Generando archivo...'
                : `Descargar Reporte Personalizado (.${exportFormat.toUpperCase()})`}
            </button>
          </div>
        </section>
      )}

      {/* Escenarios Reales de Auditoría (Presets Rápidos) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Casos de Uso y Escenarios Frecuentes de Auditoría
          </span>
          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="text-xs text-amber-400 hover:text-amber-300 underline cursor-pointer"
            >
              Limpiar {activeFiltersCount} filtro(s) activo(s)
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {REAL_WORLD_PRESETS.map((preset) => {
            const isSelected = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                title={preset.desc}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-amber-600/20 text-amber-300 border-amber-500/60 shadow-sm'
                    : 'bg-slate-900/60 hover:bg-slate-800/80 text-slate-300 border-slate-800'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Barra Avanzada de Filtros Multi-Criterio */}
      <div className="bg-slate-900/50 p-4 rounded-xl border border-slate-800 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Búsqueda libre */}
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
              Búsqueda Forense (Usuario, RUT, IP, Archivo, Lote)
            </label>
            <input
              type="text"
              placeholder="Buscar por usuario, IP, acción o detalle..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500"
            />
          </div>

          {/* Módulo */}
          <div>
            <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
              Módulo del Sistema
            </label>
            <select
              value={filterModule}
              onChange={(e) => {
                setActivePreset('custom');
                setFilterModule(e.target.value);
              }}
              className="w-full bg-slate-950 border border-slate-800 text-xs text-slate-300 rounded-lg px-3 py-1.5 focus:outline-none focus:border-amber-500"
            >
              <option value="all">Todos los módulos</option>
              <option value="AUTENTICACION">Autenticación</option>
              <option value="INGESTA">Carga Masiva (Ingesta)</option>
              <option value="MAESTRO_PERSONAS">Maestro de Personas</option>
              <option value="USUARIOS">Gestión de Usuarios</option>
              <option value="AUDITORIA">Auditoría</option>
            </select>
          </div>

          {/* Acción Específica */}
          <div>
            <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
              Acción / Evento Específico
            </label>
            <select
              value={filterAction}
              onChange={(e) => {
                setActivePreset('custom');
                setFilterAction(e.target.value);
              }}
              className="w-full bg-slate-950 border border-slate-800 text-xs text-slate-300 rounded-lg px-3 py-1.5 focus:outline-none focus:border-amber-500"
            >
              <option value="all">Todas las acciones</option>
              <option value="DUPLICADOS">⚠️ Archivos Duplicados (Todos)</option>
              <option value="DETECCION_ARCHIVO_DUPLICADO">🔎 Detección Archivo Duplicado</option>
              <option value="RECARGA_ARCHIVO_DUPLICADO">🔄 Re-carga Archivo Duplicado</option>
              <option value="PROCESAR_CARGA_VIAJES">📊 Procesar Carga de Viajes</option>
              <option value="SINCRONIZAR_MAESTRO_PERSONAS">🏛️ Sincronizar Maestro Personas</option>
              <option value="LOGIN_EXITOSO">✅ Login Exitoso</option>
              <option value="LOGIN_FALLIDO">❌ Login Fallido</option>
              <option value="CUENTA_BLOQUEADA">🔒 Cuenta Bloqueada</option>
              <option value="CREAR_USUARIO">👤 Crear Usuario</option>
              <option value="ACTUALIZAR_USUARIO">✏️ Actualizar Usuario</option>
              <option value="EXPORTAR_AUDITORIA">📥 Exportar Auditoría</option>
            </select>
          </div>

          {/* Rol del Usuario */}
          <div>
            <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
              Rol Responsable
            </label>
            <select
              value={filterRole}
              onChange={(e) => {
                setActivePreset('custom');
                setFilterRole(e.target.value);
              }}
              className="w-full bg-slate-950 border border-slate-800 text-xs text-slate-300 rounded-lg px-3 py-1.5 focus:outline-none focus:border-amber-500"
            >
              <option value="all">Todos los roles</option>
              <option value="Administrador">Administrador</option>
              <option value="Cargador">Cargador</option>
              <option value="Consultor">Consultor</option>
              <option value="Sistema">Sistema / No autenticado</option>
            </select>
          </div>
        </div>

        {/* Segunda fila: Fechas, Severidad y Tamaño de página */}
        <div className="flex flex-wrap items-end justify-between gap-3 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
                Desde Fecha
              </label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
                Hasta Fecha
              </label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div className="flex items-center gap-1 pb-0.5">
              <button
                type="button"
                onClick={() => applyDateShortcut(0)}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                Hoy
              </button>
              <button
                type="button"
                onClick={() => applyDateShortcut(7)}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                7 días
              </button>
              <button
                type="button"
                onClick={() => applyDateShortcut(30)}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                30 días
              </button>
              {(dateFrom || dateTo) && (
                <button
                  type="button"
                  onClick={() => applyDateShortcut(null)}
                  className="px-2 py-1 rounded bg-rose-950/40 text-[11px] text-rose-300 border border-rose-800/40 cursor-pointer"
                >
                  ✕ Fechas
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Filtro por nivel de severidad */}
            <div className="flex items-center space-x-1">
              {[
                { id: 'all', label: 'Todos' },
                { id: 'success', label: 'Conforme' },
                { id: 'warning', label: 'Alerta' },
                { id: 'danger', label: 'Crítico' },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => {
                    setActivePreset('custom');
                    setFilterStatus(st.id);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold capitalize transition-all cursor-pointer ${
                    filterStatus === st.id
                      ? 'bg-amber-600 text-white'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Registros por página"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="bg-slate-950 border border-slate-800 text-xs text-slate-300 rounded-lg px-2.5 py-1 focus:outline-none focus:border-amber-500"
            >
              <option value={15}>15 por pág.</option>
              <option value={25}>25 por pág.</option>
              <option value={50}>50 por pág.</option>
              <option value={100}>100 por pág.</option>
            </select>
          </div>
        </div>
      </div>

      {/* FICHA FORENSE INTERACTIVA DEL EVENTO SELECCIONADO */}
      {selectedLog && (
        <section
          aria-label="Ficha forense del evento"
          className="p-5 bg-slate-900/90 border-2 border-sky-500/40 rounded-xl space-y-4 shadow-xl animate-in fade-in duration-200"
        >
          <div className="flex flex-wrap justify-between items-start gap-3 pb-3 border-b border-slate-800">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                  FICHA FORENSE · LOG-{selectedLog.id.slice(0, 8).toUpperCase()}
                </span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${getActionBadgeStyle(
                    selectedLog.action,
                    selectedLog.metadata
                  )}`}
                >
                  {selectedLog.module} · {selectedLog.action}
                </span>
                <span className="text-xs text-slate-400 font-mono">{selectedLog.timestamp}</span>
              </div>
              <p className="text-xs text-slate-200 font-medium mt-2">{selectedLog.details}</p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedLog(null)}
              className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs cursor-pointer"
            >
              Cerrar ficha ✕
            </button>
          </div>

          {/* Resumen de identidad, red y firma criptográfica */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
              <p className="text-[10px] text-slate-400 uppercase font-semibold">Actor Responsable</p>
              <p className="font-bold text-white mt-0.5">{selectedLog.user}</p>
              <p className="text-[11px] text-slate-400 font-mono">
                Rol: {selectedLog.role || 'Sistema'} · RUT: {selectedLog.rut}
              </p>
            </div>
            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
              <p className="text-[10px] text-slate-400 uppercase font-semibold">Origen de Red</p>
              <p className="font-bold text-sky-400 font-mono mt-0.5">{selectedLog.ip}</p>
              <p className="text-[11px] text-slate-400 truncate">
                Correo: {selectedLog.user_email || '—'}
              </p>
            </div>
            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
              <p className="text-[10px] text-slate-400 uppercase font-semibold">Firma de Integridad</p>
              <p className="font-bold text-emerald-400 font-mono mt-0.5">{selectedLog.hash}</p>
              <p className="text-[11px] text-slate-400 font-mono truncate" title={selectedLog.id}>
                UUID: {selectedLog.id}
              </p>
            </div>
            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
              <p className="text-[10px] text-slate-400 uppercase font-semibold">Estado y Severidad</p>
              <p
                className={`font-bold mt-0.5 ${
                  selectedLog.status === 'danger'
                    ? 'text-rose-400'
                    : selectedLog.status === 'warning'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }`}
              >
                {selectedLog.severity_label || selectedLog.resultado} ({selectedLog.resultado})
              </p>
              <p className="text-[11px] text-slate-400">Registro inmutable en BD</p>
            </div>
          </div>

          {/* Desglose Especial: Detección / Re-carga de Archivo Excel Duplicado */}
          {(selectedLog.action === 'DETECCION_ARCHIVO_DUPLICADO' ||
            selectedLog.action === 'RECARGA_ARCHIVO_DUPLICADO' ||
            selectedLog.metadata?.es_archivo_duplicado) && (
            <div className="p-4 bg-amber-950/25 border border-amber-500/40 rounded-xl space-y-3">
              <div className="flex flex-wrap justify-between items-center gap-2">
                <h4 className="text-xs font-bold text-amber-300 uppercase tracking-wider">
                  ⚠️ Análisis Forense de Duplicidad de Nómina Excel (5 Dimensiones Evaluadas)
                </h4>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-amber-500/20 text-amber-200 border border-amber-500/40">
                  Tipo: {selectedLog.metadata?.tipo_duplicidad || 'DUPLICADO'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                  <span className="text-[10px] text-slate-400 block">Archivo Subido</span>
                  <strong className="text-white font-mono">
                    {selectedLog.metadata?.nombre_archivo || '—'}
                  </strong>
                </div>
                <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                  <span className="text-[10px] text-slate-400 block">Archivo Previo Coincidente</span>
                  <strong className="text-amber-300 font-mono">
                    {selectedLog.metadata?.archivo_previo || selectedLog.metadata?.nombre_archivo || '—'}
                  </strong>
                </div>
                <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                  <span className="text-[10px] text-slate-400 block">Lote Previo / Hash Contenido</span>
                  <strong className="text-sky-300 font-mono">
                    Lote #{String(selectedLog.metadata?.lote_previo_id || '').slice(0, 8) || '—'} ·{' '}
                    {String(
                      selectedLog.metadata?.file_fingerprint?.content_hash || ''
                    ).slice(0, 10)}
                    ...
                  </strong>
                </div>
              </div>

              {(selectedLog.metadata?.checks_duplicidad ||
                selectedLog.metadata?.duplicate_warning?.checks) && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                  {Object.entries(
                    selectedLog.metadata?.checks_duplicidad ||
                      selectedLog.metadata?.duplicate_warning?.checks ||
                      {}
                  ).map(([checkKey, val]) => (
                    <div
                      key={checkKey}
                      className="p-2 bg-slate-950/70 border border-slate-800 rounded text-center"
                    >
                      <p className="text-[10px] text-slate-400 truncate">
                        {checkKey.replace(/_/g, ' ')}
                      </p>
                      <p className={`font-bold mt-0.5 ${val ? 'text-amber-400' : 'text-emerald-400'}`}>
                        {val ? 'Coincide (Sí)' : 'Distinto (No)'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Desglose Especial: Trazabilidad del Pipeline de Viajes */}
          {selectedLog.metadata?.pipeline_trace && (
            <div className="p-4 bg-slate-950/70 border border-slate-800 rounded-xl space-y-2">
              <h4 className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
                ⚙️ Métricas de las 4 Etapas del Pipeline Registradas
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="p-2.5 bg-slate-900/80 rounded border border-slate-800">
                  <span className="text-[10px] text-slate-400 block">1. Lectura Pandas</span>
                  <strong className="text-white">
                    {selectedLog.metadata.pipeline_trace.filas_leidas_excel} filas leídas
                  </strong>
                </div>
                <div className="p-2.5 bg-slate-900/80 rounded border border-slate-800">
                  <span className="text-[10px] text-slate-400 block">2. Módulo 11 (RUT)</span>
                  <strong className="text-emerald-400">
                    {selectedLog.metadata.pipeline_trace.aprobadas_modulo11} válidos
                  </strong>{' '}
                  / {selectedLog.metadata.pipeline_trace.rechazadas_modulo11} erróneos
                </div>
                <div className="p-2.5 bg-slate-900/80 rounded border border-slate-800">
                  <span className="text-[10px] text-slate-400 block">3. Cruce Maestro</span>
                  <strong className="text-sky-400">
                    {selectedLog.metadata.pipeline_trace.aprobadas_maestro_y_faena} habilitados
                  </strong>{' '}
                  / {selectedLog.metadata.pipeline_trace.rechazadas_maestro} rechazados
                </div>
                <div className="p-2.5 bg-slate-900/80 rounded border border-slate-800">
                  <span className="text-[10px] text-slate-400 block">4. Cifrado Fernet AES</span>
                  <strong className="text-amber-400">
                    {selectedLog.metadata.pipeline_trace.campos_pii_cifrados_fernet} campos PII
                  </strong>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Tabla Principal de Eventos de Auditoría */}
      <div className="border border-slate-800 bg-slate-900/50 rounded-xl overflow-hidden shadow-sm">
        <div className="px-4 py-2.5 bg-slate-950/60 border-b border-slate-800 flex flex-wrap justify-between items-center gap-2 text-xs text-slate-400">
          <span>
            Mostrando <strong className="text-white">{logs.length}</strong> de{' '}
            <strong className="text-white">{pagination.total}</strong> eventos · Haz clic en cualquier fila para abrir su{' '}
            <span className="text-sky-400 font-semibold">Ficha Forense</span>
          </span>
          {selectedIds.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold text-[11px]">
                {selectedIds.length} fila(s) seleccionada(s)
              </span>
              <button
                type="button"
                onClick={() => {
                  setExportScope('selected');
                  setShowExportPanel(true);
                }}
                className="text-amber-400 hover:text-amber-300 underline text-[11px] cursor-pointer"
              >
                Exportar selección
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="text-slate-400 hover:text-white text-[11px] cursor-pointer"
              >
                Limpiar
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-300">
            <thead className="bg-slate-950/80 text-[10px] uppercase font-semibold text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-3 w-8">
                  <input
                    type="checkbox"
                    aria-label="Seleccionar todos los eventos visibles"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="accent-amber-500 rounded cursor-pointer"
                  />
                </th>
                <th className="p-3">ID Evento</th>
                <th className="p-3">Fecha / Hora</th>
                <th className="p-3">Usuario / Origen</th>
                <th className="p-3">Módulo & Acción</th>
                <th className="p-3">Detalle Operativo</th>
                <th className="p-3">Firma Criptográfica</th>
                <th className="p-3 text-right">Nivel / Ficha</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {loading ? (
                <tr>
                  <td colSpan="8" className="p-8 text-center text-slate-500">
                    <div className="flex items-center justify-center space-x-2">
                      <svg
                        className="w-4 h-4 text-amber-500 animate-spin"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                        />
                      </svg>
                      <span>Cargando pistas de auditoría desde PostgreSQL...</span>
                    </div>
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan="8" className="p-8 text-center text-slate-500">
                    No se encontraron registros de auditoría que coincidan con los filtros aplicados.
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const isRowSelected = selectedIds.includes(log.id);
                  const isInspectOpen = selectedLog?.id === log.id;
                  const isDupEvent =
                    log.action === 'DETECCION_ARCHIVO_DUPLICADO' ||
                    log.action === 'RECARGA_ARCHIVO_DUPLICADO' ||
                    Boolean(log.metadata?.es_archivo_duplicado);

                  return (
                    <tr
                      key={log.id}
                      onClick={() => setSelectedLog(isInspectOpen ? null : log)}
                      className={`transition-colors cursor-pointer ${
                        isInspectOpen
                          ? 'bg-sky-500/10'
                          : isRowSelected
                            ? 'bg-amber-500/10'
                            : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td
                        className="p-3"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isRowSelected}
                          onChange={() => toggleSelectRow(log.id)}
                          aria-label={`Seleccionar evento ${log.id.slice(0, 8)}`}
                          className="accent-amber-500 rounded cursor-pointer"
                        />
                      </td>
                      <td className="p-3 font-mono font-bold text-amber-400 text-[11px]" title={log.id}>
                        LOG-{log.id.slice(0, 8).toUpperCase()}
                      </td>
                      <td className="p-3 text-slate-400 whitespace-nowrap text-[11px] font-mono">
                        {log.timestamp}
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="font-semibold text-white">{log.user}</p>
                          {log.role && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[9px] text-slate-300 border border-slate-700">
                              {log.role}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-slate-400 font-mono">
                          RUT: {log.rut} · IP: {log.ip}
                        </p>
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300 font-medium border border-slate-700">
                            {log.module}
                          </span>
                          {isDupEvent && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-[9px] font-mono font-bold text-amber-300 border border-amber-500/40">
                              ⚠️ DUPLICADO
                            </span>
                          )}
                        </div>
                        <p className="text-slate-200 font-medium mt-1 font-mono text-[11px]">
                          {log.action}
                        </p>
                      </td>
                      <td className="p-3 text-slate-300 max-w-md text-[11px] leading-relaxed">
                        <p>{log.details}</p>
                        {log.metadata?.nombre_archivo && (
                          <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-slate-950 text-[10px] font-mono text-slate-400 border border-slate-800">
                            📄 {log.metadata.nombre_archivo}
                          </span>
                        )}
                      </td>
                      <td className="p-3 font-mono text-[10px] text-slate-500 whitespace-nowrap">
                        {log.hash}
                      </td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <div className="flex flex-col items-end gap-1">
                          {log.status === 'success' && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                              ● Conforme
                            </span>
                          )}
                          {log.status === 'warning' && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
                              ● Advertencia
                            </span>
                          )}
                          {log.status === 'danger' && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/10 text-rose-400 border border-rose-500/30">
                              ● Crítico
                            </span>
                          )}
                          <span className="text-[10px] text-sky-400 hover:underline">
                            {isInspectOpen ? 'Ocultar ficha' : 'Ficha forense →'}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Paginación */}
        {pagination.pages > 1 && (
          <div className="p-3 bg-slate-950/80 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              Mostrando {logs.length} de {pagination.total} eventos registrados
            </span>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => handlePageChange(pagination.page - 1)}
                disabled={pagination.page <= 1}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Anterior
              </button>
              <span className="px-2 font-medium text-slate-300">
                Página {pagination.page} de {pagination.pages}
              </span>
              <button
                type="button"
                onClick={() => handlePageChange(pagination.page + 1)}
                disabled={pagination.page >= pagination.pages}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Siguiente
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AuditView;
