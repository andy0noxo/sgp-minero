# Backend API

El backend expone la API versionada bajo `/api/v1/`.

## Estado del backend

Este backend implementa el MVP definido en la documentación ágil de
SGP-Minero y está separado del frontend y de la infraestructura PostgreSQL.
La base de datos se administra mediante las migraciones de Django; no se
duplican definiciones de tablas en archivos SQL.

## Autenticación y autorización

`POST /api/v1/auth/login/` recibe `identifier` (RUT o correo corporativo) y
`password`. Valida la contraseña utilizando **`Argon2PasswordHasher`**
(`argon2-cffi`) como algoritmo primario, devuelve un `access` token en JSON
(para mantener exclusivamente en memoria RAM del cliente) y establece el
`refresh` token en la cookie `HttpOnly` `sgp_refresh_token` (`SameSite=Strict`
por defecto en entorno local y configurable mediante
`REFRESH_TOKEN_COOKIE_SAMESITE=None` + `DJANGO_COOKIE_SECURE=True` en entornos
Cloud cross-origin).

Las peticiones autenticadas utilizan:

```text
Authorization: Bearer <access-token>
```

`POST /api/v1/auth/refresh/` lee el refresh token desde la cookie y
`GET /api/v1/auth/me/` devuelve el usuario y su rol.

El login acepta el RUT con puntos, guion, sin separadores o con espacios
externos, por ejemplo `12.345.678-5`, `12345678-5` y `123456785`. El backend
normaliza el valor al formato canónico antes de consultar al usuario.

Los roles implementados son `Administrador`, `Cargador` y `Consultor`. La
autorización real se ejecuta en el backend mediante permisos DRF
(`IsAdministrador`, `IsCargador`, `IsConsultor`); las restricciones
visuales y rutas del frontend no sustituyen estos permisos. Después de tres
intentos inválidos consecutivos (`MAX_FAILED_LOGIN_ATTEMPTS=3`), la cuenta se
bloquea temporalmente durante cinco minutos (`LOGIN_LOCKOUT_MINUTES=5`) de forma
transaccional (`select_for_update()`), registrando en `RegistroAuditoria`
(`modulo="AUTENTICACION"`) cada evento (`LOGIN_EXITOSO`, `LOGIN_FALLIDO`,
`CUENTA_BLOQUEADA`, `LOGIN_BLOQUEADO`). Los errores de API mantienen la
estructura:

```json
{
  "error": {
    "code": "INVALID_FILTER",
    "message": "Descripción del error",
    "details": {}
  }
}
```

En desarrollo, el arranque ejecuta `seed_demo_data` cuando
`SEED_DEMO_DATA=True`. El comando es idempotente, crea los tres roles del MVP,
un superusuario con rol `Administrador`, un usuario `Cargador` y un usuario
`Consultor`. Las contraseñas se leen desde `.env` y no se cambian si los
usuarios ya existen.

El `.env.example` declara la estructura de variables de demostración locales con las contraseñas vacías para que cada desarrollador defina las suyas en `.env`:

```env
SEED_DEMO_DATA=True
SEED_DEMO_MASTER_DATA=True
DJANGO_SUPERUSER_RUT=11111111-1
DJANGO_SUPERUSER_EMAIL=admin@minera.local
DJANGO_SUPERUSER_PASSWORD=
DEMO_CARGADOR_RUT=22222222-2
DEMO_CARGADOR_EMAIL=cargador@minera.local
DEMO_CARGADOR_PASSWORD=
DEMO_CONSULTOR_RUT=33333333-3
DEMO_CONSULTOR_EMAIL=consultor@minera.local
DEMO_CONSULTOR_PASSWORD=
```

El seed solo puede ejecutarse con `DJANGO_DEBUG=True`. En producción se debe
usar `SEED_DEMO_DATA=False` y `SEED_DEMO_MASTER_DATA=False`. En ese entorno
el maestro se carga con un archivo real desde el endpoint del Administrador.
El primer usuario administrativo se crea de forma interactiva:

```powershell
docker compose exec backend python manage.py createsuperuser
```

El comando solicita el RUT, correo corporativo y contraseña. No se deben
llevar contraseñas demo ni credenciales compartidas a producción.

Para ejecutar el seed manualmente en desarrollo:

```powershell
docker compose exec backend python manage.py seed_demo_data
```

Para reiniciar la base de datos de desarrollo en limpio desde cero (eliminando todas las cargas previas `LoteCarga`, registros de viaje `RegistroViaje`, eventos de auditoría `RegistroAuditoria`, usuarios adicionales y registros maestros ajenos al seed base):

```powershell
docker compose exec backend python manage.py seed_demo_data --reset
```

