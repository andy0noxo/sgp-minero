import math
import uuid
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from django.db import transaction
from django.utils import timezone

from core.models import LoteCarga, Maestro_Personas, RegistroAuditoria, RegistroViaje
from core.services.encryption import EncryptionConfigurationError, encrypt_pii
from core.services.excel_reader import (
    FileProcessingError,
    classify_flight_date,
    compute_excel_fingerprint,
    evaluate_duplicate_upload,
    read_rows,
)
from core.services.identity_matcher import find_matching_person
from core.services.mapper import MapperValidationError, validate_mapper
from core.services.rut_validator import (
    RutValidationError,
    suggest_rut_correction,
    validate_rut,
)

OPTIONAL_FIELD_TO_PAYLOAD_KEY = {
    "map_origen": "origen",
    "map_destino": "destino",
    "map_aerolinea": "aerolinea",
    "map_turno": "turno",
    "map_telefono": "telefono_contacto",
    "map_anotaciones": "anotaciones",
}


def _json_value(value):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    if isinstance(value, datetime):
        if (
            value.hour == 0
            and value.minute == 0
            and value.second == 0
            and value.microsecond == 0
        ):
            return value.date().isoformat()
        return value.isoformat(sep=" ")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, float):
        return int(value) if value.is_integer() else value
    if isinstance(value, Decimal):
        return int(value) if value == int(value) else float(value)
    if isinstance(value, str):
        text = value.strip()
        if len(text) == 19 and (
            text.endswith(" 00:00:00") or text.endswith("T00:00:00")
        ):
            return text[:10]
        return text
    return value


def _safe_encrypt_pii(value):
    if not value:
        return None
    try:
        return encrypt_pii(value)
    except EncryptionConfigurationError:
        return None


def _clean_raw_input(value):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return ""
    norm = _json_value(value)
    return "" if norm is None else str(norm).strip()


def _extract_row_payload(row, mapping):
    payload = {str(key): _json_value(value) for key, value in row.items()}
    payload.pop(mapping["map_rut"], None)
    payload.pop(mapping["map_nombre"], None)

    mapped_fecha_col = mapping.get("map_fecha_vuelo")
    if mapped_fecha_col:
        raw_fecha = row.get(mapped_fecha_col)
        payload.pop(mapped_fecha_col, None)
        fecha_norm, tipo_fecha = classify_flight_date(raw_fecha)
        payload["fecha_vuelo"] = fecha_norm or None
        payload["tipo_fecha_vuelo"] = tipo_fecha

    for (
        opt_map_key,
        target_payload_key,
    ) in OPTIONAL_FIELD_TO_PAYLOAD_KEY.items():
        mapped_col = mapping.get(opt_map_key)
        if mapped_col:
            val = _json_value(row.get(mapped_col))
            payload.pop(mapped_col, None)
            payload[target_payload_key] = val

    return payload


def _build_rejected_error_pair(
    row_number,
    code,
    message,
    campo_error,
    raw_rut_str,
    raw_name_str,
    row_payload,
):
    reserved_std = {
        "fecha_vuelo",
        "tipo_fecha_vuelo",
        "origen",
        "destino",
        "aerolinea",
        "turno",
        "telefono_contacto",
        "anotaciones",
    }
    datos_dinamicos = {
        k: v for k, v in row_payload.items() if k not in reserved_std and v is not None
    }
    sugerencia_rut = (
        suggest_rut_correction(raw_rut_str)
        if code == "INVALID_RUT" and raw_rut_str
        else None
    )
    common_fields = {
        "fila": row_number,
        "code": code,
        "message": message,
        "campo_error": campo_error,
        "fecha_vuelo": row_payload.get("fecha_vuelo"),
        "tipo_fecha_vuelo": row_payload.get("tipo_fecha_vuelo"),
        "origen": row_payload.get("origen"),
        "destino": row_payload.get("destino"),
        "aerolinea": row_payload.get("aerolinea"),
        "turno": row_payload.get("turno"),
        "telefono_contacto": row_payload.get("telefono_contacto"),
        "anotaciones": row_payload.get("anotaciones"),
        "datos_dinamicos": datos_dinamicos,
        "corregido": False,
    }
    db_entry = {
        **common_fields,
        "rut_cifrado": _safe_encrypt_pii(raw_rut_str),
        "nombre_cifrado": _safe_encrypt_pii(raw_name_str),
    }
    response_entry = {
        **common_fields,
        "rut_ingresado": raw_rut_str or "—",
        "nombre_ingresado": raw_name_str or "—",
        "sugerencia_rut": sugerencia_rut,
    }
    return db_entry, response_entry


