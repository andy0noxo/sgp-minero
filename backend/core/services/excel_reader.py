from datetime import date, datetime
import hashlib
import math
from pathlib import Path
import re
from zipfile import BadZipFile

import pandas as pd


class FileProcessingError(ValueError):
    pass


MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024


def format_cell_preview(val):
    if val is None or pd.isna(val):
        return ""
    if isinstance(val, datetime):
        if (
            val.hour == 0
            and val.minute == 0
            and val.second == 0
            and val.microsecond == 0
        ):
            return val.date().isoformat()
        return val.strftime("%Y-%m-%d %H:%M")
    if isinstance(val, date):
        return val.isoformat()
    if isinstance(val, float):
        if math.isnan(val):
            return ""
        if val.is_integer():
            return str(int(val))
    text = str(val).strip()
    if len(text) == 19 and (text.endswith(" 00:00:00") or text.endswith("T00:00:00")):
        return text[:10]
    return text


def classify_flight_date(val):
    """
    Normaliza y clasifica el formato de fecha de vuelo según los casos reales
    de uso en logística minera (solicitud de emisión, vuelo comercial/chárter
    con hora asignada, tramo horario AM/PM o ciclo ida/regreso).
    """
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return "", "Sin fecha informada"
    try:
        if pd.isna(val):
            return "", "Sin fecha informada"
    except (TypeError, ValueError):
        pass

    if isinstance(val, datetime):
        if (
            val.hour == 0
            and val.minute == 0
            and val.second == 0
            and val.microsecond == 0
        ):
            return val.date().isoformat(), "Solicitud de emisión (Solo fecha)"
        return (
            val.strftime("%Y-%m-%d %H:%M"),
            "Vuelo comercial/chárter (Fecha y hora)",
        )
    if isinstance(val, date):
        return val.isoformat(), "Solicitud de emisión (Solo fecha)"

    text = str(val).strip()
    if not text:
        return "", "Sin fecha informada"

    if len(text) == 19 and (text.endswith(" 00:00:00") or text.endswith("T00:00:00")):
        return text[:10], "Solicitud de emisión (Solo fecha)"

    lower = text.lower()

    # Caso 1: Ciclo de turno Ida y Regreso (ej. "2026-11-15 al 2026-11-22")
    if " al " in lower or (" - " in lower and len(text) >= 21):
        return text, "Ciclo Ida y Regreso (Turno)"

    # Caso 2: Vuelo Chárter o Comercial con código de vuelo identificado
    if any(
        kw in lower
        for kw in (
            "charter",
            "chárter",
            "vuelo",
            "la-",
            "la ",
            "sky",
            "jetsmart",
            "bus",
        )
    ):
        return text, "Vuelo Chárter / Comercial asignado"

    # Caso 3: Reserva por tramo horario (AM / PM / Mañana / Tarde / Noche)
    if any(
        kw in lower
        for kw in (" am", " pm", "(am)", "(pm)", "mañana", "manana", "tarde", "noche")
    ):
        return text, "Solicitud por tramo horario (AM/PM)"

    # Caso 4: Fecha con hora explícita HH:MM (ej. "2026-11-15 08:30")
    dt_match = re.match(
        r"^(\d{4})[-/](\d{2})[-/](\d{2})[T\s]+(\d{2}:\d{2})(?::\d{2})?$", text
    )
    if dt_match:
        y, m, d, hm = dt_match.groups()
        if hm == "00:00":
            return f"{y}-{m}-{d}", "Solicitud de emisión (Solo fecha)"
        return f"{y}-{m}-{d} {hm}", "Vuelo comercial/chárter (Fecha y hora)"

    dt_cl_match = re.match(
        r"^(\d{2})[-/](\d{2})[-/](\d{4})\s+(\d{2}:\d{2})(?::\d{2})?$", text
    )
    if dt_cl_match:
        d, m, y, hm = dt_cl_match.groups()
        if hm == "00:00":
            return f"{y}-{m}-{d}", "Solicitud de emisión (Solo fecha)"
        return f"{y}-{m}-{d} {hm}", "Vuelo comercial/chárter (Fecha y hora)"

    # Caso 5: Solo fecha en formato ISO (YYYY-MM-DD) o Chileno (DD/MM/YYYY o DD-MM-YYYY)
    iso_match = re.match(r"^(\d{4})[-/](\d{2})[-/](\d{2})$", text)
    if iso_match:
        y, m, d = iso_match.groups()
        return f"{y}-{m}-{d}", "Solicitud de emisión (Solo fecha)"

    cl_match = re.match(r"^(\d{2})[-/](\d{2})[-/](\d{4})$", text)
    if cl_match:
        d, m, y = cl_match.groups()
        return f"{y}-{m}-{d}", "Solicitud de emisión (Solo fecha)"

    return text, "Formato de fecha de contratista"


