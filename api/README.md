# Internet Powerful API — Apps Script + Drive

API REST para administrar los clientes de Internet Powerful, construida
sobre el respaldo JSON que la app ya guarda en Google Drive.

## Arquitectura

```
App Android (localStorage, clave internetPowerfulV10)
        │  respaldo automático
        ▼
Google Drive: carpeta "Internet Powerful"
              └─ internet-powerful-backup.json   (versión 46, el almacén)
        │  lee / escribe
        ▼
Google Apps Script (esta API, Code.gs)
        │  HTTPS + API_KEY
        ▼
Duke / curl / cualquier cliente HTTP
```

- **La app del teléfono no cambia.** Sigue con su localStorage y sus
  respaldos en Drive como siempre. Esta API es una capa adicional.
- **El almacén es el respaldo JSON de Drive**, no una base de datos
  nueva ni la hoja de Sheets. La hoja
  "Internet Powerful – Administración Muse" sigue siendo solo una
  copia de trabajo, no la fuente de la API.
- **No hay servidor propio que mantener:** Apps Script es el servidor
  (gratuito, con la cuenta de Google de Ruben) y Drive es el almacén.
- **Seguridad:** la clave `API_KEY` vive en Propiedades del proyecto
  de Apps Script. Nunca está en el código ni en este repositorio
  (el repo es **público**). Sin clave válida, la API responde 401.

### Decisión de acceso al desplegar (importante)

En el despliegue de la Aplicación web hay dos opciones:

| Opción | Qué hace |
|---|---|
| **Ejecutar como: Yo** (`USER_DEPLOYING`) | El script usa la cuenta de Ruben para leer/escribir en Drive. Es la correcta. |
| **Quién tiene acceso: Cualquier usuario** (`ANYONE_ANONYMOUS`) | Cualquiera que tenga la URL puede llamar a la API, **pero** cada petición debe llevar la `API_KEY`. Sin clave, todo responde 401. |

Se eligió `ANYONE_ANONYMOUS` a propósito: si se pone "Solo yo",
Google pediría iniciar sesión con la cuenta de Google antes de
llegar al script, y un cliente externo (Duke, curl) no podría
llamar a la API. La protección real es la `API_KEY`, no el login
de Google. No compartas la clave ni la URL con nadie que no deba
usar la API, y cámbiala si crees que se filtró.

Limitación real de Apps Script: `doGet`/`doPost` **no reciben los
encabezados HTTP**, así que el encabezado `Authorization: Bearer`
no se puede leer dentro del script. Por eso la clave se envía como
parámetro de consulta `?key=TU_CLAVE`, siempre por HTTPS.
El código también revisa el cuerpo (`apiKey`) y, por si Apps Script
expusiera encabezados en el futuro, `e.headers.Authorization`.

Otra limitación: Apps Script solo soporta GET y POST. No existe
`doPut`. La modificación de un cliente (PUT en la documentación)
se hace con `POST .../clients/{id}?_method=PUT`.

Además, una Web App de Apps Script responde siempre con HTTP 200
a nivel de transporte; el código real de cada respuesta va en el
campo `status` del JSON y en `success`. Los clientes deben revisar
esos campos, no solo el código HTTP.

## Endpoints

Base: la URL `/exec` que te da el despliegue, por ejemplo
`https://script.google.com/macros/s/AKfyc.../exec`.

En todos los ejemplos, sustituye `TU_CLAVE` por tu `API_KEY` y
`URL` por la URL de tu despliegue. `id` es siempre el ID único
del cliente (UUID), nunca solo el nombre: hay clientes con el
mismo nombre (Doña Ana y Brenda Palma aparecen dos veces, con
ID distinto).

### Salud del servicio (no requiere clave)

```bash
curl "URL"
# {"success":true,"service":"Internet Powerful API","version":"1.0","backupVersion":46,"status":200}
```

### Listar clientes

```bash
curl "URL?route=clients&key=TU_CLAVE"
curl "URL?route=clients&day=8&key=TU_CLAVE"
curl "URL?route=clients&location=Ahuehuetzingo&key=TU_CLAVE"
curl "URL?route=clients&status=pending&key=TU_CLAVE"
```

También se puede usar el path: `URL/api/v1/clients?key=TU_CLAVE`.

### Un cliente por ID

```bash
curl "URL?route=clients/ID_DEL_CLIENTE&key=TU_CLAVE"
```

### Crear cliente

```bash
curl -X POST "URL?route=clients&key=TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"name":"Cliente Nuevo","location":"Atencingo","day":8,"amount":250,"phone":"2431000000"}'
```

- `name`, `location`, `day` (1–31) y `amount` (> 0) son obligatorios.
- `phone`, `address`, `ip`, `clientType` (regular, advance, prepaid
  o vacío), `notes` son opcionales.