def process_travel_file(uploaded_file, mapping, user, row_edits=None):
    if Path(uploaded_file.name).suffix.lower() != ".xlsx":
        raise FileProcessingError("La carga de viajes solo acepta archivos .xlsx.")
    try:
        dataframe = read_rows(uploaded_file)
        mapping = validate_mapper(
            mapping, [str(column) for column in dataframe.columns]
        )
    except (FileProcessingError, MapperValidationError):
        raise

    rows = list(dataframe.to_dict(orient="records"))
    if isinstance(row_edits, dict) and row_edits:
        valid_cols = {str(col) for col in dataframe.columns}
        for idx, row in enumerate(rows, start=2):
            edits = row_edits.get(str(idx)) or row_edits.get(idx)
            if isinstance(edits, dict):
                for col_key, new_val in edits.items():
                    if col_key in valid_cols:
                        row[col_key] = new_val

    file_fingerprint = compute_excel_fingerprint(uploaded_file, dataframe=dataframe)
    duplicate_warning = evaluate_duplicate_upload(file_fingerprint, user=user)

    db_errors = []
    response_errors = []
    processed = 0

    filas_leidas_excel = len(rows)
    filas_vacias_ignoradas = 0
    aprobadas_modulo11 = 0
    rechazadas_modulo11 = 0
    aprobadas_maestro_y_faena = 0
    rechazadas_maestro = 0
    sample_token = ""

    # Precarga masiva de personas en O(1) para evitar el problema N+1 SQL
    # en lotes grandes (US-14 / SGP-26)
    candidate_ruts = set()
    for row in rows:
        rut_value = row.get(mapping["map_rut"])
        if rut_value is not None:
            try:
                candidate_ruts.add(validate_rut(rut_value))
            except RutValidationError:
                pass

    people_dict = {
        p.rut: p for p in Maestro_Personas.objects.filter(rut__in=candidate_ruts)
    }

    records_to_create = []

    with transaction.atomic():
        batch = LoteCarga.objects.create(
            cargador=user,
            nombre_archivo_origen=uploaded_file.name,
            total_filas=len(rows),
        )

        for row_number, row in enumerate(rows, start=2):
            rut_value = row.get(mapping["map_rut"])
            name_value = row.get(mapping["map_nombre"])
            raw_rut_str = _clean_raw_input(rut_value)
            raw_name_str = _clean_raw_input(name_value)

            if not raw_rut_str or not raw_name_str:
                filas_vacias_ignoradas += 1
                campo_err = (
                    "rut_nombre"
                    if not raw_rut_str and not raw_name_str
                    else ("rut" if not raw_rut_str else "nombre")
                )
                row_payload = _extract_row_payload(row, mapping)
                db_err, resp_err = _build_rejected_error_pair(
                    row_number,
                    "EMPTY_REQUIRED_VALUE",
                    "La fila no contiene RUT y nombre completos.",
                    campo_err,
                    raw_rut_str,
                    raw_name_str,
                    row_payload,
                )
                db_errors.append(db_err)
                response_errors.append(resp_err)
                continue

            try:
                normalized_rut = validate_rut(rut_value)
                aprobadas_modulo11 += 1
            except RutValidationError as exc:
                rechazadas_modulo11 += 1
                row_payload = _extract_row_payload(row, mapping)
                db_err, resp_err = _build_rejected_error_pair(
                    row_number,
                    "INVALID_RUT",
                    str(exc),
                    "rut",
                    raw_rut_str,
                    raw_name_str,
                    row_payload,
                )
                db_errors.append(db_err)
                response_errors.append(resp_err)
                continue

            person, identity_error = find_matching_person(
                normalized_rut, name_value, people_dict=people_dict
            )
            if identity_error:
                rechazadas_maestro += 1
                code = (
                    "PERSON_NOT_FOUND"
                    if "no existe" in identity_error
                    else (
                        "PERSON_INACTIVE"
                        if "habilitada" in identity_error
                        else "IDENTITY_MISMATCH"
                    )
                )
                campo_err = (
                    "rut"
                    if code == "PERSON_NOT_FOUND"
                    else ("habilitacion" if code == "PERSON_INACTIVE" else "nombre")
                )
                row_payload = _extract_row_payload(row, mapping)
                db_err, resp_err = _build_rejected_error_pair(
                    row_number,
                    code,
                    identity_error,
                    campo_err,
                    raw_rut_str,
                    raw_name_str,
                    row_payload,
                )
                db_errors.append(db_err)
                response_errors.append(resp_err)
                continue

            aprobadas_maestro_y_faena += 1
            payload = _extract_row_payload(row, mapping)

            cifrado_rut = encrypt_pii(normalized_rut)
            cifrado_nombre = encrypt_pii(person.nombre_completo)
            if not sample_token and cifrado_rut:
                sample_token = f"{cifrado_rut[:12]}..."

            payload.update(
                {
                    "rut_cifrado": cifrado_rut,
                    "nombre_cifrado": cifrado_nombre,
                    "faena": person.faena,
                    "centro_costo": person.centro_costo,
                    "estado_habilitacion": (
                        "Habilitado" if person.estado_habilitacion else "Inhabilitado"
                    ),
                }
            )
            records_to_create.append(
                RegistroViaje(
                    id=uuid.uuid4(),
                    lote=batch,
                    cargador=user,
                    nombre_archivo_origen=uploaded_file.name,
                    fila_origen=row_number,
                    estado_validacion=RegistroViaje.EstadoValidacion.APROBADO,
                    payload_datos=payload,
                )
            )
            processed += 1

        if records_to_create:
            RegistroViaje.objects.bulk_create(records_to_create, batch_size=1000)

        mapped_columns_set = set(mapping.values())
        dynamic_cols = [
            str(col) for col in dataframe.columns if col not in mapped_columns_set
        ]

        pipeline_trace = {
            "filas_leidas_excel": filas_leidas_excel,
            "filas_vacias_ignoradas": filas_vacias_ignoradas,
            "aprobadas_modulo11": aprobadas_modulo11,
            "rechazadas_modulo11": rechazadas_modulo11,
            "aprobadas_maestro_y_faena": aprobadas_maestro_y_faena,
            "rechazadas_maestro": rechazadas_maestro,
            "campos_pii_cifrados_fernet": processed * 2,
            "columnas_dinamicas_jsonb": dynamic_cols,
            "ejemplo_token_cifrado": sample_token or "gAAAAAB...",
            "file_fingerprint": file_fingerprint,
            "duplicate_warning": duplicate_warning,
            "filas_editadas_pre_envio": (
                len(row_edits) if isinstance(row_edits, dict) else 0
            ),
        }

        batch.filas_procesadas = processed
        batch.filas_rechazadas = len(db_errors)
        batch.estado = (
            LoteCarga.Estado.COMPLETADO_CON_ERRORES
            if db_errors
            else LoteCarga.Estado.COMPLETADO
        )
        batch.detalle_errores = db_errors
        batch.fecha_termino = timezone.now()
        batch.save(
            update_fields=(
                "filas_procesadas",
                "filas_rechazadas",
                "detalle_errores",
                "estado",
                "fecha_termino",
            )
        )
        prev_info = duplicate_warning.get("previous_upload") or {}
        RegistroAuditoria.objects.create(
            usuario=user,
            accion="PROCESAR_CARGA_VIAJES",
            modulo="INGESTA",
            resultado=RegistroAuditoria.Resultado.EXITOSO,
            metadata={
                "lote_id": str(batch.id),
                "nombre_archivo": uploaded_file.name,
                "total_procesados": processed,
                "total_errores": len(db_errors),
                "es_archivo_duplicado": bool(duplicate_warning.get("detected")),
                "tipo_duplicidad": duplicate_warning.get("match_type", "NONE"),
                "lote_previo_id": prev_info.get("lote_id"),
                "archivo_previo": prev_info.get("nombre_archivo"),
                "file_fingerprint": file_fingerprint,
                "duplicate_warning": duplicate_warning,
                "pipeline_trace": pipeline_trace,
            },
        )
        if duplicate_warning.get("detected"):
            RegistroAuditoria.objects.create(
                usuario=user,
                accion="RECARGA_ARCHIVO_DUPLICADO",
                modulo="INGESTA",
                resultado=RegistroAuditoria.Resultado.EXITOSO,
                metadata={
                    "lote_id": str(batch.id),
                    "nombre_archivo": uploaded_file.name,
                    "lote_previo_id": prev_info.get("lote_id"),
                    "archivo_previo": prev_info.get("nombre_archivo"),
                    "fecha_carga_previa": prev_info.get("fecha_carga"),
                    "cargador_previo": prev_info.get("cargador_email"),
                    "tipo_duplicidad": duplicate_warning.get("match_type"),
                    "severidad_duplicidad": duplicate_warning.get("severity"),
                    "titulo_alerta": duplicate_warning.get("title"),
                    "mensaje_alerta": duplicate_warning.get("message"),
                    "checks_duplicidad": duplicate_warning.get("checks"),
                    "total_procesados": processed,
                    "total_errores": len(db_errors),
                    "es_archivo_duplicado": True,
                    "file_fingerprint": file_fingerprint,
                },
            )

    return {
        "lote_id": str(batch.id),
        "total_filas": len(rows),
        "total_procesados": processed,
        "total_errores": len(response_errors),
        "detalle_errores": response_errors,
        "pipeline_trace": pipeline_trace,
        "file_fingerprint": file_fingerprint,
        "duplicate_warning": duplicate_warning,
    }