En el arranque local (`backend/entrypoint.sh`), cuando el contenedor backend se crea por primera vez tras haber sido eliminado (`RESET_DB_ON_CONTAINER_CREATE=True` por defecto, verificado mediante la marca `/var/lib/sgp_container_initialized` interna al contenedor) o cuando se define `RESET_DB_ON_START=True`, se ejecuta automáticamente `python manage.py seed_demo_data --reset`. De esta forma, al eliminar y volver a levantar los contenedores en desarrollo, siempre se parte desde cero aunque el volumen `pgdata` de PostgreSQL persista.

Con `SEED_DEMO_MASTER_DATA=True` el comando crea 600 personas demo (`450 Habilitados` y `150 Inhabilitados`), repartidas
entre `Faena Cordillera`, `Faena Norte` y `Faena Central`, cinco centros de
costo y estados habilitados e inhabilitados para probar paginación, filtros y las 5 nóminas de prueba (hasta 500 filas sin repetir RUTs).
Sin `--reset`, es idempotente, conserva los registros reales y solo actualiza sus RUT demo
deterministas.

Para omitir el seed en un entorno local:

```env
SEED_DEMO_DATA=False
```

## URLs de la API

| Método | Ruta | Permiso |
| --- | --- | --- |
| `GET` | `/api/v1/health/` | Público |
| `POST` | `/api/v1/auth/login/` | Público |
| `POST` | `/api/v1/auth/refresh/` | Cookie de refresh |
| `POST` | `/api/v1/auth/logout/` | Público; elimina la cookie de refresh |
| `GET` | `/api/v1/auth/me/` | Autenticado |
| `POST` | `/api/v1/uploads/headers/` | Cargador |
| `POST` | `/api/v1/uploads/process/` | Cargador |
| `POST` | `/api/v1/uploads/process-corrections/` | Cargador |
| `GET` | `/api/v1/uploads/history/` | Cargador |
| `GET` | `/api/v1/uploads/history/<lote_id>/` | Cargador propietario |
| `POST` | `/api/v1/master-persons/import/` | Administrador |
| `GET` | `/api/v1/master-persons/` | Administrador |
| `GET` | `/api/v1/dashboard/records/` | Consultor |
| `GET` | `/api/v1/users/` | Administrador |
| `POST` | `/api/v1/users/` | Administrador |
| `PATCH` | `/api/v1/users/<uuid:user_id>/` | Administrador |
| `GET` | `/api/v1/audit-logs/` | Administrador |

Las rutas protegidas responden `401` sin JWT, `403` cuando el usuario
autenticado no posee el rol requerido y `405` ante métodos HTTP no habilitados.
El frontend es una SPA React/Vite enrutada con `react-router-dom`
(`BrowserRouter` + `ProtectedRoute`) sobre `/`, `/carga`, `/historial`,
`/dashboard`, `/usuarios` (`/admin-panel`) y `/auditoria`. Al autenticarse en `/`, el Administrador y el Cargador son
dirigidos a `/carga` (Mantenedor de Personas o Carga Masiva respectivamente) y
el Consultor a `/dashboard`. El Dashboard es exclusivo del Consultor, tanto en
frontend como en backend.

El selector superior `Faena` actúa como filtro operacional contextual tanto en
el Mantenedor de Personas como en el Dashboard. Sus valores demo son
`Faena Cordillera`, `Faena Norte` y `Faena Central`. No reemplaza al campo
`centro_costo`: `faena` identifica la operación minera y `centro_costo` la
imputación contable. Al procesar un viaje, la faena se toma del registro
correspondiente del maestro y se guarda en `payload_datos`.

## Carga y procesamiento de viajes

El rol `Cargador` utiliza estos endpoints protegidos:

- `POST /api/v1/uploads/headers/` con el campo multipart `file` para inspeccionar la estructura del archivo `.xlsx`, retornando en memoria RAM:
  - `headers`: lista de encabezados detectados en la primera fila.
  - `file_summary`: resumen técnico `{ total_rows, non_empty_rows, total_columns, content_hash_short }`.
  - `file_fingerprint`: huella estructural y criptográfica `SHA-256` del archivo (`filename`, `total_columns`, `non_empty_rows`, `headers`, `headers_hash`, `rows_only_hash`, `content_hash`).
  - `duplicate_warning`: evaluación en 5 dimensiones frente al historial de cargas (`mismo_nombre_archivo`, `misma_cantidad_columnas`, `misma_cantidad_filas_utiles`, `mismos_encabezados`, `mismo_contenido_sha256`), clasificando coincidencias en `EXACT_DUPLICATE`, `CONTENT_DUPLICATE_RENAMED`, `SAME_NAME_AND_STRUCTURE_MODIFIED` o `SAME_FILENAME_ONLY`, y registrando automáticamente `DETECCION_ARCHIVO_DUPLICADO` en `RegistroAuditoria` cuando se detecta una coincidencia.
  - `column_samples`: diccionario con los primeros 3 valores representativos no vacíos por columna para asistir el emparejamiento visual.
  - `preview_rows` y `all_rows`: muestra de 15 filas más las filas útiles completas (hasta 1000 filas) en RAM para validación preventiva de Dígito Verificador (Módulo 11) y edición inline antes de confirmar.
