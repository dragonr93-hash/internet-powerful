# Checklist de despliegue y pruebas — Internet Powerful API

## 1. Antes de desplegar

- [ ] Estás en la rama `api/apps-script` del repo
      `dragonr93-hash/internet-powerful` (no en `main`).
- [ ] Leíste `api/README.md`, sobre todo la sección de acceso y
      la advertencia de carrera de escritura con la app del teléfono.
- [ ] Tienes a mano la URL del respaldo en Drive para verificar
      después (carpeta "Internet Powerful" >
      `internet-powerful-backup.json`, versión 46).
- [ ] La app del teléfono **no** está guardando un respaldo en
      este momento.

## 2. Despliegue (script.google.com, cuenta de Ruben)

- [ ] Proyecto nuevo en https://script.google.com.
- [ ] `Code.gs` = contenido de `api/Code.gs`.
- [ ] `appsscript.json` = contenido de `api/appsscript.json`
      (mostrar el manifiesto en el engranaje).
- [ ] Propiedades del proyecto > Propiedades del script:
      `API_KEY` = clave larga y secreta (solo tú la conoces).
- [ ] Desplegar > Nueva implementación > Aplicación web:
      Ejecutar como **Yo**, Quién tiene acceso **Cualquier usuario**.
- [ ] Autorizar el acceso a Drive cuando Google lo pida.
- [ ] Copiar la URL `/exec` y guardarla (sin compartirla).

## 3. Pruebas en lectura (sin tocar datos)

Con `URL` = tu URL `/exec` y `TU_CLAVE` = tu `API_KEY`:

```bash
# 1. Salud (no requiere clave)
curl "URL"
# Esperado: success true, service "Internet Powerful API", version "1.0"

# 2. Sin clave -> 401
curl "URL?route=clients"
# Esperado: success false, status 401

# 3. Con clave -> lista de clientes
curl "URL?route=clients&key=TU_CLAVE"
# Esperado: success true, total 152

# 4. Resumen
curl "URL?route=summary&key=TU_CLAVE"
# Esperado: totalClients 152, paid 648, pending 30, pendingClients 21

# 5. Un cliente por ID
curl "URL?route=clients/ID_DEL_CLIENTE&key=TU_CLAVE"
# Esperado: success true y el cliente con ese ID

# 6. Filtros
curl "URL?route=clients&day=8&key=TU_CLAVE"        # Esperado: total 30
curl "URL?route=clients&status=pending&key=TU_CLAVE" # Esperado: 21 clientes
```

Si alguna de estas falla, no sigas a las pruebas de escritura:
revisa la `API_KEY`, el despliegue y los permisos de Drive.

## 4. Pruebas de escritura (solo después de que la lectura funcione)

Hazlas con un cliente de prueba, no con un cliente real:

```bash
# 1. Crear cliente de prueba
curl -X POST "URL?route=clients&key=TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"name":"Cliente Prueba API","location":"Atencingo","day":8,"amount":250}'
# Esperado: status 201, con un id (UUID) nuevo. Anota ese id.

# 2. Registrarle un pago
curl -X POST "URL?route=clients/ID_PRUEBA/payments&key=TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"month":"2026-12","status":"paid"}'
# Esperado: status 200

# 3. Repetir el mismo pago -> 409, no se duplica
curl -X POST "URL?route=clients/ID_PRUEBA/payments&key=TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"month":"2026-12","status":"paid"}'
# Esperado: status 409

# 4. Verificar en Drive: abre internet-powerful-backup.json y
#    comprueba que el cliente de prueba existe, que su mes
#    2026-12 está en "paid" una sola vez, y que version sigue
#    en 46 y company/settings/trash/images no cambiaron.
```

Después de la prueba, el cliente de prueba queda en el respaldo.
No hay endpoint de borrado a propósito: si quieres quitarlo,
hazlo desde la app del teléfono y vuelve a guardar el respaldo.

## 5. Pruebas de lógica pura realizadas (Node, sin tocar Drive)

Fecha: 2026-12-07. Harness en `/tmp` (no forma parte del repo):
se extrajeron las funciones puras de `Code.gs`
(`findClient`, `hasPending`, `isValidMonth`, `isValidUuid`,
`validateClientFields`) y se probaron contra una copia en memoria
del respaldo de Drive (versión 46, 152 clientes, 678 registros:
648 paid, 30 pending).

**Resultado: 29 PASS, 0 FAIL.**

Casos cubiertos:

- Carga del respaldo: versión 46, 152 clientes, 678 registros,
  648 paid / 30 pending; el campo `retrieved_at` (que añade el
  CLI al descargar) se elimina y nunca se guardaría.
- Búsqueda por ID: encuentra al cliente por su UUID; los nombres
  duplicados (dos clientes con el mismo nombre) tienen ID distinto
  y solo el ID los distingue.
- Filtros: `day=8` devuelve 30 clientes; `status=pending`
  devuelve 21 clientes con adeudo.
- Registrar pago: un mes `pending` pasa a `paid` (649 paid /
  29 pending en la copia en memoria); registrar el mismo mes
  otra vez devuelve 409 y no duplica; un mes ya `paid` devuelve
  409; mes `2026-13` y `2026-1` devuelven 400; `status:"pending"`
  por el endpoint de pago devuelve 400.
- Crear cliente: válido sin error; sin `name`, con `day` 32,
  con `amount` 0, con `clientType` inválido o con `id` no-UUID
  devuelven error; un ID duplicado se detecta.
- Modificar cliente: cambiar solo el teléfono en memoria no
  toca el resto de campos ni el historial.
- Resumen: el monto pendiente total calculado es $7,450.
- El archivo local del respaldo no se modificó durante las
  pruebas (hash MD5 igual antes y después).

Lo que **no** se probó aquí (requiere el despliegue real):
la llamada HTTP a Apps Script, la autenticación con la
`API_KEY` en Script Properties, y la escritura real en el
archivo de Drive. Esas son las pruebas 3 y 4 de arriba.
