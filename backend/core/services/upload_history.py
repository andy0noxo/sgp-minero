from django.core.paginator import EmptyPage, Paginator
from django.db.models import Sum

from core.models import LoteCarga, RegistroAuditoria
from core.services.encryption import EncryptionConfigurationError, decrypt_pii
from core.services.excel_reader import classify_flight_date
from core.services.rut_validator import suggest_rut_correction

RESERVED_PAYLOAD_KEYS = {
    "rut_cifrado",
    "nombre_cifrado",
    "faena",
    "centro_costo",
    "estado_habilitacion",
    "fecha_vuelo",
    "tipo_fecha_vuelo",
    "origen",
    "destino",
    "aerolinea",
    "turno",
    "telefono_contacto",
    "anotaciones",
}


def _batch_summary(batch, audit_meta=None):
    total = batch.total_filas or 0
    procesadas = batch.filas_procesadas or 0
    rechazadas = batch.filas_rechazadas or 0
    tasa_aprobacion = round((procesadas / total) * 100, 1) if total > 0 else 0.0
    meta = audit_meta if isinstance(audit_meta, dict) else {}
    dup_warn = meta.get("duplicate_warning") or (
        (meta.get("pipeline_trace") or {}).get("duplicate_warning")
    )
    return {
        "id": str(batch.id),
        "nombre_archivo_origen": batch.nombre_archivo_origen,
        "estado": batch.estado,
        "total_filas": total,
        "filas_procesadas": procesadas,
        "filas_rechazadas": rechazadas,
        "tasa_aprobacion": tasa_aprobacion,
        "fecha_inicio": batch.fecha_inicio.isoformat(),
        "fecha_termino": (
            batch.fecha_termino.isoformat() if batch.fecha_termino else None
        ),
        "es_archivo_duplicado": bool(
            meta.get("es_archivo_duplicado") or (dup_warn and dup_warn.get("detected"))
        ),
        "tipo_duplicidad": meta.get("tipo_duplicidad")
        or (dup_warn.get("match_type") if isinstance(dup_warn, dict) else "NONE"),
        "duplicate_warning": dup_warn,
    }


def get_upload_history(user, page=1, page_size=25):
    batches = LoteCarga.objects.filter(cargador=user)
    aggregates = batches.aggregate(
        total_filas_historico=Sum("total_filas"),
        total_aprobadas_historico=Sum("filas_procesadas"),
        total_rechazadas_historico=Sum("filas_rechazadas"),
    )
    paginator = Paginator(batches, min(page_size, 100))
    try:
        current_page = paginator.page(page)
    except EmptyPage:
        current_page = paginator.page(paginator.num_pages or 1)

    batch_ids = [str(batch.id) for batch in current_page.object_list]
    audit_by_lote = {}
    if batch_ids:
        for ev in RegistroAuditoria.objects.filter(
            usuario=user,
            accion="PROCESAR_CARGA_VIAJES",
            metadata__lote_id__in=batch_ids,
        ).order_by("-creado_en"):
            lid = str((ev.metadata or {}).get("lote_id", ""))
            if lid and lid not in audit_by_lote:
                audit_by_lote[lid] = ev.metadata or {}

    return {
        "results": [
            _batch_summary(batch, audit_by_lote.get(str(batch.id)))
            for batch in current_page.object_list
        ],
        "pagination": {
            "page": current_page.number,
            "page_size": paginator.per_page,
            "total": paginator.count,
            "pages": paginator.num_pages,
        },
        "summary_kpis": {
            "total_lotes": paginator.count,
            "total_filas_historico": aggregates["total_filas_historico"] or 0,
            "total_aprobadas_historico": aggregates["total_aprobadas_historico"] or 0,
            "total_rechazadas_historico": (
                aggregates["total_rechazadas_historico"] or 0
            ),
        },
    }


def _clean_display_val(val):
    if (
        isinstance(val, str)
        and len(val) == 19
        and (val.endswith(" 00:00:00") or val.endswith("T00:00:00"))
    ):
        return val[:10]
    if isinstance(val, float) and val.is_integer():
        return int(val)
    return val


def _safe_decrypt_pii(token):
    if not token:
        return ""
    try:
        return decrypt_pii(token)
    except EncryptionConfigurationError:
        return "🔒 Dato cifrado"