- `POST /api/v1/uploads/process/` con los campos multipart `file`, `mapping` y opcionalmente `row_edits` (ediciones por número de fila Excel realizadas en el Paso 3 antes de procesar).
  El mapper exige `map_rut` y `map_nombre`, admite `map_fecha_vuelo` (con clasificación automática de los 5 formatos de fecha de vuelo mineros en `fecha_vuelo` y `tipo_fecha_vuelo`) y permite asignar las **6 columnas variables típicas de pasajes mineros** (`map_origen -> origen`, `map_destino -> destino`, `map_aerolinea -> aerolinea`, `map_turno -> turno`, `map_telefono -> telefono_contacto`, `map_anotaciones -> anotaciones`). Además, inyecta automáticamente desde `Maestro_Personas` los campos oficiales `faena`, `centro_costo` y `estado_habilitacion`, empaqueta cualquier columna adicional no mapeada dentro de `columnas_dinamicas_jsonb`, y si el archivo corresponde a una re-carga de un archivo previamente subido, asienta adicionalmente el evento `RECARGA_ARCHIVO_DUPLICADO` en `RegistroAuditoria`. En caso de rechazos parciales (`detalle_errores`), la PII rechazada (`rut_cifrado` y `nombre_cifrado`) se resguarda cifrada con Fernet en PostgreSQL y se descifra únicamente en RAM para su propietario junto con la `sugerencia_rut` (calculada vía Módulo 11) y los campos operacionales reales de la fila.
- `POST /api/v1/uploads/process-corrections/` para subsanar y reprocesar únicamente filas rechazadas corregidas desde Paso 4 o desde **Mis Cargas** (`/historial`), generando un nuevo lote vinculado a `lote_origen_id`, marcando las filas corregidas en el lote original y registrando el evento `REPROCESAR_FILAS_CORREGIDAS` en `RegistroAuditoria`.

El procesamiento exitoso devuelve `200`. Si existen rechazos parciales,
devuelve `207 Multi-Status` y conserva las filas válidas en una transacción atómica. La respuesta contiene
`lote_id`, `total_filas`, `total_procesados`, `total_errores`, `detalle_errores` y el objeto `pipeline_trace` con las métricas reales de las 4 etapas internas del motor:
1. **Limpieza Pandas:** `filas_leidas_excel` vs `filas_vacias_ignoradas`.
2. **Módulo 11:** `aprobadas_modulo11` vs `rechazadas_modulo11`.
3. **Cotejo Maestro:** `aprobadas_maestro_y_faena` vs `rechazadas_maestro`.
4. **Criptografía Fernet + JSONB:** `campos_pii_cifrados_fernet`, `columnas_dinamicas_jsonb` y `ejemplo_token_cifrado` (`gAAAAAB...`).

Se validan el formato y el dígito verificador del RUT mediante Módulo 11, la
identidad y habilitación contra `Maestro_Personas`, los archivos corruptos o
vacíos y el límite de 10 MB. El RUT y el nombre se cifran con Fernet antes de
persistirse en `RegistroViaje.payload_datos` como JSONB, eliminando del payload
las columnas originales en texto plano.

El Cargador puede consultar y auditar visualmente sus propias cargas en una vista guiada de 4 etapas (`/historial`) mediante:

- `GET /api/v1/uploads/history/` para obtener el historial paginado junto con la `tasa_aprobacion` porcentual de cada lote y el bloque agregado `summary_kpis` (`total_lotes`, `total_filas_historico`, `total_aprobadas_historico`, `total_rechazadas_historico`). Acepta `page` y `page_size`, con un máximo de 100 elementos por página.
- `GET /api/v1/uploads/history/<lote_id>/` para consultar la ficha completa de una carga histórica, estructurada para alimentar el asistente visual de 4 pasos de `UploadsHistoryView.jsx`:
  1. **Archivo Subido y Estructura Detectada:** Metadatos del lote y `columnas_dinamicas` detectadas en el `JSONB`.
  2. **Trazabilidad del Pipeline Backend (4 Fases):** Objeto `pipeline_trace` recuperado de `RegistroAuditoria` o reconstruido a partir del lote (Limpieza Pandas, Módulo 11, Maestro + Faena y Criptografía Fernet con prefijo de muestra `gAAAAAB...`).
  3. **Resultados de la Subida:** Balance de filas totales, aprobadas, rechazadas y porcentaje de aprobación.
  4. **Representación en Tabla (`filas_tabla`):** Arreglo unificado y ordenado por `# Fila Excel` que combina tanto los `registros_aprobados` (con vista previa segura de tokens Fernet `rut_cifrado_preview` / `nombre_cifrado_preview`, `faena` y `datos_dinamicos`) como el `detalle_errores` de filas rechazadas.

El historial está aislado por usuario: un Cargador no puede consultar lotes de
otro usuario. Los estados, totales y fechas se almacenan en `LoteCarga`; los
rechazos se conservan en `detalle_errores` como JSON y ningún dato PII viaja en texto plano.

