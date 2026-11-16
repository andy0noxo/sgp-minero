import csv
import io
import json
import uuid
from datetime import datetime, time
from django.core.paginator import Paginator
from django.db.models import Q
from django.utils import timezone

from core.models import RegistroAuditoria

AUDIT_EXPORT_COLUMNS = [
    ("id", "ID Evento", lambda item: item.get("id")),
    ("timestamp", "Fecha / Hora", lambda item: item.get("timestamp")),
    ("user", "Usuario Responsable", lambda item: item.get("user")),
    ("rut", "RUT", lambda item: item.get("rut")),
    ("ip", "IP Origen", lambda item: item.get("ip")),
    ("module", "Módulo", lambda item: item.get("module")),
    ("action", "Acción", lambda item: item.get("action")),
    ("resultado", "Resultado", lambda item: item.get("resultado")),
    ("details", "Detalles Operativos", lambda item: item.get("details")),
    ("hash", "Firma Criptográfica", lambda item: item.get("hash")),
    ("role", "Rol Operativo", lambda item: item.get("role") or "Sistema"),
    (
        "user_email",
        "Correo Corporativo",
        lambda item: item.get("user_email") or "—",
    ),
    (
        "severity_label",
        "Nivel Severidad",
        lambda item: item.get("severity_label") or "Conforme",
    ),
    (
        "archivo_origen",
        "Archivo / Recurso",
        lambda item: (item.get("metadata") or {}).get("nombre_archivo")
        or (item.get("metadata") or {}).get("target_email")
        or "—",
    ),
    (
        "lote_id",
        "ID Lote / Referencia",
        lambda item: (item.get("metadata") or {}).get("lote_id")
        or (item.get("metadata") or {}).get("target_rut")
        or "—",
    ),
    (
        "duplicidad",
        "Control Duplicidad",
        lambda item: (item.get("metadata") or {}).get("tipo_duplicidad")
        or (
            "DUPLICADO"
            if (item.get("metadata") or {}).get("es_archivo_duplicado")
            else "UNICO"
        ),
    ),
]

DEFAULT_EXPORT_COLUMN_KEYS = [
    "id",
    "timestamp",
    "user",
    "rut",
    "ip",
    "module",
    "action",
    "resultado",
    "details",
    "hash",
]


def _resolve_export_columns(selected_columns=None):
    col_map = {key: (key, label, getter) for key, label, getter in AUDIT_EXPORT_COLUMNS}
    if not selected_columns:
        return [col_map[k] for k in DEFAULT_EXPORT_COLUMN_KEYS]
    if isinstance(selected_columns, str):
        raw_keys = [k.strip() for k in selected_columns.split(",") if k and k.strip()]
    else:
        raw_keys = [str(k).strip() for k in selected_columns if str(k).strip()]
    resolved = [col_map[k] for k in raw_keys if k in col_map]
    return resolved or [col_map[k] for k in DEFAULT_EXPORT_COLUMN_KEYS]