def _validate_file(uploaded_file, allowed_extensions):
    extension = Path(uploaded_file.name).suffix.lower()
    if extension not in allowed_extensions:
        raise FileProcessingError("Formato de archivo no permitido.")
    if uploaded_file.size > MAX_UPLOAD_SIZE_BYTES:
        raise FileProcessingError("El archivo supera el límite de 10 MB.")
    if uploaded_file.size == 0:
        raise FileProcessingError("El archivo está vacío.")
    return extension


def read_headers(uploaded_file):
    _validate_file(uploaded_file, {".xlsx"})
    try:
        uploaded_file.seek(0)
        dataframe = pd.read_excel(uploaded_file, nrows=0, engine="openpyxl")
    except (BadZipFile, OSError, ValueError, TypeError) as exc:
        raise FileProcessingError("El archivo Excel no se puede leer.") from exc
    columns = [str(column).strip() for column in dataframe.columns]
    if not columns or any(not column for column in columns):
        raise FileProcessingError("El archivo no contiene encabezados válidos.")
    if len(columns) != len(set(columns)):
        raise FileProcessingError("El archivo contiene encabezados duplicados.")
    return columns


def compute_excel_fingerprint(uploaded_file, dataframe=None):
    if dataframe is None:
        _validate_file(uploaded_file, {".xlsx"})
        try:
            uploaded_file.seek(0)
            dataframe = pd.read_excel(uploaded_file, engine="openpyxl", dtype=object)
        except (BadZipFile, OSError, ValueError, TypeError) as exc:
            raise FileProcessingError("El archivo Excel no se puede leer.") from exc

    columns = [str(column).strip() for column in dataframe.columns]
    headers_normalized = [col.lower() for col in columns]
    non_empty_mask = ~dataframe.isna().all(axis=1)
    non_empty_df = dataframe[non_empty_mask]
    non_empty_rows_count = int(len(non_empty_df))

    row_hashes = []
    for _, row in non_empty_df.iterrows():
        cells = [format_cell_preview(row.get(col)).strip().lower() for col in columns]
        row_hashes.append("\x1f".join(cells))

    rows_canonical = "\x1e".join(row_hashes)
    rows_only_hash = hashlib.sha256(rows_canonical.encode("utf-8")).hexdigest()
    headers_hash = hashlib.sha256(
        "\x1f".join(headers_normalized).encode("utf-8")
    ).hexdigest()
    content_hash = hashlib.sha256(
        f"{headers_hash}:{rows_only_hash}".encode("utf-8")
    ).hexdigest()

    clean_name = Path(getattr(uploaded_file, "name", "archivo.xlsx")).name
    return {
        "filename": clean_name,
        "filename_normalized": clean_name.strip().lower(),
        "size_bytes": getattr(uploaded_file, "size", 0) or 0,
        "total_columns": len(columns),
        "total_rows": int(len(dataframe)),
        "non_empty_rows": non_empty_rows_count,
        "headers": columns,
        "headers_normalized": headers_normalized,
        "headers_hash": headers_hash,
        "content_hash": content_hash,
        "rows_only_hash": rows_only_hash,
    }