## Mantenedor masivo de personas

El rol `Administrador` puede sincronizar `Maestro_Personas` mediante
`POST /api/v1/master-persons/import/` usando CSV o XLSX. Las columnas
obligatorias son `rut`, `nombre_completo`, `faena` y `centro_costo`;
`estado_habilitacion` es opcional y por defecto queda activa. La respuesta
informa registros creados, actualizados y rechazados, y devuelve `207` si el
resultado es parcial. En la interfaz web, el Administrador visualiza una alerta
y tarjetas KPI con el desglose exacto de registros creados y actualizados. La
operación queda registrada en `RegistroAuditoria`
(`IMPORTAR_MAESTRO_PERSONAS`).

También puede consultar la tabla mediante `GET /api/v1/master-persons/`. La
respuesta es paginada y admite `faena`, `search`, `estado`, `page` y
`page_size`. El frontend muestra este listado interactivo con navegación
paginada (`updateMasterFilter`) debajo del cargador masivo.

## Dashboard del Consultor

El rol `Consultor` puede consultar registros procesados mediante:

```text
GET /api/v1/dashboard/records/
```

Los parámetros disponibles son `from`, `to`, `faena`, `centro_costo`, `estado`,
`page` y `page_size`. El endpoint es de solo lectura. El filtro `faena`
compara contra la faena asociada a la persona en el maestro y propagada al
registro de viaje. Los datos PII se descifran únicamente en memoria al
construir la respuesta y permanecen cifrados en PostgreSQL JSONB. Cada
resultado incluye el archivo de origen, la fila del Excel, el estado, la fecha
de procesamiento y el cargador responsable. El filtro `estado` solo acepta
`APROBADO` o `RECHAZADO`; otros valores devuelven `400` con el error
`INVALID_FILTER`.

## Gestión administrativa de usuarios y roles (RBAC)

El rol `Administrador` cuenta con control administrativo completo de usuarios mediante:

- `GET /api/v1/users/`: Lista usuarios provisionados con conteos KPI globales (`total`, `admins`, `cargadores`, `consultores`) y admite filtros por búsqueda `search` (RUT o correo) y `role` (`admin`, `cargador`, `consultor`).
- `POST /api/v1/users/`: Creación de nuevas cuentas. Valida formato y dígito verificador del RUT con Módulo 11, unicidad de correo corporativo, contraseña mínima de 8 caracteres con algoritmo de derivación de claves `Argon2` (`Argon2PasswordHasher`) y sincronización automática con `Maestro_Personas`. Registra el evento `CREAR_USUARIO` en `RegistroAuditoria`. Las respuestas nunca exponen contraseñas ni hashes.
- `PATCH /api/v1/users/<uuid:user_id>/`: Modificación de rol (`Administrador`, `Cargador`, `Consultor`), estado de activación (`is_active`), faena base y contraseña opcional. Incluye protecciones estrictas de seguridad:
  - **Protección de auto-desactivación (`CANNOT_DEACTIVATE_SELF`):** Un Administrador no puede suspender su propia cuenta activa.
  - **Protección de auto-democión (`CANNOT_DEMOTE_SELF`):** Un Administrador no puede degradar su propio rol.
  - **Protección del último Administrador activo (`LAST_ADMIN_PROTECTION`):** El sistema impide desactivar o degradar al único Administrador disponible.
  - Toda modificación genera una traza en `RegistroAuditoria` (`ACTUALIZAR_USUARIO`).

## Auditoría operativa y trazabilidad (RegistroAuditoria)

El rol `Administrador` dispone de un endpoint exclusivo y de solo lectura para auditar los eventos operacionales y de seguridad del sistema:

- `GET /api/v1/audit-logs/`: Retorna la lista paginada de eventos registrados en PostgreSQL (`registro_auditoria`), junto con los conteos agregados para las tarjetas KPI de conformidad (`total`, `exitosas`, `fallidos`, `seguridad`, `advertencias`, `duplicados`).
- **Filtros admitidos:** Búsqueda abierta `search` (por usuario, RUT, IP, acción, módulo, nombre de archivo o ID de lote), filtro por módulo `modulo` (`AUTENTICACION`, `INGESTA`, `MAESTRO_PERSONAS`, `USUARIOS`, `AUDITORIA`), filtro por acción específica `accion` (o alias grupales como `DUPLICADOS` y `SEGURIDAD_ACCESO`), filtro por rol `rol` (`Administrador`, `Cargador`, `Consultor`, `Sistema`), filtro por estado/resultado `resultado` (`EXITOSO`, `FALLIDO` o pills `success`, `warning`, `danger`), selección explícita de eventos `ids`, rango de fechas `from` y `to` (`YYYY-MM-DD`), y parámetros de paginación `page` y `page_size`.
- **Exportación personalizada en CSV (UTF-8 BOM) y JSON forense:** Al solicitar `export=csv` (o `format=csv`) o `export=json`, el endpoint genera un reporte descargable permitiendo personalizar las columnas a incluir mediante `cols` (`id`, `timestamp`, `user`, `role`, `user_email`, `rut`, `ip`, `module`, `action`, `resultado`, `severity_label`, `archivo_origen`, `lote_id`, `duplicidad`, `details`, `hash`) y el alcance mediante `ids` o los filtros activos. Cuando no se especifica `cols`, conserva las 10 columnas oficiales por defecto. Toda exportación registra automáticamente su propia traza inmutable en auditoría (`EXPORTAR_AUDITORIA`).
- **Protección de solo lectura:** El endpoint rechaza estrictamente cualquier intento de escritura (`POST`, `PUT`, `PATCH`, `DELETE`) con `HTTP 405 Method Not Allowed`.
- **Privacidad y cumplimiento Ley 19.628:** La auditoría registra identificadores de lote, cantidades, motivos de fallo e IPs, garantizando **cero exposición de datos PII de pasajeros** (nombres sin cifrar o contraseñas).