def list_audit_logs(filters=None):
    filters = filters or {}
    queryset = (
        RegistroAuditoria.objects.select_related("usuario", "usuario__rol")
        .all()
        .order_by("-creado_en")
    )

    # Filtro por selección explícita de IDs (para descarga personalizada)
    raw_ids = filters.get("ids")
    if raw_ids:
        if isinstance(raw_ids, str):
            id_candidates = [x.strip() for x in raw_ids.split(",") if x.strip()]
        else:
            id_candidates = [str(x).strip() for x in raw_ids if str(x).strip()]
        valid_uuids = []
        for candidate in id_candidates:
            try:
                valid_uuids.append(uuid.UUID(candidate))
            except (ValueError, AttributeError):
                pass
        if valid_uuids:
            queryset = queryset.filter(id__in=valid_uuids)

    # Filtro de búsqueda
    search = (filters.get("search") or "").strip()
    if search:
        search_q = (
            Q(accion__icontains=search)
            | Q(modulo__icontains=search)
            | Q(usuario__email_corporativo__icontains=search)
            | Q(usuario__rut__icontains=search)
            | Q(metadata__ip__icontains=search)
            | Q(metadata__nombre_archivo__icontains=search)
            | Q(metadata__archivo_previo__icontains=search)
            | Q(metadata__lote_id__icontains=search)
            | Q(metadata__lote_previo_id__icontains=search)
            | Q(metadata__target_rut__icontains=search)
            | Q(metadata__target_email__icontains=search)
        )
        try:
            uuid.UUID(search)
            search_q |= Q(id=search)
        except (ValueError, AttributeError):
            pass
        queryset = queryset.filter(search_q)

    # Filtro por módulo
    modulo = (filters.get("modulo") or filters.get("module") or "").strip()
    if modulo and modulo.casefold() not in {"all", "todos"}:
        norm = modulo.casefold()
        if "autentica" in norm:
            queryset = queryset.filter(modulo__iexact="AUTENTICACION")
        elif any(k in norm for k in ("carga", "nomina", "viaje", "ingesta")):
            queryset = queryset.filter(modulo__in=["INGESTA", "CARGA_VIAJES"])
        elif any(k in norm for k in ("maestro", "persona")):
            queryset = queryset.filter(modulo__iexact="MAESTRO_PERSONAS")
        elif "usuario" in norm:
            queryset = queryset.filter(modulo__iexact="USUARIOS")
        elif "auditoria" in norm:
            queryset = queryset.filter(modulo__iexact="AUDITORIA")
        else:
            queryset = queryset.filter(modulo__icontains=modulo)

    # Filtro por acción específica o grupo de acciones
    accion = (filters.get("accion") or filters.get("action") or "").strip()
    if accion and accion.casefold() not in {"all", "todos", "todas"}:
        norm_act = accion.upper()
        if norm_act in {"DUPLICADOS", "ARCHIVOS_DUPLICADOS"}:
            queryset = queryset.filter(
                Q(
                    accion__in=[
                        "DETECCION_ARCHIVO_DUPLICADO",
                        "RECARGA_ARCHIVO_DUPLICADO",
                    ]
                )
                | Q(metadata__es_archivo_duplicado=True)
            )
        elif norm_act == "SEGURIDAD_ACCESO":
            queryset = queryset.filter(
                accion__in=["LOGIN_FALLIDO", "LOGIN_BLOQUEADO", "CUENTA_BLOQUEADA"]
            )
        elif "," in accion:
            act_list = [a.strip().upper() for a in accion.split(",") if a.strip()]
            queryset = queryset.filter(accion__in=act_list)
        else:
            queryset = queryset.filter(accion__iexact=accion)

    # Filtro por rol del usuario responsable
    rol = (filters.get("rol") or filters.get("role") or "").strip()
    if rol and rol.casefold() not in {"all", "todos"}:
        if rol.casefold() in {"sistema", "desconocido"}:
            queryset = queryset.filter(usuario__isnull=True)
        else:
            queryset = queryset.filter(usuario__rol__nombre_rol__iexact=rol)

    # Filtro por resultado / estado
    status_filter = (
        (filters.get("status") or filters.get("resultado") or "").strip().casefold()
    )
    if status_filter and status_filter not in {"all", "todos"}:
        if status_filter in {"success", "exito", "exitoso", "conforme"}:
            queryset = queryset.filter(resultado="EXITOSO")
        elif status_filter in {"danger", "critico", "fallido"}:
            queryset = queryset.filter(resultado="FALLIDO")
        elif status_filter in {"warning", "alerta", "advertencia"}:
            queryset = queryset.filter(
                Q(metadata__total_errores__gt=0)
                | Q(metadata__total_rechazados__gt=0)
                | Q(
                    accion__in=[
                        "DETECCION_ARCHIVO_DUPLICADO",
                        "RECARGA_ARCHIVO_DUPLICADO",
                    ]
                )
                | Q(metadata__es_archivo_duplicado=True)
            )
        elif status_filter in {"duplicado", "duplicados"}:
            queryset = queryset.filter(
                Q(
                    accion__in=[
                        "DETECCION_ARCHIVO_DUPLICADO",
                        "RECARGA_ARCHIVO_DUPLICADO",
                    ]
                )
                | Q(metadata__es_archivo_duplicado=True)
            )

    # Filtro por rango de fechas
    from_date_str = filters.get("from") or filters.get("fecha_desde")
    if from_date_str:
        try:
            from_dt = datetime.strptime(str(from_date_str).strip(), "%Y-%m-%d")
            start_dt = timezone.make_aware(datetime.combine(from_dt.date(), time.min))
            queryset = queryset.filter(creado_en__gte=start_dt)
        except (ValueError, TypeError):
            pass

    to_date_str = filters.get("to") or filters.get("fecha_hasta")
    if to_date_str:
        try:
            to_dt = datetime.strptime(str(to_date_str).strip(), "%Y-%m-%d")
            end_dt = timezone.make_aware(datetime.combine(to_dt.date(), time.max))
            queryset = queryset.filter(creado_en__lte=end_dt)
        except (ValueError, TypeError):
            pass

    # Conteos globales para KPI cards
    all_events = RegistroAuditoria.objects.all()
    count_total = all_events.count()
    count_exitosas = all_events.filter(resultado="EXITOSO").count()
    count_fallidos = all_events.filter(resultado="FALLIDO").count()
    count_seguridad = all_events.filter(
        modulo="AUTENTICACION", resultado="FALLIDO"
    ).count()
    dup_q = Q(
        accion__in=["DETECCION_ARCHIVO_DUPLICADO", "RECARGA_ARCHIVO_DUPLICADO"]
    ) | Q(metadata__es_archivo_duplicado=True)
    count_duplicados = all_events.filter(dup_q).count()
    count_advertencias = all_events.filter(
        Q(metadata__total_errores__gt=0) | Q(metadata__total_rechazados__gt=0) | dup_q
    ).count()

    # Paginación
    try:
        page = max(1, int(filters.get("page", 1)))
    except (ValueError, TypeError):
        page = 1
    try:
        raw_page_size = int(filters.get("page_size", 25))
        max_limit = 5000 if filters.get("_export_mode") else 100
        page_size = min(max_limit, max(1, raw_page_size))
    except (ValueError, TypeError):
        page_size = 25

    paginator = Paginator(queryset, page_size)
    total_pages = paginator.num_pages
    current_page = paginator.get_page(page)

    return {
        "results": list(current_page.object_list),
        "pagination": {
            "page": page,
            "page_size": page_size,
            "total": paginator.count,
            "pages": total_pages,
        },
        "counts": {
            "total": count_total,
            "exitosas": count_exitosas,
            "fallidos": count_fallidos,
            "seguridad": count_seguridad,
            "advertencias": count_advertencias,
            "duplicados": count_duplicados,
        },
    }