def evaluate_duplicate_upload(fingerprint, user=None, exclude_batch_id=None):
    from core.models import LoteCarga, RegistroAuditoria

    batches_qs = (
        LoteCarga.objects.select_related("cargador").all().order_by("-fecha_inicio")
    )
    if exclude_batch_id:
        batches_qs = batches_qs.exclude(id=exclude_batch_id)

    batches = list(batches_qs[:200])
    batch_ids = [str(b.id) for b in batches]

    fp_by_lote = {}
    if batch_ids:
        audit_events = RegistroAuditoria.objects.filter(
            modulo__in=["INGESTA", "CARGA_VIAJES"],
            accion="PROCESAR_CARGA_VIAJES",
        ).order_by("-creado_en")[:300]
        for ev in audit_events:
            meta = ev.metadata if isinstance(ev.metadata, dict) else {}
            lid = str(meta.get("lote_id") or "")
            if lid and lid not in fp_by_lote:
                fp = meta.get("file_fingerprint") or (
                    meta.get("pipeline_trace", {}).get("file_fingerprint")
                    if isinstance(meta.get("pipeline_trace"), dict)
                    else None
                )
                if isinstance(fp, dict):
                    fp_by_lote[lid] = fp

    best_match = None
    best_rank = 0

    curr_name_norm = fingerprint["filename_normalized"]
    curr_cols = fingerprint["total_columns"]
    curr_rows = fingerprint["non_empty_rows"]
    curr_headers_norm = fingerprint["headers_normalized"]
    curr_content_hash = fingerprint["content_hash"]
    curr_rows_hash = fingerprint["rows_only_hash"]

    for batch in batches:
        prev_fp = fp_by_lote.get(str(batch.id))
        prev_name = Path(batch.nombre_archivo_origen or "").name
        prev_name_norm = prev_name.strip().lower()
        same_filename = bool(prev_name_norm and prev_name_norm == curr_name_norm)

        if isinstance(prev_fp, dict):
            prev_cols = prev_fp.get("total_columns")
            prev_rows = prev_fp.get("non_empty_rows", batch.total_filas)
            prev_headers = prev_fp.get("headers", [])
            prev_headers_norm = prev_fp.get(
                "headers_normalized", [str(h).strip().lower() for h in prev_headers]
            )
            prev_content_hash = prev_fp.get("content_hash", "")
            prev_rows_hash = prev_fp.get("rows_only_hash", "")

            same_cols = prev_cols == curr_cols
            same_rows = prev_rows == curr_rows
            same_headers = prev_headers_norm == curr_headers_norm
            same_content = bool(
                (prev_content_hash and prev_content_hash == curr_content_hash)
                or (
                    prev_rows_hash
                    and prev_rows_hash == curr_rows_hash
                    and same_cols
                    and same_rows
                )
            )
        else:
            prev_cols = None
            prev_rows = batch.total_filas
            prev_headers = []
            prev_content_hash = ""
            same_cols = False
            same_rows = batch.total_filas in (curr_rows, fingerprint["total_rows"])
            same_headers = False
            same_content = False

        rank = 0
        match_type = "NONE"
        if same_content and same_filename:
            rank = 4
            match_type = "EXACT_DUPLICATE"
        elif same_content and not same_filename:
            rank = 3
            match_type = "CONTENT_DUPLICATE_RENAMED"
        elif same_filename and same_cols and same_rows and same_headers:
            rank = 2
            match_type = "SAME_NAME_AND_STRUCTURE_MODIFIED"
        elif same_filename:
            rank = 1
            match_type = "SAME_FILENAME_ONLY"

        if rank > best_rank:
            best_rank = rank
            best_match = {
                "batch": batch,
                "match_type": match_type,
                "same_filename": same_filename,
                "same_cols": same_cols,
                "same_rows": same_rows,
                "same_headers": same_headers,
                "same_content": same_content,
                "prev_cols": prev_cols,
                "prev_rows": prev_rows,
                "prev_headers": prev_headers,
                "prev_content_hash": prev_content_hash,
            }
            if rank == 4:
                break

    current_summary = {
        "filename": fingerprint["filename"],
        "total_columns": curr_cols,
        "non_empty_rows": curr_rows,
        "total_rows": fingerprint["total_rows"],
        "headers": fingerprint["headers"],
        "content_hash": curr_content_hash,
        "content_hash_short": f"{curr_content_hash[:16]}...",
    }

    if not best_match:
        empty_checks = {
            "mismo_nombre_archivo": False,
            "misma_cantidad_columnas": False,
            "misma_cantidad_filas_utiles": False,
            "mismos_encabezados": False,
            "mismo_contenido_sha256": False,
        }
        return {
            "detected": False,
            "match_type": "NONE",
            "severity": "none",
            "title": "Archivo nuevo verificado",
            "message": (
                "No se registran cargas previas con el mismo nombre o contenido."
            ),
            "checks": empty_checks,
            "criteria": empty_checks,
            "current_file": current_summary,
            "previous_upload": None,
            "previous_batch": None,
        }

    matched_batch = best_match["batch"]
    mtype = best_match["match_type"]
    prev_name = matched_batch.nombre_archivo_origen

    if mtype == "EXACT_DUPLICATE":
        title = "Archivo Duplicado Exacto Detectado"
        message = (
            f"La planilla '{fingerprint['filename']}' ya fue procesada previamente "
            f"(Lote #{str(matched_batch.id)[:8].upper()}) con el mismo nombre, "
            f"{curr_cols} columnas, {curr_rows} filas con contenido, los mismos "
            f"encabezados y contenido 100% idéntico."
        )
        severity = "high"
    elif mtype == "CONTENT_DUPLICATE_RENAMED":
        title = "Mismo Contenido Detectado con Distinto Nombre de Archivo"
        message = (
            f"El archivo '{fingerprint['filename']}' tiene un nombre distinto al "
            f"original ('{prev_name}', Lote #{str(matched_batch.id)[:8].upper()}), "
            f"pero posee exactamente las mismas {curr_cols} columnas, {curr_rows} "
            f"filas con contenido y el mismo contenido celda por celda (SHA-256)."
        )
        severity = "high"
    elif mtype == "SAME_NAME_AND_STRUCTURE_MODIFIED":
        title = "Re-subida de Archivo con Mismo Nombre y Estructura (Datos Editados)"
        message = (
            f"El archivo '{fingerprint['filename']}' coincide en nombre, cantidad "
            f"de columnas ({curr_cols}), filas útiles ({curr_rows}) y encabezados "
            f"con el Lote #{str(matched_batch.id)[:8].upper()}, pero presenta "
            f"modificaciones en los valores de sus celdas."
        )
        severity = "medium"
    else:
        title = "Nombre de Archivo Registrado Previamente"
        message = (
            f"Ya existe una carga previa con el nombre '{prev_name}' "
            f"(Lote #{str(matched_batch.id)[:8].upper()}), aunque con diferente "
            f"estructura de filas o columnas."
        )
        severity = "medium"

    prev_hash = best_match["prev_content_hash"]
    checks_dict = {
        "mismo_nombre_archivo": best_match["same_filename"],
        "misma_cantidad_columnas": best_match["same_cols"],
        "misma_cantidad_filas_utiles": best_match["same_rows"],
        "mismos_encabezados": best_match["same_headers"],
        "mismo_contenido_sha256": best_match["same_content"],
    }
    prev_batch_dict = {
        "lote_id": str(matched_batch.id),
        "lote_id_short": str(matched_batch.id)[:8].upper(),
        "filename": prev_name,
        "nombre_archivo": prev_name,
        "cargador_rut": (matched_batch.cargador.rut if matched_batch.cargador else "—"),
        "cargador_email": (
            matched_batch.cargador.email_corporativo if matched_batch.cargador else "—"
        ),
        "mismo_cargador": bool(user and matched_batch.cargador_id == user.id),
        "fecha_carga": matched_batch.fecha_inicio.strftime("%Y-%m-%d %H:%M:%S"),
        "estado": matched_batch.estado,
        "total_filas": matched_batch.total_filas,
        "filas_procesadas": matched_batch.filas_procesadas,
        "filas_rechazadas": matched_batch.filas_rechazadas,
        "total_columns": best_match["prev_cols"],
        "non_empty_rows": best_match["prev_rows"],
        "headers": best_match["prev_headers"],
        "content_hash_short": (
            f"{prev_hash[:16]}..." if prev_hash else "No registrado"
        ),
    }
    return {
        "detected": True,
        "match_type": mtype,
        "severity": severity,
        "title": title,
        "message": message,
        "checks": checks_dict,
        "criteria": checks_dict,
        "current_file": current_summary,
        "previous_upload": prev_batch_dict,
        "previous_batch": prev_batch_dict,
    }


