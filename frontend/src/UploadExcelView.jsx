import React, { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  getMasterPeople,
  getUploadHeaders,
  importMasterPeople,
  processUpload,
  processUploadCorrections,
} from './api';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CSV_MIMES = new Set(['text/csv', 'application/csv', 'application/vnd.ms-excel']);
const STEP3_ROWS_PER_PAGE = 25;

function formatFileSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function validateRutModulo11Client(val) {
  const raw = String(val ?? '').trim();
  if (!raw) {
    return {
      isEmpty: true,
      isValid: false,
      expectedDv: null,
      suggestedRut: null,
      reason: 'RUT vacío',
    };
  }
  const clean = raw.toUpperCase().replace(/[^0-9K]/g, '');
  if (clean.length < 2) {
    return {
      isEmpty: false,
      isValid: false,
      expectedDv: null,
      suggestedRut: null,
      reason: 'Longitud insuficiente',
    };
  }
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  if (!/^\d+$/.test(body) || body.length < 7 || body.length > 8) {
    return {
      isEmpty: false,
      isValid: false,
      expectedDv: null,
      suggestedRut: null,
      reason: 'Cuerpo numérico inválido',
    };
  }
  let sum = 0;
  let multiplier = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  const remainder = 11 - (sum % 11);
  const expectedDv = remainder === 11 ? '0' : remainder === 10 ? 'K' : String(remainder);
  const isValid = dv === expectedDv;
  return {
    isEmpty: false,
    isValid,
    expectedDv,
    suggestedRut: isValid ? null : `${body}-${expectedDv}`,
    reason: isValid ? '' : `DV incorrecto (esperado: -${expectedDv})`,
  };
}

function escapeCsvCell(value) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadRejectedCsv(items, fileName = 'filas_rechazadas.csv') {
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

function cleanDisplayValue(val) {
  if (val === null || val === undefined || val === '') return '';
  const text = String(val).trim();
  if (text.length === 19 && (text.endsWith(' 00:00:00') || text.endsWith('T00:00:00'))) {
    return text.slice(0, 10);
  }
  return text;
}

export function classifyFlightDateClient(val) {
  const raw = cleanDisplayValue(val);
  if (!raw || raw === '—') {
    return { normalized: '—', formatType: 'No informada' };
  }
  const lower = raw.toLowerCase();

  if (
    lower.includes(' al ') ||
    lower.includes('ida') ||
    lower.includes('regreso') ||
    lower.includes('vuelta') ||
    /\d{2,4}[-/]\d{2}[-/]\d{2,4}\s*[-–/]\s*\d{2,4}[-/]\d{2}[-/]\d{2,4}/.test(raw)
  ) {
    return { normalized: raw, formatType: 'Ciclo Ida y Regreso (Turno)' };
  }

  if (
    lower.includes('charter') ||
    lower.includes('chárter') ||
    lower.includes('vuelo') ||
    /\b(la|sky|ja|h2)[-\s]?\d{2,4}\b/i.test(raw)
  ) {
    return { normalized: raw, formatType: 'Vuelo Chárter / Comercial asignado' };
  }

  if (/\b(am|pm|mañana|manana|tarde|noche|diurno|nocturno)\b/i.test(raw)) {
    return { normalized: raw, formatType: 'Solicitud por tramo horario (AM/PM)' };
  }

  const dtIso = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}:\d{2})(?::\d{2})?$/);
  if (dtIso) {
    const [, y, m, d, hhmm] = dtIso;
    if (hhmm === '00:00') {
      return { normalized: `${y}-${m}-${d}`, formatType: 'Solicitud de emisión (Solo fecha)' };
    }
    return {
      normalized: `${y}-${m}-${d} ${hhmm}`,
      formatType: 'Vuelo comercial/chárter (Fecha y hora)',
    };
  }

  const dtCl = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})\s+(\d{2}:\d{2})(?::\d{2})?$/);
  if (dtCl) {
    const [, d, m, y, hhmm] = dtCl;
    if (hhmm === '00:00') {
      return { normalized: `${y}-${m}-${d}`, formatType: 'Solicitud de emisión (Solo fecha)' };
    }
    return {
      normalized: `${y}-${m}-${d} ${hhmm}`,
      formatType: 'Vuelo comercial/chárter (Fecha y hora)',
    };
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { normalized: raw, formatType: 'Solicitud de emisión (Solo fecha)' };
  }

  const dClOnly = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (dClOnly) {
    const [, d, m, y] = dClOnly;
    return { normalized: `${y}-${m}-${d}`, formatType: 'Solicitud de emisión (Solo fecha)' };
  }

  return { normalized: raw, formatType: 'Formato de fecha de contratista' };
}

const INITIAL_MAPPING = {
  map_rut: '',
  map_nombre: '',
  map_fecha_vuelo: '',
  map_origen: '',
  map_destino: '',
  map_aerolinea: '',
  map_turno: '',
  map_telefono: '',
  map_anotaciones: '',
};

const STANDARD_HEADER_ALIASES = {
  map_rut: new Set(['rut', 'rut_pasajero', 'rut pasajero', 'rut_trabajador', 'rut trabajador']),
  map_nombre: new Set([
    'nombre_completo',
    'nombre completo',
    'nombre_trabajador',
    'nombre trabajador',
    'nombre_pasajero',
    'nombre pasajero',
    'nombre',
  ]),
  map_fecha_vuelo: new Set(['fecha_vuelo', 'fecha vuelo', 'fecha_de_vuelo', 'fecha de vuelo']),
  map_origen: new Set(['origen', 'origen_vuelo', 'aeropuerto_origen']),
  map_destino: new Set(['destino', 'destino_vuelo', 'aeropuerto_destino']),
  map_aerolinea: new Set(['aerolinea', 'aerolínea', 'aerolinea_vuelo']),
  map_turno: new Set(['turno', 'turno_trabajo', 'jornada_turno']),
  map_telefono: new Set([
    'telefono_contacto',
    'teléfono_contacto',
    'telefono contacto',
    'teléfono contacto',
    'telefono',
    'teléfono',
  ]),
  map_anotaciones: new Set(['anotaciones', 'observaciones', 'notas']),
};

function autoDetectStandardColumns(headersList) {
  const detected = { ...INITIAL_MAPPING };
  const usedHeaders = new Set();

  Object.entries(STANDARD_HEADER_ALIASES).forEach(([fieldKey, aliasSet]) => {
    const match = headersList.find(
      (h) => !usedHeaders.has(h) && aliasSet.has(String(h).trim().toLowerCase())
    );
    if (match) {
      detected[fieldKey] = match;
      usedHeaders.add(match);
    }
  });

  return detected;
}

const OPTIONAL_TRAVEL_FIELDS = [
  {
    key: 'map_origen',
    label: 'Origen (SCL / Ciudad)',
    shortLabel: 'Origen',
    badge: '🛫 Ruta Origen',
    desc: 'Ciudad o aeropuerto de salida (ej: SCL, IQQ, CCP, LSC).',
  },
  {
    key: 'map_destino',
    label: 'Destino (CJC / ANF / Faena)',
    shortLabel: 'Destino',
    badge: '🛬 Ruta Destino',
    desc: 'Aeropuerto o aeródromo de destino minero (ej: CJC Calama, ANF Antofagasta).',
  },
  {
    key: 'map_aerolinea',
    label: 'Aerolínea (LATAM / SKY / Chárter)',
    shortLabel: 'Aerolínea',
    badge: '✈️ Operador Aéreo',
    desc: 'Línea aérea comercial o servicio de vuelo chárter asignado.',
  },
  {
    key: 'map_turno',
    label: 'Turno (7x7 / 14x14 / 4x3)',
    shortLabel: 'Turno',
    badge: '🔄 Régimen Turno',
    desc: 'Sistema de jornada rotativa minera autorizada por contrato.',
  },
  {
    key: 'map_telefono',
    label: 'Teléfono de Contacto',
    shortLabel: 'Teléfono',
    badge: '📱 Contacto',
    desc: 'Teléfono móvil del pasajero para envío de boarding pass o alertas.',
  },
  {
    key: 'map_anotaciones',
    label: 'Anotaciones / Observaciones',
    shortLabel: 'Anotaciones',
    badge: '📝 Glosa / Notas',
    desc: 'Requerimientos de equipaje, coordinación de bus o notas operativas.',
  },
];