- Si no envías `id`, la API genera un UUID nuevo. Si envías un `id`
  que ya existe, responde 409 y no duplica al cliente.

### Modificar cliente (solo los campos enviados)

```bash
curl -X POST "URL?route=clients/ID&_method=PUT&key=TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"phone":"2431000001"}'
```

Nunca se pueden cambiar por aquí el `id` ni el `history`.
El historial solo se toca con el endpoint de pagos.

### Historial de pagos de un cliente

```bash
curl "URL?route=clients/ID/payments&key=TU_CLAVE"
# {"success":true,"clientId":"...","name":"...","payments":[{"month":"2026-01","status":"paid"}]}
```

### Registrar un pago

```bash
curl -X POST "URL?route=clients/ID/payments&key=TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"month":"2026-12","status":"paid"}'
```

- `month` debe tener formato `YYYY-MM`.
- `status` debe ser `"paid"`. Registrar un pago es una acción
  explícita: este es el único endpoint que cambia un mes a `paid`.
- Si el mes ya está `paid`, responde 409 y **no duplica** el pago.
- Si el mes estaba `pending`, pasa a `paid`. Si no existía, se crea.

### Resumen

```bash
curl "URL?route=summary&key=TU_CLAVE"
# {"success":true,"totalClients":152,"paid":648,"pending":30,
#  "pendingAmount":7450,"pendingClients":21,"locations":[...]}
```

## Respuestas y errores

Todas las respuestas son JSON con `success` y `status`:

| status | Significado |
|---|---|
| 200 | OK |
| 201 | Cliente creado |
| 400 | Datos inválidos (campo faltante, día, monto o mes mal formado) |
| 401 | Falta la API_KEY o es incorrecta |
| 404 | Cliente o ruta no encontrada |
| 405 | Método no permitido |
| 409 | Conflicto: ID duplicado, mes ya pagado, o archivo bloqueado |
| 500 | Error interno o API_KEY no configurada en el proyecto |

## Cómo desplegar (solo Ruben puede hacerlo)

Apps Script no tiene conector directo desde Muse: estos pasos se
hacen a mano en el navegador, con la cuenta de Google de Ruben.

1. Ve a https://script.google.com y crea un **Proyecto nuevo**.
2. Borra el contenido de `Code.gs` y pega el archivo `api/Code.gs`
   de esta rama (`api/apps-script`).
3. En el editor, abre `appsscript.json` (icono de engranaje >
   "Mostrar el archivo de manifiesto appsscript.json") y pega el
   contenido de `api/appsscript.json`.
4. Crea la clave: engranaje > **Propiedades del proyecto** >
   **Propiedades del script** > agrega `API_KEY` con una clave
   larga y secreta que solo tú conozcas. Guárdala en un lugar
   seguro: sin ella nadie (ni Duke) puede llamar a la API.
5. **Desplegar > Nueva implementación > Aplicación web**:
   - Descripción: `Internet Powerful API v1`
   - **Ejecutar como: Yo**
   - **Quién tiene acceso: Cualquier usuario**
   - Desplegar, autoriza el acceso a Drive cuando Google lo pida,
     y copia la URL que termina en `/exec`.
6. Prueba primero en lectura (ver `api/DEPLOY.md`): salud del
   servicio, listar clientes y resumen, con tu clave.
7. Solo después de que la lectura funcione, prueba una escritura
   en un cliente de prueba y verifica el respaldo en Drive.

## Advertencias

- **Carrera de escritura:** la app del teléfono guarda el respaldo
  completo en Drive cada vez que cambia algo. Si la app guarda
  *después* de un cambio hecho por esta API, el respaldo del
  teléfono puede sobrescribir ese cambio. Haz los cambios por API
  cuando la app no esté guardando, y vuelve a leer el respaldo
  después de cada cambio para verificar.
- La API mantiene la versión del respaldo en **46** y conserva
  intactos `company`, `settings`, `trash` e `images`. Solo cambian
  `data.clients` y `createdAt` en cada escritura.
- La API nunca guarda el campo `retrieved_at` (lo añade el CLI al
  descargar el respaldo y no existe en el archivo real).
- Las escrituras usan `LockService` para que dos escrituras no se
  pisen entre sí, pero eso no protege contra el guardado del
  teléfono descrito arriba.
- Si cambias la `API_KEY` en Propiedades del proyecto, hay que
  volver a desplegar (o crear una nueva implementación) para que
  el cambio tenga efecto.

## Pruebas realizadas (lógica pura, sin tocar Drive)

Ver `api/DEPLOY.md` y el informe de construcción: la lógica de
buscar cliente, validar campos, registrar pago y no duplicar
pagos se probó en Node con una copia local del respaldo de
Drive (versión 46, 152 clientes), sin escribir el archivo real
ni el respaldo de Drive.