## Pruebas de Estrés, Rendimiento y Auditoría SQL (US-14 / SGP-26)

Para certificar el cumplimiento de los Requerimientos No Funcionales (NFR) de rendimiento y seguridad criptográfica antes de la defensa:

- **Optimización de Ingesta Masiva:** El servicio `process_travel_file` implementa precarga de personas en memoria RAM (`people_dict` sobre RUTs normalizados en 1 sola consulta SQL) e inserción por lotes con `RegistroViaje.objects.bulk_create(..., batch_size=1000)`. Esto elimina el cuello de botella N+1 en bases de datos Cloud (Neon/PostgreSQL).
- **Comando de Benchmark y Generación de Lote:**
  ```bash
  docker compose exec backend python manage.py run_stress_benchmark --count 5000 --save-path nomina_stress_5000.xlsx
  ```
  Genera un conjunto sintético de 5.000 filas con distribución controlada (4.000 válidas, 500 con RUTs inválidos, 300 con nombres discrepantes y 200 no registradas en el maestro), cronometrando la ejecución con `time.perf_counter()`.
- **Resultados de Rendimiento:**
  - **Tiempo de Procesamiento:** **2,52 segundos** (ampliamente inferior al margen máximo exigido de **30 segundos**, sin colapso ni timeout `HTTP 504`).
  - **Velocidad de Ingesta:** **~1.980 filas/segundo**.
  - **Tolerancia Parcial:** 4.000 aprobados y 1.000 rechazados con traza de motivos exacta en `LoteCarga.detalle_errores`.
- **Auditoría Criptográfica Directa en PostgreSQL (Ley N° 19.628):**
  Al consultar directamente la tabla física `registro_viaje`:
  ```sql
  SELECT id, fila_origen, estado_validacion, payload_datos FROM registro_viaje LIMIT 5;
  ```
  Se evidencia que los atributos sensibles `rut_cifrado` y `nombre_cifrado` se almacenan exclusivamente como tokens autenticados `Fernet` (`gAAAAAB...`), sin rastro humano legible ni llaves PII planas en la columna `JSONB`.

El frontend se sincroniza reactivamente con el selector global de `faena`
del encabezado (`useOutletContext`), permite filtrar por faena, rango de
fechas, centro de costo y estado (`APROBADO` o `RECHAZADO`). La consulta
backend optimiza el acceso con `select_related('lote', 'cargador')` para
evitar consultas N+1 y aplica filtrado directo de `faena` a nivel de base de
datos (`JSONField`). También permite exportar a CSV (UTF-8 BOM) los registros
renderizados en pantalla incluyendo la columna Faena, sin enviar datos
adicionales al servidor ni persistir el archivo exportado.

## Alcance MVP aprobado y decisiones funcionales

La aplicación frontend es una SPA React/Vite que utiliza `react-router-dom`
(`BrowserRouter` + `ProtectedRoute`) para gestionar las rutas `/`, `/carga`,
`/historial`, `/dashboard`, `/usuarios` (`/admin-panel`) y `/auditoria` según el rol autenticado, mientras que la
autorización efectiva se aplica obligatoriamente en el backend mediante JWT y
permisos DRF.

`faena` es obligatoria en `Maestro_Personas` y representa la operación minera.
`centro_costo` representa la imputación contable. Son dimensiones distintas y
no deben utilizarse como sinónimos. `fecha_procesamiento` corresponde al
momento de procesamiento de la carga; `fecha_vuelo` corresponde a la fecha
del viaje informada por la planilla cuando está disponible. Actualmente el
filtro implementado en este endpoint utiliza la fecha de procesamiento.

La exportación CSV del MVP se realiza sobre los registros actualmente
renderizados en la página y con los filtros aplicados. No es todavía una
exportación masiva de todo el resultado paginado.

El cifrado de PII se implementa con Fernet, basado en AES-128-CBC y
HMAC-SHA256. La llave se obtiene desde `AES_SECRET_KEY`; el término AES se
utiliza para describir el algoritmo subyacente y Fernet para referirse a la
implementación concreta autenticada.