export default function UploadExcelView({ role }) {
  const isAdmin = role === 'Administrador';
  const { faena } = useOutletContext();

  const [currentStep, setCurrentStep] = useState(1);
  const [file, setFile] = useState(null);
  const [headers, setHeaders] = useState([]);
  const [fileSummary, setFileSummary] = useState(null);
  const [fileFingerprint, setFileFingerprint] = useState(null);
  const [duplicateWarning, setDuplicateWarning] = useState(null);
  const [confirmDuplicateUpload, setConfirmDuplicateUpload] = useState(false);
  const [columnSamples, setColumnSamples] = useState({});
  const [previewRows, setPreviewRows] = useState([]);
  const [allRows, setAllRows] = useState([]);
  const [rowEdits, setRowEdits] = useState({});
  const [showOnlyStep3Errors, setShowOnlyStep3Errors] = useState(false);
  const [step3Page, setStep3Page] = useState(1);
  const [mapping, setMapping] = useState(INITIAL_MAPPING);
  const [autoDetectedFields, setAutoDetectedFields] = useState({});
  const [result, setResult] = useState(null);
  const [rejectedDrafts, setRejectedDrafts] = useState({});
  const [reprocessing, setReprocessing] = useState(false);
  const [correctionResult, setCorrectionResult] = useState(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [masterData, setMasterData] = useState({ results: [], pagination: { page: 1, pages: 0, total: 0 } });
  const [masterFilters, setMasterFilters] = useState({ search: '', estado: '', page: 1, page_size: 25 });

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const clearUploadWorkflowState = () => {
    setHeaders([]);
    setFileSummary(null);
    setFileFingerprint(null);
    setDuplicateWarning(null);
    setConfirmDuplicateUpload(false);
    setColumnSamples({});
    setPreviewRows([]);
    setAllRows([]);
    setRowEdits({});
    setShowOnlyStep3Errors(false);
    setStep3Page(1);
    setMapping(INITIAL_MAPPING);
    setAutoDetectedFields({});
    setResult(null);
    setRejectedDrafts({});
    setCorrectionResult(null);
    setCurrentStep(1);
  };

  const rejectFile = (title, message) => {
    setFile(null);
    clearUploadWorkflowState();
    setError(message);
    setToast({ type: 'error', title, message });
  };

  const selectFile = (candidate) => {
    if (!candidate) return;

    if (candidate.size === 0) {
      return rejectFile('Archivo vacío', 'El archivo seleccionado está vacío (0 bytes).');
    }

    if (candidate.size > MAX_FILE_SIZE) {
      return rejectFile(
        'Límite de tamaño excedido',
        `El archivo (${formatFileSize(candidate.size)}) supera el límite de 10 MB.`
      );
    }

    const lowerName = candidate.name.toLowerCase();
    const hasXlsxExt = lowerName.endsWith('.xlsx');
    const hasCsvExt = lowerName.endsWith('.csv');
    const validXLSX = hasXlsxExt && (!candidate.type || candidate.type === XLSX_MIME);
    const validCSV = hasCsvExt && (!candidate.type || CSV_MIMES.has(candidate.type));

    if (isAdmin) {
      if (!validXLSX && !validCSV) {
        return rejectFile(
          'Formato no permitido',
          'Solo se permiten archivos CSV o XLSX estandarizados.'
        );
      }
    } else if (!validXLSX) {
      return rejectFile(
        'Formato no permitido',
        'Solo se permiten planillas Excel (.xlsx).'
      );
    }

    setFile(candidate);
    clearUploadWorkflowState();
    setError('');
    setToast(null);
  };

  const handleDragOver = (e) => { e.preventDefault(); setIsDragging(true); };
  const handleDragLeave = (e) => { e.preventDefault(); setIsDragging(false); };
  const handleDrop = (e) => { e.preventDefault(); setIsDragging(false); selectFile(e.dataTransfer.files[0]); };

  const resetForm = () => {
    setFile(null);
    clearUploadWorkflowState();
    setError('');
    setToast(null);
  };

  const buildRejectedDraftsMap = (errorsList = []) => {
    const nextDrafts = {};
    errorsList.forEach((item) => {
      if (item?.fila === undefined || item?.fila === null) return;
      nextDrafts[item.fila] = {
        fila: item.fila,
        rut: item.rut_ingresado === '—' ? '' : String(item.rut_ingresado ?? ''),
        nombre: item.nombre_ingresado === '—' ? '' : String(item.nombre_ingresado ?? ''),
        fecha_vuelo: item.fecha_vuelo === '—' ? '' : String(item.fecha_vuelo ?? ''),
        origen: item.origen === '—' ? '' : String(item.origen ?? ''),
        destino: item.destino === '—' ? '' : String(item.destino ?? ''),
        aerolinea: item.aerolinea === '—' ? '' : String(item.aerolinea ?? ''),
        turno: item.turno === '—' ? '' : String(item.turno ?? ''),
        telefono_contacto:
          item.telefono_contacto === '—' ? '' : String(item.telefono_contacto ?? ''),
        anotaciones: item.anotaciones === '—' ? '' : String(item.anotaciones ?? ''),
        datos_dinamicos: item.datos_dinamicos || {},
      };
    });
    return nextDrafts;
  };

  const readHeaders = async () => {
    if (!file) return;
    setLoading(true);
    setError('');
    setToast(null);
    try {
      const response = await getUploadHeaders(file);
      const data = response.data || {};
      const detectedHeaders = data.headers || [];
      const detectedMap = autoDetectStandardColumns(detectedHeaders);
      const dupWarn = data.duplicate_warning || null;
      const incomingAllRows =
        Array.isArray(data.all_rows) && data.all_rows.length > 0
          ? data.all_rows
          : data.preview_rows || [];
      setHeaders(detectedHeaders);
      setFileSummary(data.file_summary || null);
      setFileFingerprint(data.file_fingerprint || null);
      setDuplicateWarning(dupWarn);
      setConfirmDuplicateUpload(false);
      setColumnSamples(data.column_samples || {});
      setPreviewRows(data.preview_rows || []);
      setAllRows(incomingAllRows);
      setRowEdits({});
      setShowOnlyStep3Errors(false);
      setStep3Page(1);
      setMapping(detectedMap);
      setAutoDetectedFields(detectedMap);
      if (dupWarn?.detected) {
        setToast({
          type: 'warning',
          title: dupWarn.title || 'Archivo previamente cargado detectado',
          message: dupWarn.message,
        });
      }
      setCurrentStep(2);
    } catch (requestError) {
      setError(requestError.message);
      setToast({ type: 'error', title: 'Error al leer archivo', message: requestError.message });
    } finally {
      setLoading(false);
    }
  };

  const submit = async () => {
    if (!canSubmit || loading) return;
    setLoading(true);
    setError('');
    setToast(null);
    try {
      const payloadMapping = {
        map_rut: mapping.map_rut,
        map_nombre: mapping.map_nombre,
        ...(mapping.map_fecha_vuelo && mapping.map_fecha_vuelo !== '__NONE__'
          ? { map_fecha_vuelo: mapping.map_fecha_vuelo }
          : {}),
      };
      OPTIONAL_TRAVEL_FIELDS.forEach(({ key }) => {
        if (mapping[key] && mapping[key] !== '__NONE__') {
          payloadMapping[key] = mapping[key];
        }
      });
      const response = isAdmin
        ? await importMasterPeople(file)
        : await processUpload(file, payloadMapping, rowEdits);
      const resData = response.data;
      setResult(resData);
      if (!isAdmin) {
        setRejectedDrafts(buildRejectedDraftsMap(resData?.detalle_errores || []));
        setCorrectionResult(null);
      }
      if (isAdmin) {
        await loadMasterPeople();
      } else {
        setCurrentStep(4);
      }
    } catch (requestError) {
      setError(requestError.message);
      setToast({ title: 'Error al procesar archivo', message: requestError.message });
    } finally {
      setLoading(false);
    }
  };

  const updateStep3Cell = (fila, colName, value) => {
    if (!colName) return;
    setRowEdits((prev) => ({
      ...prev,
      [fila]: {
        ...prev[fila],
        [colName]: value,
      },
    }));
  };

  const getStep3CellValue = (row, colName) => {
    if (!colName) return '';
    const editedRow = rowEdits[row.fila];
    if (editedRow && Object.prototype.hasOwnProperty.call(editedRow, colName)) {
      return String(editedRow[colName] ?? '');
    }
    return cleanDisplayValue(row.data?.[colName]);
  };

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
    const pendingErrors = (result?.detalle_errores || []).filter((item) => !item.corregido);
    if (pendingErrors.length === 0 || reprocessing) return;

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
      .filter((row) => row.rut || row.nombre);

    if (payloadRows.length === 0) return;

    setReprocessing(true);
    setError('');
    try {
      const response = await processUploadCorrections(payloadRows, result?.lote_id || null);
      const corrData = response.data || {};
      const fixedSet = new Set(corrData.filas_corregidas || []);
      const stillErrorsMap = new Map(
        (corrData.detalle_errores || []).map((errItem) => [errItem.fila, errItem])
      );

      setResult((prev) => {
        if (!prev) return prev;
        const updatedErrors = (prev.detalle_errores || []).map((errItem) => {
          if (fixedSet.has(errItem.fila)) {
            return {
              ...errItem,
              corregido: true,
              lote_correccion_id: corrData.lote_id,
              rut_ingresado: rejectedDrafts[errItem.fila]?.rut || errItem.rut_ingresado,
              nombre_ingresado: rejectedDrafts[errItem.fila]?.nombre || errItem.nombre_ingresado,
            };
          }
          if (stillErrorsMap.has(errItem.fila)) {
            return { ...stillErrorsMap.get(errItem.fila), corregido: false };
          }
          return errItem;
        });
        return {
          ...prev,
          detalle_errores: updatedErrors,
        };
      });

      setRejectedDrafts((prev) => {
        const next = { ...prev };
        (corrData.detalle_errores || []).forEach((errItem) => {
          next[errItem.fila] = {
            ...(next[errItem.fila] || { fila: errItem.fila }),
            rut: errItem.rut_ingresado === '—' ? '' : String(errItem.rut_ingresado ?? ''),
            nombre: errItem.nombre_ingresado === '—' ? '' : String(errItem.nombre_ingresado ?? ''),
          };
        });
        return next;
      });

      setCorrectionResult(corrData);
      if (fixedSet.size > 0) {
        setToast({
          type: 'warning',
          title: 'Subsanación procesada',
          message: `Se aprobaron e insertaron ${fixedSet.size} fila(s) corregida(s) en el Lote ${corrData.lote_id}.`,
        });
      } else {
        setToast({
          type: 'error',
          title: 'Persisten errores en filas corregidas',
          message: 'Revisa los motivos actualizados en las filas que aún no superaron la validación.',
        });
      }
    } catch (requestError) {
      setError(requestError.message);
      setToast({
        type: 'error',
        title: 'Error al reprocesar filas',
        message: requestError.message,
      });
    } finally {
      setReprocessing(false);
    }
  };

  const loadMasterPeople = async (filters = { ...masterFilters, faena }) => {
    setLoading(true);
    try {
      const response = await getMasterPeople(filters);
      setMasterData(response.data);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) loadMasterPeople({ ...masterFilters, faena, page: 1 });
  }, [isAdmin, faena]);

  const updateMasterFilter = (key, value) => {
    const nextPage = key === 'page' ? Number(value) : 1;
    const next = { ...masterFilters, [key]: value, page: nextPage };
    setMasterFilters(next);
    loadMasterPeople({ ...next, faena, page: nextPage });
  };

  const requiresFechaMapping = headers.length >= 3;
  const isFechaMappedOrSkipped = !requiresFechaMapping || Boolean(mapping.map_fecha_vuelo);
  const isMappingComplete = Boolean(mapping.map_rut && mapping.map_nombre && isFechaMappedOrSkipped);

  const selectedRealColumns = [
    mapping.map_rut,
    mapping.map_nombre,
    mapping.map_fecha_vuelo && mapping.map_fecha_vuelo !== '__NONE__' ? mapping.map_fecha_vuelo : null,
    ...OPTIONAL_TRAVEL_FIELDS.map(({ key }) =>
      mapping[key] && mapping[key] !== '__NONE__' ? mapping[key] : null
    ),
  ].filter(Boolean);
  const isSameColumnSelected = new Set(selectedRealColumns).size !== selectedRealColumns.length;
  const isMappingValid = Boolean(isMappingComplete && !isSameColumnSelected);
  const activeDupWarning = result?.duplicate_warning || duplicateWarning;
  const isDuplicateDetected = Boolean(!isAdmin && activeDupWarning?.detected);
  const canSubmit = isAdmin
    ? Boolean(file)
    : Boolean(
        file &&
          headers.length > 0 &&
          isMappingValid &&
          (!isDuplicateDetected || confirmDuplicateUpload)
      );

  const activeFechaCol =
    mapping.map_fecha_vuelo && mapping.map_fecha_vuelo !== '__NONE__' ? mapping.map_fecha_vuelo : '';
  const mappedHeadersSet = new Set(selectedRealColumns);
  const dynamicColumns = headers.filter((h) => !mappedHeadersSet.has(h));

  const sourceRowsStep3 = allRows.length > 0 ? allRows : previewRows;
  const step3RowsAnnotated = sourceRowsStep3.map((row) => {
    const rutVal = getStep3CellValue(row, mapping.map_rut);
    const nombreVal = getStep3CellValue(row, mapping.map_nombre);
    const rawFechaVal = activeFechaCol ? getStep3CellValue(row, activeFechaCol) : '';
    const rutCheck = validateRutModulo11Client(rutVal);
    const hasMissingNombre = !nombreVal;
    const hasRowError = !rutCheck.isValid || hasMissingNombre;
    return {
      row,
      rutVal,
      nombreVal,
      rawFechaVal,
      fechaInfo: classifyFlightDateClient(rawFechaVal),
      rutCheck,
      hasMissingNombre,
      hasRowError,
    };
  });
  const step3ErrorCount = step3RowsAnnotated.filter((item) => item.hasRowError).length;
  const visibleStep3Rows = showOnlyStep3Errors
    ? step3RowsAnnotated.filter((item) => item.hasRowError)
    : step3RowsAnnotated;
  const step3TotalPages = Math.max(1, Math.ceil(visibleStep3Rows.length / STEP3_ROWS_PER_PAGE));
  const safeStep3Page = Math.min(step3Page, step3TotalPages);
  const paginatedStep3Rows = visibleStep3Rows.slice(
    (safeStep3Page - 1) * STEP3_ROWS_PER_PAGE,
    safeStep3Page * STEP3_ROWS_PER_PAGE
  );
  const editedCellsCount = Object.values(rowEdits).reduce(
    (acc, cols) => acc + Object.keys(cols || {}).length,
    0
  );

  const stepperSteps = [
    { num: 1, title: '1. Archivo Excel', desc: 'Subida e inspección' },
    { num: 2, title: '2. Comparar Encabezados', desc: 'Mapeo con muestras reales' },
    { num: 3, title: '3. Vista Previa Tabla', desc: 'Estructura final a subir' },
    { num: 4, title: '4. Pipeline y Resultado', desc: 'Trazabilidad y resumen' },
  ];

  return (
    <section className="space-y-6 max-w-5xl mx-auto relative">
      {toast && (
        <aside
          role="alert"
          className={`fixed top-4 left-4 right-4 sm:left-auto sm:top-6 sm:right-6 sm:max-w-md z-50 bg-slate-900 border-l-4 rounded-xl shadow-2xl p-4 flex items-start gap-3 animate-in fade-in slide-in-from-top-2 ${
            toast.type === 'warning'
              ? 'border-amber-500 border border-amber-500/40'
              : 'border-rose-500 border border-rose-500/30'
          }`}
        >
          <div
            className={`flex-shrink-0 mt-0.5 ${
              toast.type === 'warning' ? 'text-amber-400' : 'text-rose-400'
            }`}
          >
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
              <path
                fillRule="evenodd"
                d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <div className="flex-1">
            <h4 className="text-xs font-bold text-white">{toast.title}</h4>
            <p
              className={`text-xs mt-0.5 ${
                toast.type === 'warning' ? 'text-amber-200/90' : 'text-rose-200/90'
              }`}
            >
              {toast.message}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white ml-1 text-xs"
            aria-label="Cerrar alerta"
          >
            ✕
          </button>
        </aside>
      )}

      <header className="pb-4 border-b border-slate-800 flex flex-wrap justify-between items-center gap-4">
        <div>
          <h2 className="text-xl font-bold text-white">
            {isAdmin ? 'Mantenedor masivo de personas' : 'Asistente de Carga de Nóminas de Pasajes'}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {isAdmin
              ? 'Sincroniza el maestro de trabajadores mediante CSV o Excel.'
              : 'Flujo guiado paso a paso con inspección, comparación visual de encabezados, previsualización y trazabilidad del pipeline.'}
          </p>
        </div>
        {!isAdmin && file && (
          <button
            type="button"
            onClick={resetForm}
            className="text-xs px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg transition-colors border border-slate-700"
          >
            Reiniciar proceso
          </button>
        )}
      </header>

      {/* Stepper Visual en 4 Etapas (Solo Cargador) */}
      {!isAdmin && (
        <nav aria-label="Progreso del asistente de carga" className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
          <ol className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {stepperSteps.map((st) => {
              const isActive = currentStep === st.num;
              const isDone = currentStep > st.num || (result && st.num <= 4);
              const canClick =
                (st.num === 1) ||
                (st.num === 2 && headers.length > 0) ||
                (st.num === 3 && isMappingValid) ||
                (st.num === 4 && result);

              return (
                <li
                  key={st.num}
                  onClick={() => canClick && setCurrentStep(st.num)}
                  className={`p-3 rounded-lg border text-left transition-all ${
                    canClick ? 'cursor-pointer hover:border-slate-600' : 'cursor-not-allowed opacity-60'
                  } ${
                    isActive
                      ? 'bg-amber-600/15 border-amber-500/80 shadow-md shadow-amber-950/20'
                      : isDone
                        ? 'bg-emerald-950/20 border-emerald-500/30 text-emerald-300'
                        : 'bg-slate-950/40 border-slate-800/80 text-slate-400'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        isActive
                          ? 'bg-amber-500 text-slate-950'
                          : isDone
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {isDone ? '✓' : st.num}
                    </span>
                    <span className={`text-xs font-bold ${isActive ? 'text-amber-400' : isDone ? 'text-emerald-400' : 'text-slate-300'}`}>
                      {st.title}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-1 pl-7 truncate">{st.desc}</p>
                </li>
              );
            })}
          </ol>
        </nav>
      )}

      {/* BANNER FORENSE DE DETECCIÓN DE ARCHIVO DUPLICADO / RE-SUBIDA (SOLO CARGADOR) */}
      {isDuplicateDetected && (
        <section
          role="region"
          aria-label="Alerta de archivo previamente cargado"
          className="p-5 bg-amber-950/30 border-2 border-amber-500/60 rounded-xl space-y-4 shadow-xl shadow-amber-950/20 animate-in fade-in duration-300"
        >
          <div className="flex flex-wrap justify-between items-start gap-3 pb-3 border-b border-amber-500/30">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300 text-lg flex-shrink-0">
                ⚠️
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-amber-300">
                    {activeDupWarning.title || 'Archivo Duplicado o Previamente Subido Detectado'}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-500/20 text-amber-200 border border-amber-400/40">
                    {activeDupWarning.match_type === 'EXACT_DUPLICATE'
                      ? 'DUPLICADO EXACTO (100%)'
                      : activeDupWarning.match_type === 'CONTENT_DUPLICATE_RENAMED'
                        ? 'MISMO CONTENIDO (DISTINTO NOMBRE)'
                        : activeDupWarning.match_type === 'SAME_NAME_AND_STRUCTURE_MODIFIED'
                          ? 'MISMA ESTRUCTURA (DATOS MODIFICADOS)'
                          : 'COINCIDENCIA DE NOMBRE'}
                  </span>
                </div>
                <p className="text-xs text-amber-100/90 mt-1 leading-relaxed">
                  {activeDupWarning.message}
                </p>
              </div>
            </div>
            {!result && (
              <button
                type="button"
                onClick={resetForm}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                Seleccionar otro archivo
              </button>
            )}
          </div>

          {/* Matriz de evaluación de las 5 dimensiones */}
          {activeDupWarning.checks && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase font-semibold">1. Nombre Archivo</p>
                <p
                  className={`text-xs font-bold mt-0.5 ${
                    activeDupWarning.checks.mismo_nombre_archivo ? 'text-amber-400' : 'text-sky-400'
                  }`}
                >
                  {activeDupWarning.checks.mismo_nombre_archivo
                    ? '⚠️ Nombre Idéntico'
                    : '🔄 Nombre Distinto'}
                </p>
                <p className="text-[10px] text-slate-400 truncate mt-0.5" title={file?.name}>
                  Actual: {file?.name || activeDupWarning.previous_upload?.nombre_archivo}
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase font-semibold">2. N° Columnas</p>
                <p
                  className={`text-xs font-bold mt-0.5 ${
                    activeDupWarning.checks.misma_cantidad_columnas ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {activeDupWarning.checks.misma_cantidad_columnas
                    ? `⚠️ Igual (${fileFingerprint?.total_columns ?? headers.length} cols)`
                    : '✓ Distinta cantidad'}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Previo: {activeDupWarning.previous_upload?.total_columns ?? '—'} columnas
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase font-semibold">3. Filas con Contenido</p>
                <p
                  className={`text-xs font-bold mt-0.5 ${
                    activeDupWarning.checks.misma_cantidad_filas_utiles ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {activeDupWarning.checks.misma_cantidad_filas_utiles
                    ? `⚠️ Igual (${fileFingerprint?.non_empty_rows ?? fileSummary?.non_empty_rows ?? 0} filas)`
                    : '✓ Distinta cantidad'}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Previo: {activeDupWarning.previous_upload?.non_empty_rows ?? '—'} filas útiles
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase font-semibold">4. Encabezados</p>
                <p
                  className={`text-xs font-bold mt-0.5 ${
                    activeDupWarning.checks.mismos_encabezados ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {activeDupWarning.checks.mismos_encabezados
                    ? '⚠️ 100% Idénticos'
                    : '✓ Estructura distinta'}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Esquema de columnas comparado
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg">
                <p className="text-[10px] text-slate-400 uppercase font-semibold">5. Contenido SHA-256</p>
                <p
                  className={`text-xs font-bold mt-0.5 ${
                    activeDupWarning.checks.mismo_contenido_sha256 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {activeDupWarning.checks.mismo_contenido_sha256
                    ? '🚨 Contenido Idéntico'
                    : '✏️ Celdas Modificadas'}
                </p>
                <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                  Hash: {(fileFingerprint?.content_hash || '').slice(0, 12) || 'calculado'}...
                </p>
              </div>
            </div>
          )}

          {/* Información del lote previo y cómo lo maneja la Auditoría */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {activeDupWarning.previous_upload && (
              <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg space-y-1">
                <p className="font-bold text-amber-300 flex items-center gap-1.5">
                  <span>🗂️</span> Referencia de Carga Histórica Detectada
                </p>
                <p className="text-[11px] text-slate-300">
                  Archivo previo:{' '}
                  <strong className="text-white font-mono">
                    {activeDupWarning.previous_upload.nombre_archivo}
                  </strong>{' '}
                  (Lote{' '}
                  <span className="font-mono text-amber-400">
                    #{String(activeDupWarning.previous_upload.lote_id || '').slice(0, 8)}
                  </span>
                  )
                </p>
                <p className="text-[11px] text-slate-400">
                  Fecha: <span className="text-slate-200">{activeDupWarning.previous_upload.fecha_carga}</span> ·
                  Cargador: <span className="text-slate-200">{activeDupWarning.previous_upload.cargador_email}</span> ·
                  Resultado: <span className="text-emerald-400">{activeDupWarning.previous_upload.filas_procesadas} aprobadas</span> /{' '}
                  <span className="text-rose-400">{activeDupWarning.previous_upload.filas_rechazadas} rechazadas</span>
                </p>
              </div>
            )}

            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg space-y-1">
              <p className="font-bold text-sky-300 flex items-center gap-1.5">
                <span>🛡️</span> Registro en Pistas de Auditoría (RegistroAuditoria)
              </p>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                {result
                  ? 'Se ha registrado la traza RECARGA_ARCHIVO_DUPLICADO y la marca de duplicidad en PROCESAR_CARGA_VIAJES con el hash SHA-256 y el vínculo al lote original.'
                  : 'El sistema ya registró el evento preventivo DETECCION_ARCHIVO_DUPLICADO en la auditoría. Si confirmas y procesas nuevamente el archivo, quedará asentado el evento RECARGA_ARCHIVO_DUPLICADO.'}
              </p>
            </div>
          </div>

          {/* Casilla de confirmación explícita para permitir el reprocesamiento */}
          {!result && (
            <label className="flex items-center gap-3 p-3 bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/30 rounded-lg cursor-pointer transition-colors">
              <input
                type="checkbox"
                checked={confirmDuplicateUpload}
                onChange={(e) => setConfirmDuplicateUpload(e.target.checked)}
                className="w-4 h-4 accent-amber-500 rounded cursor-pointer"
              />
              <span className="text-xs font-semibold text-amber-200">
                He verificado la alerta de duplicidad y confirmo que deseo reprocesar esta nómina dejando constancia en el registro de auditoría.
              </span>
            </label>
          )}
        </section>
      )}

      {/* VISTA DEL ADMINISTRADOR (MANTENEDOR MASIVO) */}
      {isAdmin && !result && (
        <>
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-xl p-10 text-center transition-all duration-200 ${
              isDragging
                ? 'border-amber-500 bg-amber-900/20 scale-[1.01]'
                : error && !file
                  ? 'border-rose-500/80 bg-rose-950/20'
                  : file
                    ? 'border-emerald-500/50 bg-emerald-950/10'
                    : 'border-slate-700 bg-slate-900/30'
            }`}
          >
            <p className="text-sm text-slate-300">
              Arrastra el archivo de nómina maestra aquí o{' '}
              <label className="text-amber-400 underline cursor-pointer">
                explora
                <input
                  type="file"
                  accept=".csv,.xlsx"
                  onChange={(e) => {
                    selectFile(e.target.files[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>
            </p>
            <p className="text-xs text-slate-500 mt-2">Máximo 10 MB · Archivos CSV o XLSX con campos rut, nombre_completo, faena, centro_costo</p>
          </div>

          {file && (
            <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl flex flex-wrap justify-between items-center gap-3">
              <div className="flex items-center gap-3">
                <span className="w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 flex items-center justify-center text-xs font-bold">
                  ✓
                </span>
                <div>
                  <p className="text-sm text-white font-medium">{file.name}</p>
                  <p className="text-[11px] text-slate-400">{formatFileSize(file.size)} · Archivo validado y listo para sincronizar</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={submit}
                  disabled={loading}
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-xs font-bold text-white rounded-lg transition-colors inline-flex items-center gap-2 shadow-lg shadow-amber-900/20"
                >
                  {loading && (
                    <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                  )}
                  {loading ? 'Sincronizando...' : 'Sincronizar nómina maestra'}
                </button>
                <button
                  type="button"
                  onClick={resetForm}
                  disabled={loading}
                  className="px-3 py-2 text-xs text-slate-400 hover:text-white transition-colors"
                >
                  Quitar
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* VISTA DEL CARGADOR (PASO 1: SUBIDA E INSPECCIÓN) */}
      {!isAdmin && currentStep === 1 && (
        <div className="space-y-6 animate-in fade-in duration-300">
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-xl p-10 text-center transition-all duration-200 ${
              isDragging
                ? 'border-amber-500 bg-amber-900/20 scale-[1.01]'
                : error && !file
                  ? 'border-rose-500/80 bg-rose-950/20'
                  : file
                    ? 'border-emerald-500/50 bg-emerald-950/10'
                    : 'border-slate-700 bg-slate-900/30'
            }`}
          >
            <div className="mx-auto w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 text-xl mb-3">
              📁
            </div>
            <p className="text-sm text-slate-300 font-medium">
              Arrastra la nómina Excel de pasajes aquí o{' '}
              <label className="text-amber-400 underline cursor-pointer hover:text-amber-300">
                selecciona un archivo
                <input
                  type="file"
                  accept=".xlsx"
                  onChange={(e) => {
                    selectFile(e.target.files[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>
            </p>
            <p className="text-xs text-slate-500 mt-2">Formato oficial: .xlsx (Excel OpenXML) · Tamaño máximo: 10 MB</p>
          </div>

          {file && (
            <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-4 shadow-xl">
              <div className="flex flex-wrap justify-between items-center gap-3 pb-3 border-b border-slate-800">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center text-sm font-bold">
                    📊
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">{file.name}</h3>
                    <p className="text-[11px] text-slate-400">
                      Peso: <span className="text-slate-200 font-semibold">{formatFileSize(file.size)}</span> · Tipo MIME: <span className="font-mono text-emerald-400">application/vnd.openxmlformats</span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={resetForm}
                  className="px-3 py-1 text-xs text-slate-400 hover:text-rose-400 transition-colors"
                >
                  Cambiar archivo
                </button>
              </div>

              {/* Ficha técnica de inspección */}
              {fileSummary ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-lg">
                      <p className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Total Filas</p>
                      <p className="text-xl font-black text-amber-400 mt-0.5">{fileSummary.total_rows}</p>
                      <p className="text-[10px] text-slate-500">Filas leídas en Excel</p>
                    </div>
                    <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-lg">
                      <p className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Columnas</p>
                      <p className="text-xl font-black text-sky-400 mt-0.5">{fileSummary.total_columns}</p>
                      <p className="text-[10px] text-slate-500">Encabezados detectados</p>
                    </div>
                    <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-lg">
                      <p className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Filas Útiles</p>
                      <p className="text-xl font-black text-emerald-400 mt-0.5">{fileSummary.non_empty_rows}</p>
                      <p className="text-[10px] text-slate-500">Con datos válidos</p>
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={() => setCurrentStep(2)}
                      className="px-6 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-lg transition-all shadow-lg shadow-amber-900/20 inline-flex items-center gap-2 cursor-pointer"
                    >
                      Continuar al Mapeo de Encabezados →
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row justify-between items-center gap-3 pt-2">
                  <p className="text-xs text-slate-400">
                    Inspecciona la estructura interna de la planilla para extraer encabezados y muestras de datos.
                  </p>
                  <button
                    type="button"
                    onClick={readHeaders}
                    disabled={loading}
                    className="w-full sm:w-auto px-5 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-lg transition-all shadow-lg shadow-amber-900/20 inline-flex items-center justify-center gap-2"
                  >
                    {loading && (
                      <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                      </svg>
                    )}
                    {loading ? 'Inspeccionando archivo...' : 'Inspeccionar estructura y encabezados'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* VISTA DEL CARGADOR (PASO 2: COMPARADOR VISUAL DE ENCABEZADOS) */}
      {!isAdmin && currentStep === 2 && (
        <div className="space-y-6 animate-in fade-in duration-300">
          <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-5">
            <div className="flex flex-wrap justify-between items-center gap-2 pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-white">Comparador de Encabezados (Esquema vs Excel)</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Las columnas con nombre estándar se auto-detectan; las columnas con nombres de contratista se emparejan manualmente o se dejan en blanco si no existen.
                </p>
              </div>
              <span
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
                  isMappingValid
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                }`}
              >
                {isMappingValid ? '✓ Mapeo Preparado' : 'Campos obligatorios pendientes'}
              </span>
            </div>

            {/* Panel Comparativo 3 Columnas Troncales del Esquema de Pasajes */}
            <div>
              <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider mb-3 flex items-center gap-2">
                <span>🎯</span> 1. Campos Troncales de Identidad y Fecha de Vuelo
              </h4>
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                {/* Bloque RUT */}
                <div className="p-4 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-3">
                  <div className="flex justify-between items-center gap-1">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <span className="text-amber-400">*</span> Campo 1: RUT Pasajero
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/30 font-semibold">
                      🔒 Cifrado AES-128
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Identificador chileno del trabajador minero. Se sanitiza, se valida matemáticamente con Módulo 11 y se cifra con Fernet.
                  </p>
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="text-[11px] text-slate-300 font-semibold">
                        Seleccionar columna de tu Excel:
                      </label>
                      {mapping.map_rut && autoDetectedFields.map_rut === mapping.map_rut && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          Auto-detectado
                        </span>
                      )}
                    </div>
                    <select
                      value={mapping.map_rut}
                      onChange={(e) => setMapping({ ...mapping, map_rut: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-amber-500"
                    >
                      <option value="">-- Elige la columna que contiene el RUT --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  {/* Muestras reales de la columna seleccionada */}
                  <div className="p-2.5 bg-slate-900/40 border border-slate-800 rounded-lg">
                    <p className="text-[10px] text-slate-400 font-medium uppercase tracking-wider mb-1">
                      Muestras reales detectadas:
                    </p>
                    {mapping.map_rut && columnSamples[mapping.map_rut]?.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {columnSamples[mapping.map_rut].map((s, idx) => (
                          <span key={idx} className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
                            {cleanDisplayValue(s)}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500 italic">
                        {mapping.map_rut ? 'Sin datos de muestra' : 'Selecciona una columna para ver sus valores reales'}
                      </p>
                    )}
                  </div>
                </div>

                {/* Bloque Nombre Completo */}
                <div className="p-4 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-3">
                  <div className="flex justify-between items-center gap-1">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <span className="text-amber-400">*</span> Campo 2: Nombre Completo
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/30 font-semibold">
                      🔒 Cifrado AES-128
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Nombre del pasajero. Se estandariza en Unicode (sin tildes/espacios múltiples), se coteja con Maestro_Personas y se cifra.
                  </p>
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="text-[11px] text-slate-300 font-semibold">
                        Seleccionar columna de tu Excel:
                      </label>
                      {mapping.map_nombre && autoDetectedFields.map_nombre === mapping.map_nombre && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          Auto-detectado
                        </span>
                      )}
                    </div>
                    <select
                      value={mapping.map_nombre}
                      onChange={(e) => setMapping({ ...mapping, map_nombre: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-amber-500"
                    >
                      <option value="">-- Elige la columna con el Nombre Completo --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  {/* Muestras reales de la columna seleccionada */}
                  <div className="p-2.5 bg-slate-900/40 border border-slate-800 rounded-lg">
                    <p className="text-[10px] text-slate-400 font-medium uppercase tracking-wider mb-1">
                      Muestras reales detectadas:
                    </p>
                    {mapping.map_nombre && columnSamples[mapping.map_nombre]?.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {columnSamples[mapping.map_nombre].map((s, idx) => (
                          <span key={idx} className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-sky-300 border border-slate-700">
                            {cleanDisplayValue(s)}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500 italic">
                        {mapping.map_nombre ? 'Sin datos de muestra' : 'Selecciona una columna para ver sus valores reales'}
                      </p>
                    )}
                  </div>
                </div>

                {/* Bloque Fecha de Vuelo */}
                <div className="p-4 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-3">
                  <div className="flex justify-between items-center gap-1">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <span className="text-emerald-400">*</span> Campo 3: Fecha de Vuelo
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-semibold">
                      ✈️ Multiformato Minero
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Acepta e identifica solicitudes de emisión (solo fecha), vuelos con hora, tramos AM/PM, vuelos chárter o ciclos ida/regreso.
                  </p>
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="text-[11px] text-slate-300 font-semibold">
                        Seleccionar columna de tu Excel:
                      </label>
                      {mapping.map_fecha_vuelo && autoDetectedFields.map_fecha_vuelo === mapping.map_fecha_vuelo && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          Auto-detectado
                        </span>
                      )}
                    </div>
                    <select
                      value={mapping.map_fecha_vuelo}
                      onChange={(e) => setMapping({ ...mapping, map_fecha_vuelo: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-amber-500"
                    >
                      <option value="">-- Elige la columna con la Fecha de Vuelo --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                      <option value="__NONE__">Sin columna de Fecha de Vuelo en este archivo</option>
                    </select>
                  </div>
                  {/* Muestras reales de la columna seleccionada + Clasificación */}
                  <div className="p-2.5 bg-slate-900/40 border border-slate-800 rounded-lg space-y-1.5">
                    <p className="text-[10px] text-slate-400 font-medium uppercase tracking-wider">
                      Muestras y modalidad detectada:
                    </p>
                    {activeFechaCol && columnSamples[activeFechaCol]?.length > 0 ? (
                      <>
                        <div className="flex flex-wrap gap-1.5">
                          {columnSamples[activeFechaCol].map((s, idx) => {
                            const info = classifyFlightDateClient(s);
                            return (
                              <span
                                key={idx}
                                className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-emerald-300 border border-slate-700"
                              >
                                {info.normalized}
                              </span>
                            );
                          })}
                        </div>
                        <p className="text-[10px] text-emerald-400 font-medium">
                          🏷️ Modalidad:{' '}
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30">
                            {classifyFlightDateClient(columnSamples[activeFechaCol][0]).formatType}
                          </span>
                        </p>
                      </>
                    ) : (
                      <p className="text-[11px] text-slate-500 italic">
                        {mapping.map_fecha_vuelo === '__NONE__'
                          ? 'El archivo se procesará sin columna de Fecha de Vuelo'
                          : activeFechaCol
                            ? 'Sin datos de muestra'
                            : 'Selecciona una columna para ver sus fechas reales'}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Asignación Automática desde Maestro_Personas */}
            <div className="p-3.5 bg-emerald-950/20 border border-emerald-500/25 rounded-xl flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="text-base mt-0.5">🏛️</span>
                <div>
                  <h4 className="text-xs font-bold text-emerald-300">
                    Asignación Oficial desde Maestro_Personas (Sin Mapeo Manual)
                  </h4>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    Por seguridad operacional minera, <strong className="text-white">Estado de Habilitación</strong>,{' '}
                    <strong className="text-white">Faena Minera</strong> y{' '}
                    <strong className="text-white">Centro de Costo</strong> nunca se confían al Excel del contratista: el servidor los valida e inyecta directamente desde la tabla maestra oficial.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                <span className="px-2 py-1 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                  ✓ estado_habilitacion
                </span>
                <span className="px-2 py-1 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                  ✓ faena
                </span>
                <span className="px-2 py-1 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                  ✓ centro_costo
                </span>
              </div>
            </div>

            {/* Panel de 6 Columnas Variables Estandarizadas (Opcionales) */}
            <div className="space-y-3">
              <div className="flex flex-wrap justify-between items-center gap-2">
                <div>
                  <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-2">
                    <span>🧭</span> 2. Columnas Variables Típicas de Pasajes Mineros (Opcionales)
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                     Asígnalas si vienen en el Excel o déjalas en blanco si no existen. Todas forman parte de la estructura fija de la tabla para revisión.
                  </p>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  {OPTIONAL_TRAVEL_FIELDS.filter((f) => Boolean(mapping[f.key])).length} de 6 asignadas
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {OPTIONAL_TRAVEL_FIELDS.map((field) => {
                  const selectedCol = mapping[field.key] || '';
                  const isAuto = Boolean(selectedCol && autoDetectedFields[field.key] === selectedCol);
                  const samples = selectedCol ? columnSamples[selectedCol] || [] : [];

                  return (
                    <div
                      key={field.key}
                      className={`p-3.5 rounded-xl border space-y-2.5 transition-colors ${
                        selectedCol
                          ? 'bg-slate-950/70 border-sky-500/30'
                          : 'bg-slate-950/40 border-slate-800/80'
                      }`}
                    >
                      <div className="flex justify-between items-center gap-1">
                        <span className="text-xs font-bold text-white">{field.label}</span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/25 font-medium">
                          {field.badge}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-relaxed">{field.desc}</p>
                      <div>
                        <div className="flex justify-between items-center mb-1">
                          <label className="text-[10px] text-slate-300 font-semibold">
                            Columna en Excel:
                          </label>
                          {isAuto ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              Auto-detectado
                            </span>
                          ) : selectedCol ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                              Asignado manual
                            </span>
                          ) : (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                              En blanco (—)
                            </span>
                          )}
                        </div>
                        <select
                          value={selectedCol}
                          onChange={(e) => setMapping({ ...mapping, [field.key]: e.target.value })}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-amber-500"
                        >
                          <option value="">-- Dejar en blanco (No existe en este Excel) --</option>
                          {headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="p-2 bg-slate-900/40 border border-slate-800 rounded-lg">
                        {selectedCol && samples.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {samples.map((s, idx) => (
                              <span
                                key={idx}
                                className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-200 border border-slate-700"
                              >
                                {cleanDisplayValue(s)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[10px] text-slate-500 italic">
                            {selectedCol
                              ? 'Sin datos de muestra'
                              : 'Se mostrará como "—" en la estructura de la tabla'}
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Alerta de columna idéntica */}
            {isSameColumnSelected && (
              <p className="p-3 bg-rose-950/40 border border-rose-900/60 rounded-lg text-xs text-rose-300 flex items-center gap-2">
                <span>⚠️</span> Cada columna del Excel solo puede asignarse a un campo del esquema (no puedes repetir la misma columna en dos campos).
              </p>
            )}

            {/* Columnas Extra no estandarizadas preservadas en JSONB */}
            <div className="p-4 bg-slate-950/40 border border-slate-800/80 rounded-xl space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-sm">📦</span>
                <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                  3. Columnas Adicionales Fuera del Esquema Estándar → JSONB ({dynamicColumns.length})
                </h4>
              </div>
              <p className="text-[11px] text-slate-400">
                Cualquier columna extra que no pertenezca a las columnas troncales o variables típicas se empaqueta automáticamente en el campo polimórfico <span className="font-mono text-amber-400">JSONB</span> de PostgreSQL sin perder trazabilidad.
              </p>
              {dynamicColumns.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {dynamicColumns.map((col) => (
                    <span key={col} className="px-2.5 py-1 rounded bg-slate-800/90 text-[11px] text-amber-300 border border-amber-500/30 font-mono">
                      {col}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-500 italic">
                  Todas las columnas de este archivo están cubiertas por la estructura estándar de la tabla.
                </p>
              )}
            </div>

            {/* Navegación Paso 2 */}
            <div className="flex flex-wrap justify-between items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setCurrentStep(1)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-lg transition-colors border border-slate-700"
              >
                ← Volver a inspección
              </button>
              <button
                type="button"
                onClick={() => setCurrentStep(3)}
                disabled={!isMappingValid}
                className={`px-6 py-2.5 text-xs font-bold rounded-lg transition-all inline-flex items-center gap-2 ${
                  isMappingValid
                    ? 'bg-amber-600 hover:bg-amber-500 text-white shadow-lg shadow-amber-900/20 cursor-pointer'
                    : 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed opacity-60'
                }`}
              >
                Continuar a Vista Previa →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VISTA DEL CARGADOR (PASO 3: PREVISUALIZACIÓN DE TABLA FINAL A SUBIR) */}
      {!isAdmin && currentStep === 3 && (
        <div className="space-y-6 animate-in fade-in duration-300">
          <div className="p-5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-4">
            <div className="flex flex-wrap justify-between items-center gap-3 pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Previsualización y Validación Previa de la Tabla a Subir
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Revisa los datos reales detectados, corrige en línea cualquier RUT o campo antes de confirmar y verifica que el dígito verificador cumpla el algoritmo chileno (Módulo 11).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  Mostrando {paginatedStep3Rows.length} de {visibleStep3Rows.length} filas
                </span>
                {editedCellsCount > 0 && (
                  <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                    ✏️ {editedCellsCount} edición(es) listas para enviar
                  </span>
                )}
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                  Cruce Maestro: Habilitación + Faena + C. Costo
                </span>
              </div>
            </div>

            {/* Filtro de errores detectados en pre-carga */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-lg bg-slate-950 border border-slate-800 p-1 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowOnlyStep3Errors(false);
                    setStep3Page(1);
                  }}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                    !showOnlyStep3Errors
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Todas ({step3RowsAnnotated.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowOnlyStep3Errors(true);
                    setStep3Page(1);
                  }}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                    showOnlyStep3Errors
                      ? 'bg-rose-600 text-white'
                      : step3ErrorCount > 0
                        ? 'text-rose-400 hover:bg-rose-500/10'
                        : 'text-emerald-400 hover:bg-emerald-500/10'
                  }`}
                >
                  {step3ErrorCount > 0
                    ? `⚠️ Con errores detectados (${step3ErrorCount})`
                    : '✓ Sin errores de formato (0)'}
                </button>
              </div>
              {step3TotalPages > 1 && (
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <button
                    type="button"
                    disabled={safeStep3Page <= 1}
                    onClick={() => setStep3Page((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-300 disabled:opacity-40 cursor-pointer"
                  >
                    ← Ant.
                  </button>
                  <span>
                    Pág. {safeStep3Page} / {step3TotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeStep3Page >= step3TotalPages}
                    onClick={() => setStep3Page((p) => Math.min(step3TotalPages, p + 1))}
                    className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-300 disabled:opacity-40 cursor-pointer"
                  >
                    Sig. →
                  </button>
                </div>
              )}
            </div>

            {/* Tabla de previsualización editable con estructura estándar fija + JSONB */}
            <div className="border border-slate-800 rounded-xl overflow-hidden shadow-xl shadow-black/20">
              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-left text-xs text-slate-300 whitespace-nowrap">
                  <thead className="bg-slate-900 text-slate-400 uppercase tracking-wider sticky top-0 z-10 border-b border-slate-800">
                    <tr>
                      <th className="p-3 w-14 font-mono text-slate-500"># Fila</th>
                      <th
                        className="p-3 font-semibold text-amber-400"
                        title="El Dígito Verificador (DV) se valida con el algoritmo oficial chileno Módulo 11 (pesos 2 al 7 de derecha a izquierda)."
                      >
                        RUT ({mapping.map_rut}) · DV Módulo 11
                      </th>
                      <th className="p-3 font-semibold text-sky-400">
                        Nombre Completo ({mapping.map_nombre})
                      </th>
                      <th className="p-3 font-semibold text-emerald-400">
                        Habilitación / Faena / C. Costo
                      </th>
                      <th className="p-3 font-semibold text-emerald-400">
                        Fecha de Vuelo {activeFechaCol ? `(${activeFechaCol})` : '(No asignada)'}
                      </th>
                      {OPTIONAL_TRAVEL_FIELDS.map((field) => (
                        <th key={field.key} className="p-3 font-semibold text-slate-300">
                          {field.shortLabel}{' '}
                          <span className="text-[10px] font-normal text-slate-500">
                            {mapping[field.key] ? `(${mapping[field.key]})` : '(En blanco)'}
                          </span>
                        </th>
                      ))}
                      {dynamicColumns.map((col) => (
                        <th key={col} className="p-3 font-normal text-amber-300/90">
                          {col} <span className="text-[10px] text-amber-500/80 font-mono">(JSONB)</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 bg-slate-950/40">
                    {paginatedStep3Rows.length === 0 && (
                      <tr>
                        <td
                          colSpan={5 + OPTIONAL_TRAVEL_FIELDS.length + dynamicColumns.length}
                          className="p-6 text-center text-slate-400"
                        >
                          No hay filas que coincidan con el filtro seleccionado.
                        </td>
                      </tr>
                    )}
                    {paginatedStep3Rows.map(({ row, rutVal, nombreVal, rawFechaVal, fechaInfo, rutCheck, hasMissingNombre, hasRowError }) => {
                      return (
                        <tr
                          key={row.fila}
                          className={`transition-colors ${
                            hasRowError
                              ? 'bg-rose-950/20 hover:bg-rose-950/30'
                              : 'hover:bg-slate-800/30'
                          }`}
                        >
                          <td className="p-3 font-mono text-slate-400 font-semibold">#{row.fila}</td>
                          <td className="p-3">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={rutVal}
                                  onChange={(e) =>
                                    updateStep3Cell(row.fila, mapping.map_rut, e.target.value)
                                  }
                                  placeholder="Ej: 12345678-9"
                                  className={`w-32 px-2 py-1 rounded text-xs font-mono bg-slate-900 border focus:outline-none ${
                                    rutCheck.isValid
                                      ? 'border-slate-700 text-white focus:border-emerald-500'
                                      : 'border-rose-500/70 text-rose-200 focus:border-rose-400'
                                  }`}
                                />
                                <span
                                  title={
                                    rutCheck.isValid
                                      ? 'Dígito verificador correcto según el algoritmo oficial chileno Módulo 11 (pesos 2 al 7).'
                                      : 'El Dígito Verificador después del guion no coincide con el cálculo matemático chileno (Módulo 11).'
                                  }
                                  className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                                    rutCheck.isValid
                                      ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                      : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                  }`}
                                >
                                  {rutCheck.isValid
                                    ? '✓ RUT Válido (DV)'
                                    : rutCheck.isEmpty
                                      ? '✕ Vacío'
                                      : rutCheck.expectedDv
                                        ? `✕ DV Inválido (esp: -${rutCheck.expectedDv})`
                                        : `✕ ${rutCheck.reason}`}
                                </span>
                                {rutCheck.suggestedRut && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateStep3Cell(
                                        row.fila,
                                        mapping.map_rut,
                                        rutCheck.suggestedRut
                                      )
                                    }
                                    className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 cursor-pointer"
                                    title={`Aplicar dígito verificador sugerido: ${rutCheck.suggestedRut}`}
                                  >
                                    Aplicar -{rutCheck.expectedDv}
                                  </button>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="p-3">
                            <input
                              type="text"
                              value={nombreVal}
                              onChange={(e) =>
                                updateStep3Cell(row.fila, mapping.map_nombre, e.target.value)
                              }
                              placeholder="Nombre obligatorio"
                              className={`w-44 px-2 py-1 rounded text-xs bg-slate-900 border focus:outline-none ${
                                hasMissingNombre
                                  ? 'border-rose-500/70 text-rose-200 focus:border-rose-400'
                                  : 'border-slate-700 text-slate-200 focus:border-sky-500'
                              }`}
                            />
                          </td>
                          <td className="p-3">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                              🏛️ Maestro_Personas (Al procesar)
                            </span>
                          </td>
                          <td className="p-3">
                            {activeFechaCol ? (
                              <div className="flex flex-col gap-0.5">
                                <input
                                  type="text"
                                  value={rawFechaVal}
                                  onChange={(e) =>
                                    updateStep3Cell(row.fila, activeFechaCol, e.target.value)
                                  }
                                  placeholder="YYYY-MM-DD"
                                  className="w-32 px-2 py-1 rounded text-xs font-mono bg-slate-900 border border-slate-700 text-emerald-300 focus:outline-none focus:border-emerald-500"
                                />
                                {fechaInfo.normalized !== '—' && (
                                  <span className="text-[9px] text-slate-400">
                                    {fechaInfo.normalized} · {fechaInfo.formatType}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-500 italic">—</span>
                            )}
                          </td>
                          {OPTIONAL_TRAVEL_FIELDS.map((field) => {
                            const colName = mapping[field.key];
                            const cellVal = colName ? getStep3CellValue(row, colName) : '';
                            return (
                              <td key={field.key} className="p-3">
                                {colName ? (
                                  <input
                                    type="text"
                                    value={cellVal}
                                    onChange={(e) =>
                                      updateStep3Cell(row.fila, colName, e.target.value)
                                    }
                                    placeholder="—"
                                    className="w-28 px-2 py-1 rounded text-xs bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
                                  />
                                ) : (
                                  <span className="text-slate-600 italic">—</span>
                                )}
                              </td>
                            );
                          })}
                          {dynamicColumns.map((col) => (
                            <td key={col} className="p-3 text-amber-200/90 font-mono text-[11px]">
                              {getStep3CellValue(row, col) || '—'}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Aviso normativo previo a confirmación */}
            <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-200/90 space-y-1">
              <p className="font-bold text-amber-300 flex items-center gap-2">
                <span>🛡️</span> Garantía de Seguridad y Cumplimiento Normativo (Ley N° 19.628)
              </p>
              <p className="text-[11px] text-slate-300">
                Al confirmar, el backend procesará el archivo (incluyendo cualquier corrección hecha en esta vista) aplicando: 1) Limpieza y sanitización de celdas con Pandas, 2) Validación matemática del dígito verificador del RUT chileno (Módulo 11: fórmula oficial de pesos 2..7 que comprueba el carácter tras el guion), 3) Cotejo contra el Maestro de Personas con inyección de Faena oficial, y 4) Cifrado simétrico AES-128 con firma HMAC-SHA256 en PostgreSQL.
              </p>
            </div>

            {/* Navegación Paso 3 */}
            <div className="flex flex-wrap justify-between items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setCurrentStep(2)}
                disabled={loading}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-lg transition-colors border border-slate-700"
              >
                ← Volver a ajustar encabezados
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={loading || !canSubmit}
                className="px-6 py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition-all shadow-lg shadow-amber-900/30 inline-flex items-center gap-2 cursor-pointer"
              >
                {loading && (
                  <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                  </svg>
                )}
                {loading ? 'Ejecutando pipeline y validaciones...' : 'Confirmar y Procesar en Servidor 🚀'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RESULTADOS / PASO 4: TRAZABILIDAD DEL PIPELINE + RESUMEN SGP-22 */}
      {result && (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
          {isAdmin ? (
            <>
              {/* Desglose BUG-01 / SGP-23 para Administrador */}
              <div
                role="status"
                className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-xl flex items-center gap-3 text-xs text-emerald-300"
              >
                <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse flex-shrink-0" />
                <span>
                  <strong>Sincronización de nómina:</strong> {result.total_creados ?? 0} registros creados y {result.total_actualizados ?? 0} registros actualizados{result.total_errores > 0 ? ` (${result.total_errores} rechazados)` : ''}.
                </span>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="col-span-2 md:col-span-1 p-5 bg-slate-900/60 border border-slate-800 rounded-xl flex flex-col justify-center">
                  <p className="text-xs text-slate-400 font-medium uppercase tracking-wider">Estado</p>
                  <p className={`text-base font-bold mt-1 ${result.total_errores > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {result.total_errores > 0 ? 'Sincronización Parcial' : 'Sincronización Completada'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Total: {result.total_filas ?? ((result.total_creados ?? 0) + (result.total_actualizados ?? 0) + (result.total_errores ?? 0))} filas
                  </p>
                </div>
                <div className="p-5 bg-emerald-950/20 border border-emerald-900/50 rounded-xl text-center">
                  <p className="text-3xl font-black text-emerald-500">{result.total_creados ?? 0}</p>
                  <p className="text-[10px] text-emerald-400/80 uppercase tracking-widest mt-1">Nuevos Creados</p>
                </div>
                <div className="p-5 bg-sky-950/20 border border-sky-900/50 rounded-xl text-center">
                  <p className="text-3xl font-black text-sky-400">{result.total_actualizados ?? 0}</p>
                  <p className="text-[10px] text-sky-400/80 uppercase tracking-widest mt-1">Actualizados</p>
                </div>
                <div className="p-5 bg-rose-950/20 border border-rose-900/50 rounded-xl text-center">
                  <p className="text-3xl font-black text-rose-500">{result.total_errores ?? 0}</p>
                  <p className="text-[10px] text-rose-400/80 uppercase tracking-widest mt-1">Rechazados</p>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* SGP-30: Panel Visual de las 4 Etapas Internas del Pipeline */}
              {result.pipeline_trace && (
                <div className="p-5 bg-slate-900/80 border border-slate-800 rounded-xl space-y-4 shadow-xl">
                  <div className="flex flex-wrap justify-between items-center gap-2 pb-2 border-b border-slate-800">
                    <div>
                      <h3 className="text-sm font-bold text-white flex items-center gap-2">
                        <span>⚙️</span> Trazabilidad del Pipeline Backend (4 Fases Ejecutadas)
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Métricas operacionales y de seguridad obtenidas durante el procesamiento en el servidor.
                      </p>
                    </div>
                    <span className="text-[10px] px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-semibold">
                      Transacción Atómica PostgreSQL
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* Fase 1 */}
                    <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">Fase 1: Pandas</span>
                        <span className="text-xs">🧹</span>
                      </div>
                      <p className="text-[11px] text-emerald-400 font-bold">
                        {result.pipeline_trace.filas_leidas_excel} filas leídas
                      </p>
                      <p className="text-[10px] text-slate-400">
                        {result.pipeline_trace.filas_vacias_ignoradas} descartadas por vacías
                      </p>
                      <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                        Lectura dtype=object
                      </span>
                    </div>

                    {/* Fase 2 */}
                    <div
                      className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1"
                      title="Módulo 11 es el algoritmo matemático chileno estándar para validar el dígito verificador del RUT (después del guion)."
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">
                          Fase 2: Dígito Verificador RUT
                        </span>
                        <span className="text-xs">🧮</span>
                      </div>
                      <p className="text-[11px] text-emerald-400 font-bold">
                        {result.pipeline_trace.aprobadas_modulo11} RUTs válidos
                      </p>
                      <p className="text-[10px] text-slate-400">
                        {result.pipeline_trace.rechazadas_modulo11} con DV erróneo
                      </p>
                      <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                        Algoritmo Módulo 11
                      </span>
                    </div>

                    {/* Fase 3 */}
                    <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">Fase 3: Maestro</span>
                        <span className="text-xs">🔍</span>
                      </div>
                      <p className="text-[11px] text-emerald-400 font-bold">
                        {result.pipeline_trace.aprobadas_maestro_y_faena} validados con faena
                      </p>
                      <p className="text-[10px] text-slate-400">
                        {result.pipeline_trace.rechazadas_maestro} no habilitados / sin match
                      </p>
                      <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                        Cruce Unicode estricto
                      </span>
                    </div>

                    {/* Fase 4 */}
                    <div className="p-3.5 bg-slate-950/60 border border-slate-800/80 rounded-lg space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">Fase 4: Fernet AES</span>
                        <span className="text-xs">🔐</span>
                      </div>
                      <p className="text-[11px] text-emerald-400 font-bold">
                        {result.pipeline_trace.campos_pii_cifrados_fernet} campos cifrados
                      </p>
                      <p className="text-[10px] font-mono text-slate-400 truncate" title={result.pipeline_trace.ejemplo_token_cifrado}>
                        Muestra: {result.pipeline_trace.ejemplo_token_cifrado || 'gAAAAAB...'}
                      </p>
                      <span className="inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono mt-1">
                        Ley 19.628 · JSONB
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* SGP-22: Tarjetas de resumen del lote */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="col-span-2 md:col-span-2 p-5 bg-slate-900/60 border border-slate-800 rounded-xl flex flex-col justify-center">
                  <p className="text-xs text-slate-400 font-medium uppercase tracking-wider">Estado del lote</p>
                  <p className={`text-lg font-bold mt-1 ${result.total_errores > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {result.total_errores > 0 ? 'Procesamiento Parcial (HTTP 207)' : 'Procesamiento Exitoso (HTTP 200)'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Lote ID: <span className="font-mono text-slate-400">{result.lote_id}</span>
                  </p>
                </div>
                <div className="p-5 bg-emerald-950/20 border border-emerald-900/50 rounded-xl text-center">
                  <p className="text-3xl font-black text-emerald-500">{result.total_procesados ?? 0}</p>
                  <p className="text-[10px] text-emerald-400/80 uppercase tracking-widest mt-1">Cargas Exitosas</p>
                </div>
                <div className="p-5 bg-rose-950/20 border border-rose-900/50 rounded-xl text-center">
                  <p className="text-3xl font-black text-rose-500">{result.total_errores ?? 0}</p>
                  <p className="text-[10px] text-rose-400/80 uppercase tracking-widest mt-1">Rechazados</p>
                </div>
              </div>
            </>
          )}

          {/* SGP-22: Detalle Completo y Corrección de Filas Rechazadas */}
          {result.detalle_errores?.length > 0 && (
            <div className="border border-rose-900/40 rounded-xl overflow-hidden shadow-lg shadow-rose-950/20 bg-slate-900/50">
              <div className="bg-rose-950/40 border-b border-rose-900/30 px-4 py-3 flex flex-wrap justify-between items-center gap-3">
                <div>
                  <h3 className="text-xs font-bold text-rose-300 uppercase tracking-wider">
                    Detalle y Corrección de Registros Rechazados ({result.detalle_errores.length})
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Visualiza los valores exactos que venían en tu Excel, corrige los campos observados y reprocesa solo las filas pendientes sin volver a subir todo el archivo.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadRejectedCsv(
                        result.detalle_errores,
                        `rechazados_lote_${String(result.lote_id || 'excel').slice(0, 8)}.csv`
                      )
                    }
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                  >
                    ⬇ Descargar Rechazados (.CSV)
                  </button>
                  {result.detalle_errores.some((item) => !item.corregido) && (
                    <button
                      type="button"
                      disabled={reprocessing}
                      onClick={handleReprocessRejected}
                      className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-[11px] font-bold shadow cursor-pointer inline-flex items-center gap-1.5"
                    >
                      {reprocessing ? 'Reprocesando...' : '↻ Reprocesar Fila(s) Corregida(s)'}
                    </button>
                  )}
                </div>
              </div>

              {correctionResult && (
                <div className="px-4 py-3 bg-emerald-950/30 border-b border-emerald-500/30 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span className="text-emerald-300 font-semibold">
                    ✓ Subsanación registrada en Lote{' '}
                    <span className="font-mono">{correctionResult.lote_id}</span>:{' '}
                    {correctionResult.total_procesados} fila(s) aprobada(s) y{' '}
                    {correctionResult.total_errores} pendiente(s).
                  </span>
                  <span className="text-[10px] text-slate-400">
                    Auditable en Trazabilidad de Auditoría y Mis Cargas
                  </span>
                </div>
              )}

              <div className="max-h-[420px] overflow-auto">
                <table className="w-full text-left text-xs text-slate-300 whitespace-nowrap">
                  <thead className="bg-slate-900/95 text-slate-400 uppercase tracking-wider sticky top-0 z-10 border-b border-slate-800 text-[11px]">
                    <tr>
                      <th className="p-3 w-20 font-mono"># Fila</th>
                      <th className="p-3 text-rose-300">Motivo del Rechazo</th>
                      <th className="p-3 text-amber-400">RUT Ingresado</th>
                      <th className="p-3 text-sky-400">Nombre Ingresado</th>
                      <th className="p-3 text-emerald-400">Fecha Vuelo</th>
                      <th className="p-3">Origen</th>
                      <th className="p-3">Destino</th>
                      <th className="p-3">Aerolínea</th>
                      <th className="p-3">Turno</th>
                      <th className="p-3">Teléfono</th>
                      <th className="p-3">Anotaciones</th>
                      <th className="p-3 text-amber-300">Columnas Extras (JSONB)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 bg-slate-950/40">
                    {result.detalle_errores.map((item, idx) => {
                      const draft = rejectedDrafts[item.fila] || {};
                      const isFixed = Boolean(item.corregido);
                      const isRutError =
                        item.campo_error === 'rut' || item.campo_error === 'rut_nombre';
                      const isNombreError =
                        item.campo_error === 'nombre' || item.campo_error === 'rut_nombre';
                      const dynamicEntries = Object.entries(item.datos_dinamicos || {});

                      return (
                        <tr
                          key={`${item.fila}-${idx}`}
                          className={
                            isFixed
                              ? 'bg-emerald-950/20 hover:bg-emerald-950/30'
                              : 'bg-rose-950/10 hover:bg-rose-950/20'
                          }
                        >
                          <td className="p-3 font-mono font-bold text-rose-300">
                            #{item.fila}
                            {isFixed && (
                              <span className="block text-[9px] text-emerald-400 font-semibold mt-0.5">
                                ✓ Subsanada
                              </span>
                            )}
                          </td>
                          <td className="p-3 whitespace-normal min-w-[260px] max-w-sm">
                            {isFixed ? (
                              <span className="text-emerald-300 font-semibold">
                                ✓ Fila corregida y aprobada (Lote{' '}
                                {String(item.lote_correccion_id || '').slice(0, 8)})
                              </span>
                            ) : (
                              <div className="space-y-1">
                                <div className="text-[11px] text-rose-300">
                                  <strong className="font-mono text-rose-400">
                                    [{item.code || 'ERROR'}]
                                  </strong>{' '}
                                  {item.message}
                                </div>
                                {item.campo_error && (
                                  <span className="inline-block text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-mono">
                                    Campo observado: {item.campo_error}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="p-3">
                            <div className="flex flex-col gap-1">
                              <input
                                type="text"
                                disabled={isFixed}
                                value={draft.rut ?? (item.rut_ingresado === '—' ? '' : item.rut_ingresado || '')}
                                onChange={(e) =>
                                  updateRejectedDraftField(item.fila, 'rut', e.target.value)
                                }
                                className={`w-32 px-2 py-1 rounded text-xs font-mono bg-slate-900 border focus:outline-none disabled:opacity-60 ${
                                  !isFixed && isRutError
                                    ? 'border-rose-500 text-rose-200 focus:border-amber-400'
                                    : 'border-slate-700 text-white focus:border-amber-500'
                                }`}
                              />
                              {!isFixed && item.sugerencia_rut && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRejectedDraftField(item.fila, 'rut', item.sugerencia_rut)
                                  }
                                  className="text-left text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-mono cursor-pointer"
                                  title="Dígito verificador calculado automáticamente con Módulo 11"
                                >
                                  Usar {item.sugerencia_rut}
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="p-3">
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
                                !isFixed && isNombreError
                                  ? 'border-amber-500 text-amber-200 focus:border-amber-400'
                                  : 'border-slate-700 text-slate-200 focus:border-sky-500'
                              }`}
                            />
                          </td>
                          <td className="p-3">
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
                          <td className="p-3 text-slate-300">{item.origen || '—'}</td>
                          <td className="p-3 text-slate-300">{item.destino || '—'}</td>
                          <td className="p-3 text-slate-300">{item.aerolinea || '—'}</td>
                          <td className="p-3 text-slate-300">{item.turno || '—'}</td>
                          <td className="p-3 text-slate-300 font-mono text-[11px]">
                            {item.telefono_contacto || '—'}
                          </td>
                          <td className="p-3 text-slate-300">{item.anotaciones || '—'}</td>
                          <td className="p-3 font-mono text-[11px] text-amber-200/90">
                            {dynamicEntries.length > 0
                              ? dynamicEntries.map(([k, v]) => `${k}: ${v}`).join(' · ')
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end pt-4 border-t border-slate-800">
            <button
              onClick={resetForm}
              className="px-6 py-2.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-lg transition-colors border border-slate-700 cursor-pointer"
            >
              Cargar nueva planilla
            </button>
          </div>
        </div>
      )}

      {/* Mantenedor Masivo (Oculto para Cargadores, visible para Administrador) */}
      {isAdmin && (
        <section className="space-y-4 pt-8 border-t border-slate-800 mt-8">
          <h3 className="text-sm font-bold text-white mb-4">Directorio Maestro Actual</h3>
          <div className="flex flex-wrap gap-4 items-end bg-slate-900/40 p-4 rounded-xl border border-slate-800">
            <label className="text-xs text-slate-400 flex-1 min-w-[200px]">
              Buscar RUT o nombre
              <input
                value={masterFilters.search}
                onChange={(e) => updateMasterFilter('search', e.target.value)}
                className="mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white focus:outline-none focus:border-amber-500 text-xs"
                placeholder="Ej: 12345678-9"
              />
            </label>
            <label className="text-xs text-slate-400 w-40">
              Estado
              <select
                value={masterFilters.estado}
                onChange={(e) => updateMasterFilter('estado', e.target.value)}
                className="mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white focus:outline-none focus:border-amber-500 text-xs"
              >
                <option value="">Todos</option>
                <option value="habilitado">Habilitados</option>
                <option value="inhabilitado">Inhabilitados</option>
              </select>
            </label>
            <div className="pb-2 text-xs text-slate-500">
              Faena filtrada: <span className="text-amber-400 font-semibold">{faena || 'Todas'}</span>
            </div>
          </div>

          <div className="border border-slate-800 rounded-xl overflow-hidden shadow-xl shadow-black/20">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-300 whitespace-nowrap">
                <thead className="bg-slate-900 text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="p-4 font-medium">RUT</th>
                    <th className="p-4 font-medium">Nombre</th>
                    <th className="p-4 font-medium">Faena</th>
                    <th className="p-4 font-medium">Centro de costo</th>
                    <th className="p-4 font-medium">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 bg-slate-900/20">
                  {masterData.results.map((person) => (
                    <tr key={person.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="p-4 font-mono">{person.rut}</td>
                      <td className="p-4 font-medium text-slate-200">{person.nombre_completo}</td>
                      <td className="p-4">{person.faena}</td>
                      <td className="p-4">
                        <span className="px-2 py-1 bg-slate-800 rounded text-[10px]">{person.centro_costo}</span>
                      </td>
                      <td className="p-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[10px] font-medium border ${
                            person.estado_habilitacion
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                              : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              person.estado_habilitacion ? 'bg-emerald-500' : 'bg-rose-500'
                            }`}
                          />
                          {person.estado_habilitacion ? 'Habilitado' : 'Inhabilitado'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!masterData.results.length && (
              <div className="p-10 text-center flex flex-col items-center justify-center bg-slate-900/20">
                <span className="text-3xl mb-3 opacity-50">📭</span>
                <p className="text-sm text-slate-400">No hay personas registradas para los filtros seleccionados.</p>
              </div>
            )}
          </div>

          <div className="flex flex-wrap justify-between items-center gap-3 text-xs text-slate-400 pt-2">
            <span>
              Total de registros: <strong className="text-slate-200">{masterData.pagination.total}</strong>
            </span>
            <div className="flex items-center space-x-3">
              <button
                disabled={masterFilters.page <= 1}
                onClick={() => updateMasterFilter('page', masterFilters.page - 1)}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded transition-colors disabled:opacity-40 disabled:hover:bg-slate-800 cursor-pointer"
              >
                Anterior
              </button>
              <span className="font-medium text-slate-300">
                Página {masterFilters.page} de {masterData.pagination.pages || 1}
              </span>
              <button
                disabled={masterFilters.page >= (masterData.pagination.pages || 1)}
                onClick={() => updateMasterFilter('page', masterFilters.page + 1)}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded transition-colors disabled:opacity-40 disabled:hover:bg-slate-800 cursor-pointer"
              >
                Siguiente
              </button>
            </div>
          </div>
        </section>
      )}
    </section>
  );
}