def build_audit_csv(events_data, selected_columns=None):
    """
    Genera un archivo CSV codificado con UTF-8 BOM (\ufeff) conteniendo
    los eventos de auditoría operativa sin exponer PII de pasajeros.
    Permite seleccionar qué columnas incluir manteniendo por defecto las 10
    columnas oficiales del estándar SGP-Minero.
    """
    columns = _resolve_export_columns(selected_columns)
    output = io.StringIO()
    output.write("\ufeff")
    writer = csv.writer(output, quoting=csv.QUOTE_ALL)
    writer.writerow([label for _, label, _ in columns])

    for item in events_data:
        writer.writerow([getter(item) for _, _, getter in columns])
    return output.getvalue()


def build_audit_json(events_data, selected_columns=None, filters_applied=None):
    """
    Genera un reporte forense en formato JSON estructurado con metadatos de
    integridad y los eventos seleccionados por el auditor.
    """
    columns = _resolve_export_columns(selected_columns)
    records = []
    for item in events_data:
        row_dict = {key: getter(item) for key, _, getter in columns}
        row_dict["metadata"] = item.get("metadata") or {}
        records.append(row_dict)

    payload = {
        "reporte_auditoria": {
            "sistema": "SGP-Minero — Pistas de Auditoría Forense",
            "generado_en": timezone.now().strftime("%Y-%m-%d %H:%M:%S"),
            "total_registros": len(records),
            "columnas_incluidas": [key for key, _, _ in columns],
            "filtros_aplicados": filters_applied or {},
            "estandar_integridad": "SHA-256 / AES-128 Fernet (Sin PII de pasajeros)",
        },
        "eventos": records,
    }
    return json.dumps(payload, ensure_ascii=False, indent=2)