**Gestión de Usuarios (`SGP-28`), Auditoría Operativa (`SGP-29`) y Asistente Visual (`SGP-30`):** Todos estos módulos se encuentran 100% implementados e integrados entre el backend DRF (`/api/v1/users/`, `/api/v1/audit-logs/`, `/api/v1/uploads/headers/`, `/api/v1/uploads/process/`, `/api/v1/uploads/history/`) y las vistas React (`UsersView.jsx`, `AuditView.jsx`, `UploadExcelView.jsx` y `UploadsHistoryView.jsx`), manteniendo además **Django Admin (`/admin/`)** como consola de respaldo nativo. El centro de emisión, la agencia, el canal de compra y el sitio operacional quedan fuera del MVP hasta contar con semántica y catálogos oficiales.

## Salud y despliegue

`GET /api/v1/health/` es un endpoint público de salud para el orquestador o
la plataforma de despliegue. Devuelve `200` cuando Django puede conectarse a
PostgreSQL y `503` cuando la base de datos no está disponible.

La imagen Docker utiliza Gunicorn para producción:

```text
python manage.py migrate --noinput
gunicorn config.wsgi:application --bind 0.0.0.0:${PORT:-8000}
```

El script `production_entrypoint.sh` ejecuta las migraciones antes de iniciar
Gunicorn y utiliza el puerto `PORT` entregado por el proveedor cloud. En
desarrollo, `docker-compose.yml` reemplaza este comando por `entrypoint.sh`
(`migrate` + `seed_demo_data` + `runserver`). Para Render u otra plataforma
equivalente se deben configurar las variables de entorno directamente en el
panel de secretos:

- `DJANGO_SECRET_KEY`
- `DJANGO_DEBUG=False`
- `DJANGO_ALLOWED_HOSTS`
- `DJANGO_COOKIE_SECURE=True`
- `REFRESH_TOKEN_COOKIE_SAMESITE=None` cuando el frontend y backend estén en
  dominios distintos, como Vercel y Render
- `AES_SECRET_KEY`
- `DATABASE_URL` con conexión PostgreSQL
- `CORS_ALLOWED_ORIGINS` con el origen HTTPS exacto de Vercel, sin `/` final

Neon entrega una cadena `DATABASE_URL` que Django consume directamente,
incluyendo sus parámetros SSL. No se deben configurar `DB_HOST`, `DB_NAME`,
`DB_USER` ni `DB_PASSWORD` con valores locales cuando se utilice esa cadena.
`DJANGO_ALLOWED_HOSTS` debe contener el dominio público del backend.

Cuando el frontend y el backend viven en dominios diferentes, el navegador
requiere `credentials: include`, CORS con credenciales y una cookie de refresh
con `Secure=True` y `SameSite=None`. En local se mantiene `SameSite=Strict`
porque ambos servicios se prueban bajo `localhost`.

La configuración de producción activa redirección HTTPS y HSTS. Las llaves,
credenciales y archivos `.env` nunca deben subirse al repositorio. Las
migraciones y la recolección de estáticos deben ejecutarse antes de levantar la aplicación:

```text
python manage.py collectstatic --noinput
python manage.py migrate --noinput
python manage.py check --deploy
```

El script `backend/production_entrypoint.sh` automatiza este proceso en Render/producción ejecutando `collectstatic`, `migrate`, `python manage.py ensure_roles` (creación idempotente de los 3 roles sin sembrar datos demo) antes de iniciar Gunicorn (`--workers 1 --threads 4 --timeout 120`). Además, `UsuarioManager.create_superuser` asigna automáticamente el rol `Administrador` cuando se crea el primer superusuario productivo sin especificar rol.

## Cobertura de QA

La suite automatizada cuenta con **82 pruebas** distribuidas en 8 módulos
(`core/tests.py`, `core/services/tests.py`, `core/services/api_tests.py`,
`core/services/tests_master_import.py`, `core/services/tests_dashboard.py`,
`core/services/tests_user_management.py`, `core/services/tests_audit.py` y
`core/services/tests_stress.py`) ejecutadas automáticamente en GitHub Actions
(`.github/workflows/ci.yml`) y documentadas en el Plan Maestro de Pruebas (`Fase 2/Evidencias Proyecto/plan de prueba.docx`), cubriendo:

- Autenticación JWT, login por correo o RUT en múltiples formatos, renovación
  (`POST /api/v1/auth/refresh/`) y cierre de sesión por cookie `HttpOnly`,
  bloqueo tras 3 intentos fallidos, trazabilidad de eventos en
  `RegistroAuditoria` (`LOGIN_EXITOSO`, `LOGIN_FALLIDO`, `CUENTA_BLOQUEADA`,
  `LOGIN_BLOQUEADO`) y control RBAC (`core/tests.py`).
