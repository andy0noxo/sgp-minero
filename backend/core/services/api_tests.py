from io import BytesIO

import pandas as pd
from cryptography.fernet import Fernet
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from core.models import (
    LoteCarga,
    Maestro_Personas,
    RegistroAuditoria,
    RegistroViaje,
    Rol,
    Usuario,
)


def excel_upload(rows, filename="viajes.xlsx"):
    output = BytesIO()
    with pd.ExcelWriter(output, engine="openpyxl") as writer:
        pd.DataFrame(rows).to_excel(writer, index=False)
    return SimpleUploadedFile(filename, output.getvalue())


class UploadApiTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.role = Rol.objects.create(nombre_rol="Cargador", descripcion="Carga")
        cls.user = Usuario.objects.create_user(
            rut="12345678-5",
            email_corporativo="cargador@minera.cl",
            password="correct-password",
            rol=cls.role,
        )
        Maestro_Personas.objects.create(
            rut="12345678-5",
            nombre_completo="María Pérez",
            faena="Faena Cordillera",
            centro_costo="MINA-01",
        )

    def setUp(self):
        self.client = APIClient()
        response = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": self.user.rut, "password": "correct-password"},
            format="json",
        )
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {response.data['data']['access']}"
        )

    def test_headers_endpoint_returns_first_row_columns(self):
        response = self.client.post(
            "/api/v1/uploads/headers/",
            {"file": excel_upload([{"Rut": "12345678-5", "Nombre": "María Pérez"}])},
            format="multipart",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["data"]["headers"], ["Rut", "Nombre"])
        self.assertEqual(response.data["data"]["file_summary"]["total_rows"], 1)
        self.assertEqual(response.data["data"]["file_summary"]["total_columns"], 2)
        self.assertIn("Rut", response.data["data"]["column_samples"])
        self.assertEqual(len(response.data["data"]["preview_rows"]), 1)

    @override_settings(AES_SECRET_KEY=Fernet.generate_key().decode())
    def test_process_returns_partial_feedback_and_persists_valid_rows(self):
        response = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(
                    [
                        {
                            "Rut": "12345678-5",
                            "Nombre": "Maria Perez",
                            "Fecha": "2026-01-01",
                        },
                        {
                            "Rut": "12345678-6",
                            "Nombre": "Persona inválida",
                            "Fecha": "2026-01-02",
                        },
                    ]
                ),
                "mapping": '{"map_rut": "Rut", "map_nombre": "Nombre"}',
            },
            format="multipart",
        )
        self.assertEqual(response.status_code, 207)
        self.assertEqual(response.data["data"]["total_procesados"], 1)
        self.assertEqual(response.data["data"]["total_errores"], 1)
        self.assertEqual(
            response.data["data"]["detalle_errores"][0]["code"], "INVALID_RUT"
        )
        self.assertEqual(
            RegistroViaje.objects.get().payload_datos["faena"],
            "Faena Cordillera",
        )
        trace = response.data["data"]["pipeline_trace"]
        self.assertEqual(trace["filas_leidas_excel"], 2)
        self.assertEqual(trace["aprobadas_modulo11"], 1)
        self.assertEqual(trace["rechazadas_modulo11"], 1)
        self.assertEqual(trace["aprobadas_maestro_y_faena"], 1)
        self.assertEqual(trace["campos_pii_cifrados_fernet"], 2)
        self.assertEqual(trace["columnas_dinamicas_jsonb"], ["Fecha"])
        self.assertTrue(trace["ejemplo_token_cifrado"].startswith("gAAAAAB"))

    def test_upload_requires_file(self):
        response = self.client.post("/api/v1/uploads/headers/", {}, format="multipart")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["error"]["code"], "INVALID_FILE")

    @override_settings(AES_SECRET_KEY=Fernet.generate_key().decode())
    def test_upload_history_returns_batch_and_persists_rejection_details(self):
        response = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(
                    [
                        {
                            "Rut": "12345678-5",
                            "Nombre": "Maria Perez",
                            "Aerolinea": "LATAM",
                        },
                        {
                            "Rut": "12345678-6",
                            "Nombre": "Persona inválida",
                            "Aerolinea": "SKY",
                        },
                    ]
                ),
                "mapping": '{"map_rut": "Rut", "map_nombre": "Nombre"}',
            },
            format="multipart",
        )
        batch_id = response.data["data"]["lote_id"]

        history = self.client.get("/api/v1/uploads/history/")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.data["data"]["pagination"]["total"], 1)
        self.assertEqual(history.data["data"]["results"][0]["id"], batch_id)
        self.assertEqual(
            history.data["data"]["results"][0]["fecha_termino"] is not None, True
        )
        self.assertEqual(history.data["data"]["summary_kpis"]["total_lotes"], 1)
        self.assertEqual(
            history.data["data"]["summary_kpis"]["total_aprobadas_historico"], 1
        )
        self.assertEqual(
            history.data["data"]["summary_kpis"]["total_rechazadas_historico"], 1
        )

        detail = self.client.get(f"/api/v1/uploads/history/{batch_id}/")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(len(detail.data["data"]["detalle_errores"]), 1)
        self.assertEqual(
            detail.data["data"]["detalle_errores"][0]["code"], "INVALID_RUT"
        )
        self.assertEqual(len(detail.data["data"]["registros_aprobados"]), 1)
        self.assertEqual(
            detail.data["data"]["registros_aprobados"][0]["faena"],
            "Faena Cordillera",
        )
        self.assertEqual(
            detail.data["data"]["registros_aprobados"][0]["datos_dinamicos"],
            {"Aerolinea": "LATAM"},
        )
        self.assertEqual(detail.data["data"]["columnas_dinamicas"], ["Aerolinea"])
        self.assertIn("pipeline_trace", detail.data["data"])
        self.assertEqual(len(detail.data["data"]["filas_tabla"]), 2)

    def test_upload_history_does_not_expose_another_loaders_batch(self):
        other_role = Rol.objects.get(nombre_rol="Cargador")
        other_user = Usuario.objects.create_user(
            rut="11111111-1",
            email_corporativo="otro@minera.cl",
            password="correct-password",
            rol=other_role,
        )
        LoteCarga.objects.create(
            cargador=other_user,
            nombre_archivo_origen="privado.xlsx",
        )
        response = self.client.get("/api/v1/uploads/history/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["data"]["pagination"]["total"], 0)

    @override_settings(AES_SECRET_KEY=Fernet.generate_key().decode())
    def test_process_maps_fecha_vuelo_and_strips_midnight_time_and_float_decimals(self):
        from datetime import datetime

        excel_file = excel_upload(
            [
                {
                    "Doc_Identidad": "12345678-5",
                    "Nombres_Pasajero": "María Pérez",
                    "Fecha_Vuelo_Contratista": datetime(2026, 10, 25, 0, 0),
                    "Telefono_Extra": 987654321.0,
                }
            ]
        )
        headers_resp = self.client.post(
            "/api/v1/uploads/headers/",
            {"file": excel_file},
            format="multipart",
        )
        self.assertEqual(headers_resp.status_code, 200)
        self.assertEqual(
            headers_resp.data["data"]["column_samples"]["Fecha_Vuelo_Contratista"],
            ["2026-10-25"],
        )
        self.assertEqual(
            headers_resp.data["data"]["preview_rows"][0]["data"]["Telefono_Extra"],
            "987654321",
        )

        excel_file.seek(0)
        process_resp = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_file,
                "mapping": (
                    '{"map_rut": "Doc_Identidad", '
                    '"map_nombre": "Nombres_Pasajero", '
                    '"map_fecha_vuelo": "Fecha_Vuelo_Contratista"}'
                ),
            },
            format="multipart",
        )
        self.assertEqual(process_resp.status_code, 200)
        rec = RegistroViaje.objects.get()
        self.assertEqual(rec.payload_datos["fecha_vuelo"], "2026-10-25")
        self.assertNotIn("Fecha_Vuelo_Contratista", rec.payload_datos)
        self.assertEqual(rec.payload_datos["Telefono_Extra"], 987654321)
        self.assertEqual(
            process_resp.data["data"]["pipeline_trace"]["columnas_dinamicas_jsonb"],
            ["Telefono_Extra"],
        )

    @override_settings(AES_SECRET_KEY=Fernet.generate_key().decode())
    def test_process_maps_optional_mining_columns_master_fields_and_extra_jsonb(self):
        excel_file = excel_upload(
            [
                {
                    "RUN_Operario": "12345678-5",
                    "Pasajero": "María Pérez",
                    "Tramo_Fecha": "2026-11-20 Charter LA-901 07:15",
                    "Ciudad_Salida": "SCL",
                    "Aerodromo_Destino": "CJC",
                    "Turno_Rotativo": "7x7",
                    "Codigo_PNR_Extra": "PNR-9988",
                }
            ]
        )
        process_resp = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_file,
                "mapping": (
                    '{"map_rut": "RUN_Operario", '
                    '"map_nombre": "Pasajero", '
                    '"map_fecha_vuelo": "Tramo_Fecha", '
                    '"map_origen": "Ciudad_Salida", '
                    '"map_destino": "Aerodromo_Destino", '
                    '"map_turno": "Turno_Rotativo"}'
                ),
            },
            format="multipart",
        )
        self.assertEqual(process_resp.status_code, 200)
        rec = RegistroViaje.objects.get()
        self.assertEqual(rec.payload_datos["faena"], "Faena Cordillera")
        self.assertEqual(rec.payload_datos["centro_costo"], "MINA-01")
        self.assertEqual(rec.payload_datos["estado_habilitacion"], "Habilitado")
        self.assertEqual(
            rec.payload_datos["fecha_vuelo"], "2026-11-20 Charter LA-901 07:15"
        )
        self.assertEqual(
            rec.payload_datos["tipo_fecha_vuelo"],
            "Vuelo Chárter / Comercial asignado",
        )
        self.assertEqual(rec.payload_datos["origen"], "SCL")
        self.assertEqual(rec.payload_datos["destino"], "CJC")
        self.assertEqual(rec.payload_datos["turno"], "7x7")
        self.assertEqual(rec.payload_datos["Codigo_PNR_Extra"], "PNR-9988")
        self.assertEqual(
            process_resp.data["data"]["pipeline_trace"]["columnas_dinamicas_jsonb"],
            ["Codigo_PNR_Extra"],
        )

    @override_settings(AES_SECRET_KEY=Fernet.generate_key().decode())
    def test_process_identifies_all_four_rejection_codes_and_oversized_file(self):
        Maestro_Personas.objects.create(
            rut="11111111-1",
            nombre_completo="Trabajador Inactivo",
            faena="Faena Norte",
            centro_costo="MINA-02",
            estado_habilitacion=False,
        )
        excel_file = excel_upload(
            [
                {"RUT": "12345678-5", "Nombre": "María Pérez"},
                {"RUT": "12345678-6", "Nombre": "RUT Malo"},
                {"RUT": "11111111-1", "Nombre": "Trabajador Inactivo"},
                {"RUT": "12345678-5", "Nombre": "Nombre Incorrecto"},
                {"RUT": "10000013-K", "Nombre": "No Registrado"},
            ]
        )
        resp = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_file,
                "mapping": '{"map_rut": "RUT", "map_nombre": "Nombre"}',
            },
            format="multipart",
        )
        self.assertEqual(resp.status_code, 207)
        self.assertEqual(resp.data["data"]["total_procesados"], 1)
        self.assertEqual(resp.data["data"]["total_errores"], 4)
        codes = [err["code"] for err in resp.data["data"]["detalle_errores"]]
        self.assertEqual(
            codes,
            [
                "INVALID_RUT",
                "PERSON_INACTIVE",
                "IDENTITY_MISMATCH",
                "PERSON_NOT_FOUND",
            ],
        )

        oversized = SimpleUploadedFile("gigante.xlsx", b"x" * (10 * 1024 * 1024 + 1))
        over_resp = self.client.post(
            "/api/v1/uploads/headers/",
            {"file": oversized},
            format="multipart",
        )
        self.assertEqual(over_resp.status_code, 400)
        self.assertEqual(over_resp.data["error"]["code"], "INVALID_FILE")

    @override_settings(AES_SECRET_KEY=Fernet.generate_key().decode())
    def test_duplicate_excel_detection_exact_renamed_and_modified_with_audit(self):
        rows_v1 = [
            {
                "Rut": "12345678-5",
                "Nombre": "María Pérez",
                "Fecha_Vuelo": "2026-11-15",
                "Aerolinea": "LATAM",
            }
        ]
        # 1. Primera subida (archivo nuevo)
        first_proc = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(rows_v1, filename="nomina_turno_1.xlsx"),
                "mapping": '{"map_rut": "Rut", "map_nombre": "Nombre"}',
            },
            format="multipart",
        )
        self.assertEqual(first_proc.status_code, 200)
        self.assertFalse(first_proc.data["data"]["duplicate_warning"]["detected"])
        first_lote_id = first_proc.data["data"]["lote_id"]

        # 2. Subir exactamente el mismo archivo (mismo nombre y contenido)
        dup_headers = self.client.post(
            "/api/v1/uploads/headers/",
            {"file": excel_upload(rows_v1, filename="nomina_turno_1.xlsx")},
            format="multipart",
        )
        self.assertEqual(dup_headers.status_code, 200)
        dup_warn = dup_headers.data["data"]["duplicate_warning"]
        self.assertTrue(dup_warn["detected"])
        self.assertEqual(dup_warn["match_type"], "EXACT_DUPLICATE")
        self.assertTrue(dup_warn["checks"]["mismo_nombre_archivo"])
        self.assertTrue(dup_warn["checks"]["misma_cantidad_columnas"])
        self.assertTrue(dup_warn["checks"]["misma_cantidad_filas_utiles"])
        self.assertTrue(dup_warn["checks"]["mismos_encabezados"])
        self.assertTrue(dup_warn["checks"]["mismo_contenido_sha256"])
        self.assertEqual(dup_warn["previous_upload"]["lote_id"], first_lote_id)

        # Verificar que quedó registrado DETECCION_ARCHIVO_DUPLICADO en Auditoría
        self.assertTrue(
            RegistroAuditoria.objects.filter(
                accion="DETECCION_ARCHIVO_DUPLICADO",
                modulo="INGESTA",
                metadata__tipo_duplicidad="EXACT_DUPLICATE",
            ).exists()
        )

        # 3. Subir archivo con distinto nombre pero idéntico en contenido
        renamed_headers = self.client.post(
            "/api/v1/uploads/headers/",
            {"file": excel_upload(rows_v1, filename="copia_renombrada_v2.xlsx")},
            format="multipart",
        )
        self.assertEqual(renamed_headers.status_code, 200)
        ren_warn = renamed_headers.data["data"]["duplicate_warning"]
        self.assertTrue(ren_warn["detected"])
        self.assertEqual(ren_warn["match_type"], "CONTENT_DUPLICATE_RENAMED")
        self.assertFalse(ren_warn["checks"]["mismo_nombre_archivo"])
        self.assertTrue(ren_warn["checks"]["misma_cantidad_columnas"])
        self.assertTrue(ren_warn["checks"]["misma_cantidad_filas_utiles"])
        self.assertTrue(ren_warn["checks"]["mismos_encabezados"])
        self.assertTrue(ren_warn["checks"]["mismo_contenido_sha256"])

        # Procesar recarga del archivo renombrado y verificar auditoría
        renamed_proc = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(rows_v1, filename="copia_renombrada_v2.xlsx"),
                "mapping": '{"map_rut": "Rut", "map_nombre": "Nombre"}',
            },
            format="multipart",
        )
        self.assertEqual(renamed_proc.status_code, 200)
        self.assertTrue(renamed_proc.data["data"]["duplicate_warning"]["detected"])
        self.assertTrue(
            RegistroAuditoria.objects.filter(
                accion="RECARGA_ARCHIVO_DUPLICADO",
                modulo="INGESTA",
                metadata__tipo_duplicidad="CONTENT_DUPLICATE_RENAMED",
            ).exists()
        )

        # 4. Subir archivo con el mismo nombre y estructura pero contenido modificado
        rows_v2 = [
            {
                "Rut": "12345678-5",
                "Nombre": "María Pérez",
                "Fecha_Vuelo": "2026-11-22",
                "Aerolinea": "SKY",
            }
        ]
        mod_headers = self.client.post(
            "/api/v1/uploads/headers/",
            {"file": excel_upload(rows_v2, filename="nomina_turno_1.xlsx")},
            format="multipart",
        )
        self.assertEqual(mod_headers.status_code, 200)
        mod_warn = mod_headers.data["data"]["duplicate_warning"]
        self.assertTrue(mod_warn["detected"])
        self.assertEqual(mod_warn["match_type"], "SAME_NAME_AND_STRUCTURE_MODIFIED")
        self.assertTrue(mod_warn["checks"]["mismo_nombre_archivo"])
        self.assertTrue(mod_warn["checks"]["misma_cantidad_columnas"])
        self.assertTrue(mod_warn["checks"]["misma_cantidad_filas_utiles"])
        self.assertTrue(mod_warn["checks"]["mismos_encabezados"])
        self.assertFalse(mod_warn["checks"]["mismo_contenido_sha256"])

    @override_settings(PII_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
    def test_rejected_rows_store_encrypted_pii_and_return_full_details_to_owner(self):
        rows = [
            {
                "Rut": "12345678-9",  # DV inválido (esperado -5)
                "Nombre": "María Pérez",
                "Fecha_Vuelo": "2026-11-25",
                "Origen": "SCL",
                "Destino": "ANF",
                "Aerolinea": "LATAM",
                "Campamento": "San José",
            }
        ]
        response = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(rows, filename="rechazos_pii.xlsx"),
                "mapping": (
                    '{"map_rut": "Rut", "map_nombre": "Nombre", '
                    '"map_fecha_vuelo": "Fecha_Vuelo", "map_origen": "Origen", '
                    '"map_destino": "Destino", "map_aerolinea": "Aerolinea"}'
                ),
            },
            format="multipart",
        )
        self.assertEqual(response.status_code, 207)
        data = response.data["data"]
        self.assertEqual(data["total_errores"], 1)
        err = data["detalle_errores"][0]
        self.assertEqual(err["code"], "INVALID_RUT")
        self.assertEqual(err["campo_error"], "rut")
        self.assertEqual(err["rut_ingresado"], "12345678-9")
        self.assertEqual(err["sugerencia_rut"], "12345678-5")
        self.assertEqual(err["nombre_ingresado"], "María Pérez")
        self.assertEqual(err["fecha_vuelo"], "2026-11-25")
        self.assertEqual(err["origen"], "SCL")
        self.assertEqual(err["destino"], "ANF")
        self.assertEqual(err["aerolinea"], "LATAM")
        self.assertEqual(err["datos_dinamicos"], {"Campamento": "San José"})

        # Verificar que PostgreSQL NO guarda PII en texto plano dentro de LoteCarga
        lote = LoteCarga.objects.get(id=data["lote_id"])
        raw_db_err = lote.detalle_errores[0]
        self.assertNotIn("rut_ingresado", raw_db_err)
        self.assertNotIn("nombre_ingresado", raw_db_err)
        self.assertTrue(raw_db_err["rut_cifrado"].startswith("gAAAAAB"))
        self.assertTrue(raw_db_err["nombre_cifrado"].startswith("gAAAAAB"))

        # Verificar que Mis Cargas devuelve todos los campos + PII descifrada en RAM
        detail_resp = self.client.get(f"/api/v1/uploads/history/{data['lote_id']}/")
        self.assertEqual(detail_resp.status_code, 200)
        detail = detail_resp.data["data"]
        hist_row = detail["filas_tabla"][0]
        self.assertEqual(hist_row["estado_fila"], "RECHAZADO")
        self.assertEqual(hist_row["rut_ingresado"], "12345678-9")
        self.assertEqual(hist_row["sugerencia_rut"], "12345678-5")
        self.assertEqual(hist_row["nombre_ingresado"], "María Pérez")
        self.assertEqual(hist_row["fecha_vuelo"], "2026-11-25")
        self.assertEqual(hist_row["origen"], "SCL")
        self.assertEqual(hist_row["destino"], "ANF")
        self.assertEqual(hist_row["aerolinea"], "LATAM")
        self.assertEqual(hist_row["datos_dinamicos"], {"Campamento": "San José"})

    @override_settings(PII_ENCRYPTION_KEY=Fernet.generate_key().decode("ascii"))
    def test_pre_submit_row_edits_and_reprocess_corrections_flow(self):
        rows_bad = [
            {
                "Rut": "12345678-9",
                "Nombre": "María Pérez",
                "Fecha_Vuelo": "2026-12-01",
                "Origen": "SCL",
                "Destino": "CJC",
                "Aerolinea": "SKY",
            }
        ]
        # 1. Subida aplicando row_edits directamente antes de procesar
        edited_resp = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(rows_bad, filename="con_edicion_previa.xlsx"),
                "mapping": (
                    '{"map_rut": "Rut", "map_nombre": "Nombre", '
                    '"map_fecha_vuelo": "Fecha_Vuelo", "map_origen": "Origen", '
                    '"map_destino": "Destino", "map_aerolinea": "Aerolinea"}'
                ),
                "row_edits": '{"2": {"Rut": "12345678-5"}}',
            },
            format="multipart",
        )
        self.assertEqual(edited_resp.status_code, 200)
        self.assertEqual(edited_resp.data["data"]["total_procesados"], 1)
        self.assertEqual(edited_resp.data["data"]["total_errores"], 0)

        # 2. Subida con error real para luego subsanar vía /uploads/process-corrections/
        bad_resp = self.client.post(
            "/api/v1/uploads/process/",
            {
                "file": excel_upload(rows_bad, filename="para_subsanar.xlsx"),
                "mapping": (
                    '{"map_rut": "Rut", "map_nombre": "Nombre", '
                    '"map_fecha_vuelo": "Fecha_Vuelo", "map_origen": "Origen", '
                    '"map_destino": "Destino", "map_aerolinea": "Aerolinea"}'
                ),
            },
            format="multipart",
        )
        self.assertEqual(bad_resp.status_code, 207)
        source_lote_id = bad_resp.data["data"]["lote_id"]

        fix_resp = self.client.post(
            "/api/v1/uploads/process-corrections/",
            {
                "lote_origen_id": source_lote_id,
                "rows": [
                    {
                        "fila": 2,
                        "rut": "12345678-5",
                        "nombre": "María Pérez",
                        "fecha_vuelo": "2026-12-01",
                        "origen": "SCL",
                        "destino": "CJC",
                        "aerolinea": "SKY",
                        "datos_dinamicos": {"Campamento": "Bajada"},
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(fix_resp.status_code, 200)
        fix_data = fix_resp.data["data"]
        self.assertEqual(fix_data["total_procesados"], 1)
        self.assertEqual(fix_data["total_errores"], 0)
        self.assertEqual(fix_data["filas_corregidas"], [2])

        # Verificar que el lote original marcó la fila como subsanada y se auditó
        source_lote = LoteCarga.objects.get(id=source_lote_id)
        self.assertTrue(source_lote.detalle_errores[0]["corregido"])
        self.assertEqual(
            source_lote.detalle_errores[0]["lote_correccion_id"], fix_data["lote_id"]
        )
        self.assertTrue(
            RegistroAuditoria.objects.filter(
                accion="REPROCESAR_FILAS_CORREGIDAS",
                modulo="INGESTA",
                metadata__lote_id=str(fix_data["lote_id"]),
            ).exists()
        )
        self.assertEqual(
            RegistroViaje.objects.filter(lote_id=fix_data["lote_id"]).count(), 1
        )
