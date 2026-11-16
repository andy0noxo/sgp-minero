import os
from unittest.mock import patch

from django.conf import settings
from django.core.management import CommandError, call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from .models import (
    LoteCarga,
    Maestro_Personas,
    RegistroAuditoria,
    RegistroViaje,
    Rol,
    Usuario,
)


class AuthenticationApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.role = Rol.objects.create(
            nombre_rol="Cargador",
            descripcion="Operador de carga de nóminas",
        )
        self.user = Usuario.objects.create_user(
            rut="12345678-5",
            email_corporativo="cargador@minera.cl",
            password="correct-password",
            rol=self.role,
        )

    def test_login_accepts_rut_and_sets_refresh_cookie(self):
        response = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "12345678-5", "password": "correct-password"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("access", response.data["data"])
        self.assertEqual(response.data["data"]["user"]["role"], "Cargador")
        self.assertIn("sgp_refresh_token", response.cookies)

    def test_login_normalizes_rut_with_dots_and_without_separator(self):
        for identifier in ("12.345.678-5", "123456785"):
            response = self.client.post(
                "/api/v1/auth/login/",
                {"identifier": identifier, "password": "correct-password"},
                format="json",
            )
            self.assertEqual(response.status_code, 200)

    def test_login_accepts_corporate_email(self):
        response = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "CARGADOR@MINERA.CL", "password": "correct-password"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)

    @override_settings(MAX_FAILED_LOGIN_ATTEMPTS=3, LOGIN_LOCKOUT_MINUTES=5)
    def test_three_invalid_passwords_lock_account(self):
        payload = {"identifier": "12345678-5", "password": "wrong-password"}
        for _ in range(3):
            response = self.client.post("/api/v1/auth/login/", payload, format="json")
            self.assertEqual(response.status_code, 401)
        self.user.refresh_from_db()
        self.assertEqual(self.user.failed_login_attempts, 3)
        self.assertGreater(self.user.locked_until, timezone.now())
        audit_actions = list(
            RegistroAuditoria.objects.filter(usuario=self.user, modulo="AUTENTICACION")
            .order_by("creado_en")
            .values_list("accion", flat=True)
        )
        self.assertEqual(
            audit_actions,
            ["LOGIN_FALLIDO", "LOGIN_FALLIDO", "CUENTA_BLOQUEADA"],
        )

    @override_settings(MAX_FAILED_LOGIN_ATTEMPTS=3, LOGIN_LOCKOUT_MINUTES=5)
    def test_login_records_audit_events_for_success_unknown_and_locked_user(self):
        unknown_res = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "noexiste@minera.cl", "password": "wrong"},
            format="json",
        )
        self.assertEqual(unknown_res.status_code, 401)
        unknown_log = RegistroAuditoria.objects.filter(
            usuario__isnull=True, modulo="AUTENTICACION"
        ).first()
        self.assertIsNotNone(unknown_log)
        self.assertEqual(unknown_log.accion, "LOGIN_FALLIDO")
        self.assertEqual(unknown_log.metadata.get("motivo"), "USUARIO_NO_ENCONTRADO")

        ok_res = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "12345678-5", "password": "correct-password"},
            format="json",
        )
        self.assertEqual(ok_res.status_code, 200)
        self.assertTrue(
            RegistroAuditoria.objects.filter(
                usuario=self.user,
                modulo="AUTENTICACION",
                accion="LOGIN_EXITOSO",
                resultado=RegistroAuditoria.Resultado.EXITOSO,
            ).exists()
        )

        self.user.failed_login_attempts = 3
        self.user.locked_until = timezone.now() + timezone.timedelta(minutes=5)
        self.user.save(update_fields=("failed_login_attempts", "locked_until"))
        locked_res = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "12345678-5", "password": "correct-password"},
            format="json",
        )
        self.assertEqual(locked_res.status_code, 401)
        self.assertTrue(
            RegistroAuditoria.objects.filter(
                usuario=self.user,
                modulo="AUTENTICACION",
                accion="LOGIN_BLOQUEADO",
                resultado=RegistroAuditoria.Resultado.FALLIDO,
            ).exists()
        )

    def test_current_user_requires_authentication(self):
        self.assertEqual(self.client.get("/api/v1/auth/me/").status_code, 401)

    def test_logout_clears_refresh_cookie(self):
        login_response = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "12345678-5", "password": "correct-password"},
            format="json",
        )
        self.client.cookies = login_response.cookies
        response = self.client.post("/api/v1/auth/logout/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.cookies["sgp_refresh_token"]["max-age"], 0)

    def test_refresh_token_cookie_issues_new_access_token_and_rejects_missing_cookie(
        self,
    ):
        no_cookie_res = self.client.post("/api/v1/auth/refresh/")
        self.assertEqual(no_cookie_res.status_code, 401)

        login_response = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "12345678-5", "password": "correct-password"},
            format="json",
        )
        self.client.cookies = login_response.cookies
        refresh_res = self.client.post("/api/v1/auth/refresh/")
        self.assertEqual(refresh_res.status_code, 200)
        self.assertIn("access", refresh_res.data["data"])

    def test_health_endpoint_reports_database_status(self):
        response = self.client.get("/api/v1/health/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"status": "ok", "database": "ok"})

    def test_current_user_returns_role(self):
        login_response = self.client.post(
            "/api/v1/auth/login/",
            {"identifier": "12345678-5", "password": "correct-password"},
            format="json",
        )
        token = login_response.data.get("data", {}).get("access")
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        response = self.client.get("/api/v1/auth/me/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["data"]["rut"], "12345678-5")
        self.assertEqual(response.data["data"]["role"], "Cargador")


class DemoDataCommandTests(TestCase):
    @override_settings(DEBUG=True)
    @patch.dict(
        os.environ,
        {
            "SEED_DEMO_DATA": "True",
            "SEED_DEMO_MASTER_DATA": "True",
            "DJANGO_SUPERUSER_RUT": "11111111-1",
            "DJANGO_SUPERUSER_EMAIL": "admin@minera.local",
            "DJANGO_SUPERUSER_PASSWORD": "admin-password",
            "DEMO_CARGADOR_RUT": "22222222-2",
            "DEMO_CARGADOR_EMAIL": "cargador@minera.local",
            "DEMO_CARGADOR_PASSWORD": "cargador-password",
            "DEMO_CONSULTOR_RUT": "33333333-3",
            "DEMO_CONSULTOR_EMAIL": "consultor@minera.local",
            "DEMO_CONSULTOR_PASSWORD": "consultor-password",
        },
        clear=False,
    )
    def test_seed_creates_roles_and_demo_users_idempotently(self):
        call_command("seed_demo_data")
        os.environ["DJANGO_SUPERUSER_PASSWORD"] = "changed-password"
        call_command("seed_demo_data")

        self.assertEqual(Rol.objects.count(), 3)
        self.assertEqual(Usuario.objects.count(), 3)
        admin = Usuario.objects.get(rut="11111111-1")
        self.assertTrue(admin.is_superuser)
        self.assertTrue(admin.check_password("admin-password"))
        self.assertEqual(admin.rol.nombre_rol, "Administrador")
        self.assertEqual(Maestro_Personas.objects.count(), 600)
        self.assertEqual(
            Maestro_Personas.objects.filter(centro_costo="MINA-01").count(),
            120,
        )
        self.assertEqual(
            Maestro_Personas.objects.filter(faena="Faena Cordillera").count(),
            200,
        )
        self.assertEqual(
            Maestro_Personas.objects.filter(estado_habilitacion=False).count(),
            150,
        )

    @override_settings(DEBUG=True)
    @patch.dict(
        os.environ,
        {
            "SEED_DEMO_DATA": "True",
            "SEED_DEMO_MASTER_DATA": "True",
            "DJANGO_SUPERUSER_RUT": "11111111-1",
            "DJANGO_SUPERUSER_EMAIL": "admin@minera.local",
            "DJANGO_SUPERUSER_PASSWORD": "admin-password",
            "DEMO_CARGADOR_RUT": "22222222-2",
            "DEMO_CARGADOR_EMAIL": "cargador@minera.local",
            "DEMO_CARGADOR_PASSWORD": "cargador-password",
            "DEMO_CONSULTOR_RUT": "33333333-3",
            "DEMO_CONSULTOR_EMAIL": "consultor@minera.local",
            "DEMO_CONSULTOR_PASSWORD": "consultor-password",
        },
        clear=False,
    )
    def test_seed_with_reset_cleans_previous_uploads_audit_and_extra_users(self):
        call_command("seed_demo_data")
        cargador = Usuario.objects.get(rut="22222222-2")
        extra_user = Usuario.objects.create_user(
            rut="99999999-9",
            email_corporativo="extra@minera.local",
            password="extra-password",
            rol=cargador.rol,
        )
        batch = LoteCarga.objects.create(
            cargador=extra_user,
            nombre_archivo_origen="residual.xlsx",
            total_filas=1,
            filas_procesadas=1,
        )
        RegistroViaje.objects.create(
            lote=batch,
            cargador=extra_user,
            nombre_archivo_origen="residual.xlsx",
            fila_origen=2,
            estado_validacion=RegistroViaje.EstadoValidacion.APROBADO,
            payload_datos={"faena": "Faena Norte"},
        )
        Maestro_Personas.objects.create(
            rut="88888888-8",
            nombre_completo="Extra Persona",
            faena="Faena Norte",
            centro_costo="MINA-99",
        )
        RegistroAuditoria.objects.create(
            usuario=extra_user,
            accion="PROCESAR_CARGA_VIAJES",
            modulo="INGESTA",
            resultado=RegistroAuditoria.Resultado.EXITOSO,
        )

        os.environ["DJANGO_SUPERUSER_PASSWORD"] = "reset-admin-password"
        call_command("seed_demo_data", reset=True)

        self.assertEqual(RegistroViaje.objects.count(), 0)
        self.assertEqual(LoteCarga.objects.count(), 0)
        self.assertEqual(RegistroAuditoria.objects.count(), 0)
        self.assertEqual(Usuario.objects.count(), 3)
        self.assertFalse(Usuario.objects.filter(rut="99999999-9").exists())
        self.assertEqual(Maestro_Personas.objects.count(), 600)
        self.assertFalse(Maestro_Personas.objects.filter(rut="88888888-8").exists())
        admin = Usuario.objects.get(rut="11111111-1")
        self.assertTrue(admin.check_password("reset-admin-password"))

    @override_settings(DEBUG=False)
    @patch.dict(os.environ, {"SEED_DEMO_DATA": "True"}, clear=False)
    def test_seed_is_rejected_outside_development(self):
        with self.assertRaises(CommandError):
            call_command("seed_demo_data")


class HealthCheckAndDeploymentTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_health_check_endpoint_returns_200_and_healthy(self):
        response = self.client.get("/api/v1/health/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["status"], "ok")
        self.assertEqual(response.data["database"], "ok")

    def test_whitenoise_middleware_is_installed(self):
        self.assertIn(
            "whitenoise.middleware.WhiteNoiseMiddleware",
            settings.MIDDLEWARE,
        )
        sec_idx = settings.MIDDLEWARE.index(
            "django.middleware.security.SecurityMiddleware"
        )
        wn_idx = settings.MIDDLEWARE.index("whitenoise.middleware.WhiteNoiseMiddleware")
        self.assertEqual(wn_idx, sec_idx + 1)

    def test_staticfiles_and_storage_configured(self):
        self.assertTrue(bool(settings.STATIC_ROOT))
        self.assertTrue(hasattr(settings, "STORAGES"))
        self.assertIn("staticfiles", settings.STORAGES)

    @override_settings(DEBUG=False)
    def test_ensure_roles_runs_idempotently_in_production(self):
        call_command("ensure_roles")
        call_command("ensure_roles")
        self.assertEqual(
            set(Rol.objects.values_list("nombre_rol", flat=True)),
            {"Administrador", "Cargador", "Consultor"},
        )

    def test_create_superuser_assigns_administrador_role_by_default(self):
        superuser = Usuario.objects.create_superuser(
            rut="19000000-6",
            email_corporativo="root@minera.cl",
            password="super-secret-password",
        )
        self.assertIsNotNone(superuser.rol)
        self.assertEqual(superuser.rol.nombre_rol, "Administrador")

    @override_settings(REFRESH_TOKEN_COOKIE_SAMESITE="None")
    def test_logout_deletes_refresh_cookie_preserving_samesite(self):
        response = self.client.post("/api/v1/auth/logout/")
        self.assertEqual(response.status_code, 200)
        cookie = response.cookies.get(settings.REFRESH_TOKEN_COOKIE_NAME)
        self.assertIsNotNone(cookie)
        self.assertEqual(cookie["samesite"], "None")