def inspect_excel(uploaded_file, user=None):
    _validate_file(uploaded_file, {".xlsx"})
    try:
        uploaded_file.seek(0)
        dataframe = pd.read_excel(uploaded_file, engine="openpyxl", dtype=object)
    except (BadZipFile, OSError, ValueError, TypeError) as exc:
        raise FileProcessingError("El archivo Excel no se puede leer.") from exc

    columns = [str(column).strip() for column in dataframe.columns]
    if not columns or any(not column for column in columns):
        raise FileProcessingError("El archivo no contiene encabezados válidos.")
    if len(columns) != len(set(columns)):
        raise FileProcessingError("El archivo contiene encabezados duplicados.")

    column_samples = {}
    for col in columns:
        samples = []
        series = dataframe[col].dropna()
        for val in series:
            val_str = format_cell_preview(val)
            if val_str and val_str not in samples:
                samples.append(val_str)
            if len(samples) >= 3:
                break
        column_samples[col] = samples

    preview_rows = []
    all_rows = []
    max_editable_rows = 1000
    for idx, (_, row) in enumerate(dataframe.iterrows()):
        if idx >= max_editable_rows and len(preview_rows) >= 15:
            break
        row_dict = {}
        for col in columns:
            val = row.get(col)
            row_dict[col] = format_cell_preview(val)
        row_entry = {"fila": idx + 2, "data": row_dict}
        if idx < 15:
            preview_rows.append(row_entry)
        if idx < max_editable_rows:
            all_rows.append(row_entry)

    fingerprint = compute_excel_fingerprint(uploaded_file, dataframe=dataframe)
    duplicate_warning = evaluate_duplicate_upload(fingerprint, user=user)

    return {
        "filename": uploaded_file.name,
        "size_bytes": uploaded_file.size,
        "headers": columns,
        "file_summary": {
            "total_rows": len(dataframe),
            "non_empty_rows": fingerprint["non_empty_rows"],
            "total_columns": len(columns),
            "content_hash_short": f"{fingerprint['content_hash'][:16]}...",
            "all_rows_included": len(dataframe) <= max_editable_rows,
        },
        "file_fingerprint": fingerprint,
        "duplicate_warning": duplicate_warning,
        "column_samples": column_samples,
        "preview_rows": preview_rows,
        "all_rows": all_rows,
    }


def read_rows(uploaded_file):
    extension = _validate_file(uploaded_file, {".csv", ".xlsx"})
    try:
        uploaded_file.seek(0)
        return (
            pd.read_csv(uploaded_file, dtype=object)
            if extension == ".csv"
            else pd.read_excel(uploaded_file, engine="openpyxl", dtype=object)
        )
    except (BadZipFile, OSError, ValueError, TypeError, UnicodeDecodeError) as exc:
        raise FileProcessingError("El archivo no se puede leer.") from exc