def process_corrected_rows(rows_payload, user, source_batch_id=None):
    """
    Reprocesa en transacción atómica una lista de filas previamente rechazadas
    que fueron corregidas manualmente por el Cargador en la interfaz web.
    """
    if not isinstance(rows_payload, list) or not rows_payload:
        raise FileProcessingError(
            "Debe enviar al menos una fila corregida para reprocesar."
        )

    source_batch = None
    if source_batch_id:
        source_batch = LoteCarga.objects.filter(
            id=source_batch_id, cargador=user
        ).first()

    source_label = (
        f"Corrección de {source_batch.nombre_archivo_origen} "
        f"(Lote #{str(source_batch.id)[:8].upper()})"
        if source_batch
        else "Corrección manual de nómina"
    )

    candidate_ruts = set()
    for item in rows_payload:
        raw_r = item.get("rut")
        if raw_r:
            try:
                candidate_ruts.add(validate_rut(raw_r))
            except RutValidationError:
                pass

    people_dict = {
        p.rut: p for p in Maestro_Personas.objects.filter(rut__in=candidate_ruts)
    }

    db_errors = []
    response_errors = []
    records_to_create = []
    corrected_row_numbers = set()
    processed = 0
    aprobadas_modulo11 = 0
    rechazadas_modulo11 = 0
    rechazadas_maestro = 0
    filas_vacias = 0
    sample_token = ""
    dynamic_cols_seen = []

    with transaction.atomic():
        batch = LoteCarga.objects.create(
            cargador=user,
            nombre_archivo_origen=source_label,
            total_filas=len(rows_payload),
        )

        for idx, item in enumerate(rows_payload, start=2):
            row_number = int(item.get("fila") or idx)
            raw_rut_str = _clean_raw_input(item.get("rut"))
            raw_name_str = _clean_raw_input(item.get("nombre"))

            row_payload = {}
            raw_fecha = item.get("fecha_vuelo")
            if raw_fecha and str(raw_fecha).strip() not in ("—", "None"):
                fecha_norm, tipo_fecha = classify_flight_date(raw_fecha)
                row_payload["fecha_vuelo"] = fecha_norm or None
                row_payload["tipo_fecha_vuelo"] = tipo_fecha

            for key in (
                "origen",
                "destino",
                "aerolinea",
                "turno",
                "telefono_contacto",
                "anotaciones",
            ):
                val = _json_value(item.get(key))
                if val not in (None, "", "—"):
                    row_payload[key] = val

            extra = item.get("datos_dinamicos")
            if isinstance(extra, dict):
                for ek, ev in extra.items():
                    clean_ek = str(ek).strip()
                    if clean_ek and ev not in (None, "", "—"):
                        row_payload[clean_ek] = _json_value(ev)
                        if clean_ek not in dynamic_cols_seen:
                            dynamic_cols_seen.append(clean_ek)

            if not raw_rut_str or not raw_name_str:
                filas_vacias += 1
                campo_err = (
                    "rut_nombre"
                    if not raw_rut_str and not raw_name_str
                    else ("rut" if not raw_rut_str else "nombre")
                )
                db_err, resp_err = _build_rejected_error_pair(
                    row_number,
                    "EMPTY_REQUIRED_VALUE",
                    "La fila no contiene RUT y nombre completos.",
                    campo_err,
                    raw_rut_str,
                    raw_name_str,
                    row_payload,
                )
                db_errors.append(db_err)
                response_errors.append(resp_err)
                continue

            try:
                normalized_rut = validate_rut(raw_rut_str)
                aprobadas_modulo11 += 1
            except RutValidationError as exc:
                rechazadas_modulo11 += 1
                db_err, resp_err = _build_rejected_error_pair(
                    row_number,
                    "INVALID_RUT",
                    str(exc),
                    "rut",
                    raw_rut_str,
                    raw_name_str,
                    row_payload,
                )
                db_errors.append(db_err)
                response_errors.append(resp_err)
                continue

            person, identity_error = find_matching_person(
                normalized_rut, raw_name_str, people_dict=people_dict
            )
            if identity_error:
                rechazadas_maestro += 1
                code = (
                    "PERSON_NOT_FOUND"
                    if "no existe" in identity_error
                    else (
                        "PERSON_INACTIVE"
                        if "habilitada" in identity_error
                        else "IDENTITY_MISMATCH"
                    )
                )
                campo_err = (
                    "rut"
                    if code == "PERSON_NOT_FOUND"
                    else ("habilitacion" if code == "PERSON_INACTIVE" else "nombre")
                )
                db_err, resp_err = _build_rejected_error_pair(
                    row_number,
                    code,
                    identity_error,
                    campo_err,
                    raw_rut_str,
                    raw_name_str,
                    row_payload,
                )
                db_errors.append(db_err)
                response_errors.append(resp_err)
                continue

            cifrado_rut = encrypt_pii(normalized_rut)
            cifrado_nombre = encrypt_pii(person.nombre_completo)
            if not sample_token and cifrado_rut:
                sample_token = f"{cifrado_rut[:12]}..."

            payload = {
                **row_payload,
                "rut_cifrado": cifrado_rut,
                "nombre_cifrado": cifrado_nombre,
                "faena": person.faena,
                "centro_costo": person.centro_costo,
                "estado_habilitacion": (
                    "Habilitado" if person.estado_habilitacion else "Inhabilitado"
                ),
            }
            records_to_create.append(
                RegistroViaje(
                    id=uuid.uuid4(),
                    lote=batch,
                    cargador=user,
                    nombre_archivo_origen=source_label,
                    fila_origen=row_number,
                    estado_validacion=RegistroViaje.EstadoValidacion.APROBADO,
                    payload_datos=payload,
                )
            )
            corrected_row_numbers.add(row_number)
            processed += 1

        if records_to_create:
            RegistroViaje.objects.bulk_create(records_to_create, batch_size=1000)

        pipeline_trace = {
            "filas_leidas_excel": len(rows_payload),
            "filas_vacias_ignoradas": filas_vacias,
            "aprobadas_modulo11": aprobadas_modulo11,
            "rechazadas_modulo11": rechazadas_modulo11,
            "aprobadas_maestro_y_faena": processed,
            "rechazadas_maestro": rechazadas_maestro,
            "campos_pii_cifrados_fernet": processed * 2,
            "columnas_dinamicas_jsonb": dynamic_cols_seen,
            "ejemplo_token_cifrado": sample_token or "gAAAAAB...",
            "lote_origen_id": str(source_batch.id) if source_batch else None,
        }

        batch.filas_procesadas = processed
        batch.filas_rechazadas = len(db_errors)
        batch.estado = (
            LoteCarga.Estado.COMPLETADO_CON_ERRORES
            if db_errors
            else LoteCarga.Estado.COMPLETADO
        )
        batch.detalle_errores = db_errors
        batch.fecha_termino = timezone.now()
        batch.save(
            update_fields=(
                "filas_procesadas",
                "filas_rechazadas",
                "detalle_errores",
                "estado",
                "fecha_termino",
            )
        )

        # Marcar filas subsanadas en el lote de origen para evitar doble corrección
        if source_batch and corrected_row_numbers:
            updated_source_errors = []
            for orig_err in source_batch.detalle_errores or []:
                err_copy = dict(orig_err)
                if err_copy.get("fila") in corrected_row_numbers:
                    err_copy["corregido"] = True
                    err_copy["lote_correccion_id"] = str(batch.id)
                updated_source_errors.append(err_copy)
            source_batch.detalle_errores = updated_source_errors
            source_batch.save(update_fields=("detalle_errores",))

        RegistroAuditoria.objects.create(
            usuario=user,
            accion="REPROCESAR_FILAS_CORREGIDAS",
            modulo="INGESTA",
            resultado=RegistroAuditoria.Resultado.EXITOSO,
            metadata={
                "lote_id": str(batch.id),
                "lote_origen_id": str(source_batch.id) if source_batch else None,
                "nombre_archivo": source_label,
                "total_procesados": processed,
                "total_errores": len(db_errors),
                "filas_corregidas": sorted(corrected_row_numbers),
                "pipeline_trace": pipeline_trace,
            },
        )

    return {
        "lote_id": str(batch.id),
        "lote_origen_id": str(source_batch.id) if source_batch else None,
        "total_filas": len(rows_payload),
        "total_procesados": processed,
        "total_errores": len(response_errors),
        "filas_corregidas": sorted(corrected_row_numbers),
        "detalle_errores": response_errors,
        "pipeline_trace": pipeline_trace,
    }