- Idempotencia del comando `seed_demo_data` (con 600 trabajadores únicos),
  preservación de contraseñas, reseteo limpio de base de datos en desarrollo
  (`seed_demo_data --reset`) y bloqueo de ejecución cuando `DEBUG=False`
  (`core/tests.py`).
- Verificación del endpoint de salud `GET /api/v1/health/` (200 OK), presencia
  y orden de `WhiteNoiseMiddleware` en `MIDDLEWARE`, y configuración de
  `STATIC_ROOT` y `STORAGES` (`core/tests.py`).
- Validación matemática de RUT (Módulo 11 con soporte para dígito `K`
  minúscula/mayúscula, formato con o sin puntos/guión, RUTs sin separadores,
  rechazo de cuerpo alfanumérico y texto basura no estructurado, enteros
  numéricos y números flotantes sin sufijo `.0`), lectura de nóminas Excel/CSV con
  `dtype=object` para evitar alteraciones de tipo, normalización de nombres sin
  tildes ni espacios sobrantes, coincidencia contra el maestro, clasificación
  automática de los 5 formatos de fecha de vuelo mineros (`classify_flight_date`)
  y validación estricta del mapeo dinámico de columnas (`validate_mapper`: campos
  obligatorios `map_rut` y `map_nombre`, `map_fecha_vuelo`, las 6 columnas
  variables típicas de pasajes mineros, columnas existentes y prohibición de
  misma columna) (`core/services/tests.py`).
- Cifrado y descifrado autenticado con `Fernet` y manejo de llaves inválidas o
  ausentes (`core/services/tests.py`).
- Lectura exclusiva de encabezados Excel (`nrows=0`), inspección estructural
  (`inspect_excel`) con limpieza de fechas Excel (`00:00:00` -> `YYYY-MM-DD`) y
  enteros flotantes (`.0`), rechazo de archivos corruptos/vacíos/mayores a 10 MB,
  procesamiento con respuesta parcial `207`, comprobación de los 4 códigos de
  rechazo (`INVALID_RUT`, `PERSON_INACTIVE`, `IDENTITY_MISMATCH`,
  `PERSON_NOT_FOUND`), estandarización de `map_fecha_vuelo` + `tipo_fecha_vuelo`
  y de las 6 columnas variables mineras, inyección de `faena`, `centro_costo` y
  `estado_habilitacion` desde `Maestro_Personas`, persistencia cifrada en `JSONB`,
  trazabilidad de las 4 etapas del pipeline (`pipeline_trace`), historial de
  cargas enriquecido (`summary_kpis`, `tasa_aprobacion`, `columnas_dinamicas`,
  `filas_tabla`) y aislamiento estricto por usuario (`core/services/api_tests.py`).
- Importación masiva del Administrador (`UPSERT` CSV/XLSX), errores parciales,
  listado paginado y permisos RBAC (`core/services/tests_master_import.py`).
- Filtros del Dashboard del Consultor, paginación, acceso exclusivo de solo
  lectura y descifrado PII únicamente en memoria RAM (`core/services/tests_dashboard.py`).
- Gestión de usuarios y roles del Administrador (`US-16 / SGP-28`), hashing
  `Argon2`, protecciones anti-autodesactivación, democión y último admin,
  y control RBAC (`core/services/tests_user_management.py`).
- Consulta y exportación de bitácora de auditoría operativa (`US-17 / SGP-29`),
  exportación CSV UTF-8 BOM y trazabilidad de eventos inmutable
  (`core/services/tests_audit.py`).
- Detección multidimensional de archivos Excel duplicados/renombrados (5 dimensiones + SHA-256), trazas `DETECCION_ARCHIVO_DUPLICADO` y `RECARGA_ARCHIVO_DUPLICADO`, PII cifrada con Fernet en `LoteCarga.detalle_errores` descifrada únicamente en RAM para el dueño, edición previa (`row_edits`), reprocesamiento de filas corregidas (`/api/v1/uploads/process-corrections/`, `REPROCESAR_FILAS_CORREGIDAS`), comandos de producción (`ensure_roles`, `create_superuser`), borrado de cookie cross-domain (`SameSite=None`) y exportación forense personalizada (`cols`, `export=json`, `EXPORTAR_AUDITORIA`).
- Benchmark de estrés con 5.000 filas en **2,52 segundos** (~1.980 filas/s)
  y auditoría SQL en PostgreSQL certificando tokens Fernet y cero PII en plano
  (`US-14 / SGP-26`, `core/services/tests_stress.py`).

La suite completa consta de **82 pruebas automatizadas** que se ejecutan
íntegramente en verde (`100% pass`).

Para ejecutar todos los archivos de pruebas descubiertos por pytest:

```powershell
docker compose exec backend pytest
```

## Catálogo de Dependencias y Justificación Técnica (requirements.txt)

Todas las dependencias instaladas en el backend se encuentran versionadas en `requirements.txt`:

| Paquete | Versión | Rol en SGP-Minero |
| :--- | :--- | :--- |
| `Django` | `>=5.2,<6.2` | Framework web, ORM relacional híbrido, migraciones y consola `/admin/`. |
| `djangorestframework` | `>=3.15,<4` | Controladores API REST (`/api/v1/`), serializadores y permisos RBAC. |
| `djangorestframework-simplejwt` | `>=5.3,<6` | Autenticación JWT (`Access` en RAM + `Refresh` en cookie `HttpOnly`). |
| `django-environ` | `>=0.11,<1` | Mapeo 12-Factor App de variables de entorno y `DATABASE_URL` (Neon SSL). |
| `django-cors-headers` | `>=4.7,<5` | Control de orígenes cruzados (CORS) estricto entre Vercel y Render. |
| `psycopg2-binary` | `>=2.9,<3` | Driver PostgreSQL nativo en C con soporte para JSONB y SSL. |
| `pandas` | `>=2.2,<3` | Ingesta masiva, sanitización `dtype=object` e inspección en memoria. |
| `openpyxl` | `>=3.1,<4` | Motor de lectura/escritura de planillas Excel OpenXML (`.xlsx`). |
| `cryptography` | `>=44,<47` | Cifrado simétrico autenticado Fernet (`AES-128-CBC + HMAC-SHA256`). |
| `pytest` | `>=8,<9` | Motor de ejecución de la suite automatizada de pruebas unitarias. |
| `pytest-django` | `>=4.9,<5` | Aislamiento transaccional de BD y fixtures para Django en Pytest. |
| `gunicorn` | `>=23,<24` | Servidor WSGI multi-proceso para ejecución concurrente en Render. |
| `whitenoise` | `>=6.6.0,<7.0.0` | Servicio autónomo y compresión Brotli/Gzip de estáticos de `/admin/`. |
| `argon2-cffi` | `>=23.0.0` | Hasher primario de contraseñas resistente a fuerza bruta en GPU/ASIC. |
| `flake8` | `>=7.1,<8` | Linter de código estático (PEP 8 y detección de errores lógicos). |
| `black` | `>=24.8,<26` | Formateador determinista de código Python en 88 caracteres. |


## Dominio y separación de base de datos

El backend modela roles, usuarios, el maestro de personas, lotes de carga,
registros de viaje y eventos de auditoría. `RegistroViaje.payload_datos` es un
`JSONField` de Django almacenado como `JSONB` en PostgreSQL.

PostgreSQL es un servicio independiente. Los cambios de esquema pertenecen a
las migraciones de Django; nunca deben versionarse datos de producción,
credenciales ni llaves de cifrado.

Las entidades principales son `Rol`, `Usuario`, `Maestro_Personas`,
`LoteCarga`, `RegistroViaje` y `RegistroAuditoria` (registradas también en
`core/admin.py` para gestión en `/admin/`).

## Desarrollo local

Copia `.env.example` a `.env` desde la raíz y levanta el backend mediante
Docker Compose. En Windows PowerShell:

```powershell
Copy-Item .env.example .env
docker compose up --build -d
```

Las variables `DJANGO_SECRET_KEY` y `AES_SECRET_KEY` se leen desde el archivo
`.env` ubicado en la raíz del repositorio. No se configuran en `settings.py` ni
en el frontend.

`DJANGO_SECRET_KEY` debe ser una cadena aleatoria, privada y larga. No requiere
un formato Base64 concreto. Puedes generar una con:

```powershell
docker compose run --rm backend python -c "import secrets; print(secrets.token_urlsafe(64))"
```

`AES_SECRET_KEY` debe ser una llave Fernet válida: 32 bytes aleatorios
codificados en Base64 URL-safe. Para generarla usando el contenedor:

```powershell
docker compose run --rm backend python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Pega cada resultado en su variable correspondiente dentro de `.env`. La llave
Fernet no debe cambiar mientras existan registros cifrados, porque los datos
anteriores dejarían de poder descifrarse. Usa claves diferentes para local,
staging y producción; las claves de producción deben registrarse en el panel
de secretos del proveedor y nunca versionarse.

Comandos habituales desde la raíz:

```powershell
docker compose ps
docker compose logs -f backend
curl.exe http://localhost:8000/api/v1/health/
docker compose exec backend python manage.py migrate
docker compose exec backend python manage.py showmigrations
docker compose exec backend python manage.py check
docker compose exec backend python manage.py check --deploy
docker compose exec backend python manage.py createsuperuser
docker compose exec backend python manage.py makemigrations --check --dry-run
docker compose exec backend pytest
docker compose exec backend flake8 .
docker compose exec backend black --check .
docker compose exec backend python manage.py test core
docker compose exec backend python manage.py test core.services.api_tests
docker compose down
```

El servicio `backend` ejecuta `migrate --noinput` automáticamente mediante
`backend/entrypoint.sh` antes de iniciar `runserver`. La imagen define
Gunicorn (`production_entrypoint.sh`) para producción, pero Compose utiliza
`runserver` en local.