def _enrich_error_for_owner(err):
    enriched = dict(err or {})
    raw_rut = _safe_decrypt_pii(enriched.get("rut_cifrado")) or enriched.get(
        "rut_ingresado", ""
    )
    raw_nombre = _safe_decrypt_pii(enriched.get("nombre_cifrado")) or enriched.get(
        "nombre_ingresado", ""
    )
    code = enriched.get("code", "ERROR")
    sugerencia_rut = enriched.get("sugerencia_rut")
    if not sugerencia_rut and code == "INVALID_RUT" and raw_rut:
        sugerencia_rut = suggest_rut_correction(raw_rut)

    enriched["rut_ingresado"] = raw_rut or "—"
    enriched["nombre_ingresado"] = raw_nombre or "—"
    enriched["sugerencia_rut"] = sugerencia_rut
    enriched.setdefault(
        "campo_error",
        (
            "rut"
            if code in ("INVALID_RUT", "PERSON_NOT_FOUND")
            else (
                "habilitacion"
                if code == "PERSON_INACTIVE"
                else ("nombre" if code == "IDENTITY_MISMATCH" else "rut_nombre")
            )
        ),
    )
    return enriched


def get_upload_detail(user, batch_id):
    batch = LoteCarga.objects.filter(cargador=user, id=batch_id).first()
    if batch is None:
        return None

    data = _batch_summary(batch)
    raw_errors_list = batch.detalle_errores or []
    errors_list = [_enrich_error_for_owner(err) for err in raw_errors_list]
    data["detalle_errores"] = errors_list

    approved_qs = list(batch.registros.all().order_by("fila_origen"))
    dynamic_cols = []
    seen_cols = set()
    sample_token = ""
    registros_aprobados = []

    for record in approved_qs:
        payload = record.payload_datos or {}
        rut_token = str(payload.get("rut_cifrado") or "")
        nombre_token = str(payload.get("nombre_cifrado") or "")
        if not sample_token and rut_token:
            sample_token = f"{rut_token[:12]}..."

        fecha_vuelo = payload.get("fecha_vuelo")
        tipo_fecha_vuelo = payload.get("tipo_fecha_vuelo")
        datos_dinamicos = {}
        for key, val in payload.items():
            if key not in RESERVED_PAYLOAD_KEYS:
                cleaned_val = _clean_display_val(val)
                if fecha_vuelo is None and key.strip().lower() in (
                    "fecha_vuelo",
                    "fecha vuelo",
                    "fecha_viaje",
                    "fecha viaje",
                    "fecha",
                ):
                    fecha_vuelo = cleaned_val
                datos_dinamicos[key] = cleaned_val
                if key not in seen_cols:
                    seen_cols.add(key)
                    dynamic_cols.append(key)

        cleaned_fecha = _clean_display_val(fecha_vuelo) or "—"
        if not tipo_fecha_vuelo and cleaned_fecha != "—":
            _, tipo_fecha_vuelo = classify_flight_date(cleaned_fecha)

        registros_aprobados.append(
            {
                "id": str(record.id),
                "fila_origen": record.fila_origen,
                "fecha_procesamiento": record.fecha_procesamiento.isoformat(),
                "estado_validacion": record.estado_validacion,
                "faena": payload.get("faena") or "Sin asignar",
                "centro_costo": payload.get("centro_costo") or "General",
                "estado_habilitacion": payload.get("estado_habilitacion")
                or "Habilitado",
                "fecha_vuelo": cleaned_fecha,
                "tipo_fecha_vuelo": tipo_fecha_vuelo or "No informada",
                "origen": _clean_display_val(payload.get("origen")) or "—",
                "destino": _clean_display_val(payload.get("destino")) or "—",
                "aerolinea": _clean_display_val(payload.get("aerolinea")) or "—",
                "turno": _clean_display_val(payload.get("turno")) or "—",
                "telefono_contacto": _clean_display_val(
                    payload.get("telefono_contacto")
                )
                or "—",
                "anotaciones": _clean_display_val(payload.get("anotaciones")) or "—",
                "rut_cifrado_preview": (
                    f"{rut_token[:14]}..." if rut_token else "gAAAAAB..."
                ),
                "nombre_cifrado_preview": (
                    f"{nombre_token[:14]}..." if nombre_token else "gAAAAAB..."
                ),
                "datos_dinamicos": datos_dinamicos,
            }
        )

    audit_event = (
        RegistroAuditoria.objects.filter(
            usuario=user,
            accion="PROCESAR_CARGA_VIAJES",
            metadata__lote_id=str(batch.id),
        )
        .order_by("-creado_en")
        .first()
    )
    audit_meta = (
        audit_event.metadata
        if audit_event and isinstance(audit_event.metadata, dict)
        else {}
    )
    stored_trace = audit_meta.get("pipeline_trace")
    if stored_trace:
        pipeline_trace = stored_trace
        if not dynamic_cols and stored_trace.get("columnas_dinamicas_jsonb"):
            dynamic_cols = list(stored_trace["columnas_dinamicas_jsonb"])
    else:
        vacias = sum(1 for e in errors_list if e.get("code") == "EMPTY_REQUIRED_VALUE")
        mal_rut = sum(1 for e in errors_list if e.get("code") == "INVALID_RUT")
        mal_maestro = sum(
            1
            for e in errors_list
            if e.get("code")
            in ("PERSON_NOT_FOUND", "PERSON_INACTIVE", "IDENTITY_MISMATCH")
        )
        pipeline_trace = {
            "filas_leidas_excel": batch.total_filas or 0,
            "filas_vacias_ignoradas": vacias,
            "aprobadas_modulo11": (batch.filas_procesadas or 0) + mal_maestro,
            "rechazadas_modulo11": mal_rut,
            "aprobadas_maestro_y_faena": batch.filas_procesadas or 0,
            "rechazadas_maestro": mal_maestro,
            "campos_pii_cifrados_fernet": (batch.filas_procesadas or 0) * 2,
            "columnas_dinamicas_jsonb": dynamic_cols,
            "ejemplo_token_cifrado": sample_token or "gAAAAAB...",
        }

    filas_tabla = []
    for item in registros_aprobados:
        filas_tabla.append(
            {
                "fila": item["fila_origen"],
                "estado_fila": "APROBADO",
                "faena": item["faena"],
                "centro_costo": item["centro_costo"],
                "estado_habilitacion": item["estado_habilitacion"],
                "fecha_vuelo": item["fecha_vuelo"],
                "tipo_fecha_vuelo": item["tipo_fecha_vuelo"],
                "origen": item["origen"],
                "destino": item["destino"],
                "aerolinea": item["aerolinea"],
                "turno": item["turno"],
                "telefono_contacto": item["telefono_contacto"],
                "anotaciones": item["anotaciones"],
                "rut_cifrado_preview": item["rut_cifrado_preview"],
                "nombre_cifrado_preview": item["nombre_cifrado_preview"],
                "datos_dinamicos": item["datos_dinamicos"],
                "code": "OK",
                "message": (
                    "Identidad validada en Maestro y PII cifrada con "
                    "Fernet AES-128 en JSONB."
                ),
            }
        )
    for err in errors_list:
        dyn = err.get("datos_dinamicos") or {}
        if isinstance(dyn, dict):
            for k in dyn.keys():
                if k not in seen_cols:
                    seen_cols.add(k)
                    dynamic_cols.append(k)
        fecha_err = _clean_display_val(err.get("fecha_vuelo")) or "—"
        tipo_fecha_err = err.get("tipo_fecha_vuelo") or (
            classify_flight_date(fecha_err)[1] if fecha_err != "—" else "No informada"
        )
        filas_tabla.append(
            {
                "fila": err.get("fila", 0),
                "estado_fila": "RECHAZADO",
                "faena": "—",
                "centro_costo": "—",
                "estado_habilitacion": (
                    "Inhabilitado" if err.get("code") == "PERSON_INACTIVE" else "—"
                ),
                "fecha_vuelo": fecha_err,
                "tipo_fecha_vuelo": tipo_fecha_err,
                "origen": _clean_display_val(err.get("origen")) or "—",
                "destino": _clean_display_val(err.get("destino")) or "—",
                "aerolinea": _clean_display_val(err.get("aerolinea")) or "—",
                "turno": _clean_display_val(err.get("turno")) or "—",
                "telefono_contacto": _clean_display_val(err.get("telefono_contacto"))
                or "—",
                "anotaciones": _clean_display_val(err.get("anotaciones")) or "—",
                "rut_cifrado_preview": "No persistido",
                "nombre_cifrado_preview": "No persistido",
                "rut_ingresado": err.get("rut_ingresado") or "—",
                "nombre_ingresado": err.get("nombre_ingresado") or "—",
                "sugerencia_rut": err.get("sugerencia_rut"),
                "campo_error": err.get("campo_error"),
                "corregido": bool(err.get("corregido")),
                "lote_correccion_id": err.get("lote_correccion_id"),
                "datos_dinamicos": dyn if isinstance(dyn, dict) else {},
                "code": err.get("code", "ERROR"),
                "message": err.get("message", "Fila rechazada en validación."),
            }
        )
    filas_tabla.sort(
        key=lambda r: (
            r["fila"] or 0,
            0 if r["estado_fila"] == "APROBADO" else 1,
        )
    )

    dup_warn = audit_meta.get("duplicate_warning") or (
        (pipeline_trace or {}).get("duplicate_warning")
    )
    data["es_archivo_duplicado"] = bool(
        audit_meta.get("es_archivo_duplicado")
        or (dup_warn and dup_warn.get("detected"))
    )
    data["tipo_duplicidad"] = audit_meta.get("tipo_duplicidad") or (
        dup_warn.get("match_type") if isinstance(dup_warn, dict) else "NONE"
    )
    data["duplicate_warning"] = dup_warn
    data["registros_aprobados"] = registros_aprobados
    data["columnas_dinamicas"] = dynamic_cols
    data["pipeline_trace"] = pipeline_trace
    data["filas_tabla"] = filas_tabla
    return data
