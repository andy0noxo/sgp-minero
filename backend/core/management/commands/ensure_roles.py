from django.core.management.base import BaseCommand

from core.models import Rol

ROLE_DEFINITIONS = {
    "Administrador": "Administración y mantenimiento del maestro de personas",
    "Cargador": "Carga y procesamiento de archivos de viajes",
    "Consultor": "Consulta del dashboard y auditoría",
}


class Command(BaseCommand):
    help = "Asegura la existencia idempotente de los roles base en producción."

    def handle(self, *args, **options):
        created_count = 0
        for nombre_rol, descripcion in ROLE_DEFINITIONS.items():
            _, created = Rol.objects.get_or_create(
                nombre_rol=nombre_rol,
                defaults={"descripcion": descripcion},
            )
            if created:
                created_count += 1
        self.stdout.write(
            self.style.SUCCESS(
                f"Roles base verificados ({len(ROLE_DEFINITIONS)} totales, "
                f"{created_count} creados)."
            )
        )

