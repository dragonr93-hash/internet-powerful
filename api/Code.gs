/**
 * Internet Powerful API — Google Apps Script + Google Drive
 * ==========================================================
 * Web App que expone los clientes de Internet Powerful como API REST.
 *
 * ALMACÉN: el respaldo JSON en Google Drive
 *   Carpeta "Internet Powerful" > internet-powerful-backup.json
 *   (BACKUP_FILE_ID, abajo). La app del teléfono sigue guardando sus
 *   datos en localStorage (clave internetPowerfulV10) y sigue haciendo
 *   sus respaldos en Drive como siempre. Esta API NO sustituye a la app:
 *   es una capa adicional de lectura/escritura sobre ESE MISMO respaldo.
 *
 * FORMATO DEL RESPALDO (no inventar campos nuevos en el archivo):
 *   { app, version, createdAt, data: { clients, company, settings, trash }, images }
 *   Cliente: id, name, phone, address, ip, location, day, amount,
 *   clientType (regular | advance | prepaid | ""), history { "YYYY-MM": "paid" | "pending" },
 *   notes, y opcionales advanceCovered, advanceThrough, prepaidPeriods.
 *   La versión del respaldo se mantiene en 46. NUNCA se guarda en el
 *   archivo el campo "retrieved_at" (ese campo lo añade el CLI de
 *   descarga al bajar el archivo y no existe en el respaldo real).
 *
 * AUTENTICACIÓN
 *   La clave (API_KEY) se guarda en Propiedades del proyecto de Apps
 *   Script (Script Properties), NUNCA en el código ni en este repo
 *   (el repo es PÚBLICO). Sin clave válida la API responde 401.
 *   Limitación real de Apps Script: doGet/doPost NO reciben los
 *   encabezados HTTP, así que el encabezado Authorization: Bearer
 *   no se puede leer dentro del script. Por eso la clave se envía
 *   como parámetro de consulta ?key=TU_CLAVE (siempre por HTTPS).
 *   El código también revisa el cuerpo (apiKey) y, por si en el
 *   futuro Apps Script expusiera encabezados, e.headers.
 *   La clave viaja solo por HTTPS y nunca se escribe en logs.
 *
 * MÉTODOS HTTP
 *   Apps Script Web App solo soporta GET (doGet) y POST (doPost).
 *   NO existen doPut ni doDelete. Por eso la modificación de un
 *   cliente (PUT en la documentación) se hace con:
 *     POST .../clients/{id}?_method=PUT
 *   con el JSON de los campos a cambiar en el cuerpo.
 *
 * RUTAS
 *   La ruta puede venir por ?route=... o por el path tras /exec/
 *   (e.pathInfo). Se acepta con o sin el prefijo "api/v1/".
 *     GET  /                        -> salud del servicio
 *     GET  /api/v1/clients          -> lista (filtros ?day= ?location= ?status=pending)
 *     GET  /api/v1/clients/{id}    -> un cliente por su ID único
 *     POST /api/v1/clients          -> crear cliente
 *     PUT  /api/v1/clients/{id}    -> modificar solo los campos enviados (vía POST ?_method=PUT)
 *     GET  /api/v1/clients/{id}/payments -> historial como lista
 *     POST /api/v1/clients/{id}/payments -> registrar pago {month:"YYYY-MM", status:"paid"}
 *     GET  /api/v1/summary         -> totales
 *
 * REGLAS DE NEGOCIO (de Ruben)
 *   - Identificar clientes siempre por su ID único, nunca solo por nombre
 *     (hay nombres duplicados: Doña Ana y Brenda Palma son clientes distintos).
 *   - Registrar un pago es una acción explícita: solo el endpoint de pagos
 *     cambia un mes a "paid". Ningún otro endpoint toca history.
 *   - No se elimina historial ni se duplican pagos/adeudos: si el mes ya
 *     está "paid", registrarlo de nuevo responde 409 y no cambia nada.
 *   - No se duplican clientes: un ID que ya existe responde 409.
 *
 * ADVERTENCIA DE CARRERA DE ESCRITURA
 *   La app del teléfono guarda el respaldo completo en Drive cada vez
 *   que cambia algo. Si la app guarda DESPUÉS de un cambio hecho por
 *   esta API, el respaldo del teléfono puede sobrescribir ese cambio.
 *   Por eso: haz los cambios por API cuando la app no esté guardando,
 *   y vuelve a leer el respaldo después de cada cambio para verificar.
 */

// ---------------------------------------------------------------------------
// Configuración
// ---------------------------------------------------------------------------

// ID del archivo internet-powerful-backup.json en la carpeta
// "Internet Powerful" de Google Drive. No es una credencial: por sí solo
// no da acceso al archivo (Drive exige la cuenta de Google autorizada).
var BACKUP_FILE_ID = '1j0729Ow7xa8Jbx58GAsrbWw6rflYGHSW';

// Versión del formato del respaldo. Se mantiene, no se incrementa.
var BACKUP_VERSION = 46;

// Nombre de la propiedad de Script Properties donde vive la clave.
var API_KEY_PROPERTY = 'API_KEY';

// Campos que se pueden cambiar con PUT /clients/{id}. El "id" y el
// "history" NUNCA se cambian por aquí (history solo vía /payments).
var UPDATABLE_FIELDS = [
  'name', 'phone', 'address', 'ip', 'location', 'day', 'amount',
  'clientType', 'notes', 'advanceCovered', 'advanceThrough', 'prepaidPeriods'
];

var CLIENT_TYPES = ['', 'regular', 'advance', 'prepaid'];

// ---------------------------------------------------------------------------
// Entradas HTTP
// ---------------------------------------------------------------------------

function doGet(e) {
  return handleRequest(e, 'GET');
}

function doPost(e) {
  return handleRequest(e, 'POST');
}

function handleRequest(e, method) {
  try {
    var body = parseBody(e);
    // PUT se simula con POST ?_method=PUT (Apps Script no tiene doPut).
    var override = (e.parameter && e.parameter._method) || '';
    if (method === 'POST' && override.toUpperCase() === 'PUT') {
      method = 'PUT';
    }

    var route = normalizeRoute(e);
    // Salud del servicio: no requiere clave (solo dice que la API vive).
    if (route.length === 0) {
      return jsonResponse(200, {
        success: true,
        service: 'Internet Powerful API',
        version: '1.0',
        backupVersion: BACKUP_VERSION
      });
    }

    // Todo lo demás exige la clave.
    var auth = checkAuth(e, body);
    if (!auth.ok) {
      return jsonResponse(auth.status, { success: false, error: auth.error });
    }

    if (route[0] === 'clients') {
      return handleClients(e, method, route, body);
    }
    if (route[0] === 'summary' && route.length === 1) {
      if (method !== 'GET') return jsonResponse(405, { success: false, error: 'Método no permitido' });
      return handleSummary();
    }
    return jsonResponse(404, { success: false, error: 'Ruta no encontrada: /' + route.join('/') });
  } catch (err) {
    return jsonResponse(500, { success: false, error: 'Error interno: ' + err.message });
  }
}

// ---------------------------------------------------------------------------
// Rutas de clientes
// ---------------------------------------------------------------------------

function handleClients(e, method, route, body) {
  // GET /clients  |  POST /clients
  if (route.length === 1) {
    if (method === 'GET') return listClients(e);
    if (method === 'POST') return createClient(body);
    return jsonResponse(405, { success: false, error: 'Método no permitido' });
  }

  var id = route[1];
  // GET /clients/{id}  |  PUT /clients/{id}
  if (route.length === 2) {
    if (method === 'GET') return getClient(id);
    if (method === 'PUT') return updateClient(id, body);
    return jsonResponse(405, { success: false, error: 'Método no permitido' });
  }

  // /clients/{id}/payments
  if (route.length === 3 && route[2] === 'payments') {
    if (method === 'GET') return listPayments(id);
    if (method === 'POST') return registerPayment(id, body);
    return jsonResponse(405, { success: false, error: 'Método no permitido' });
  }

  return jsonResponse(404, { success: false, error: 'Ruta no encontrada: /' + route.join('/') });
}

function listClients(e) {
  var backup = readBackup();
  var clients = backup.data.clients || [];
  var day = e.parameter.day ? parseInt(e.parameter.day, 10) : null;
  var location = e.parameter.location || null;
  var status = e.parameter.status || null;

  var out = clients.filter(function (c) {
    if (day !== null && !isNaN(day) && c.day !== day) return false;
    if (location && String(c.location || '').toLowerCase() !== String(location).toLowerCase()) return false;
    if (status === 'pending' && !hasPending(c)) return false;
    if (status === 'paid' && hasPending(c)) return false;
    return true;
  });
  return jsonResponse(200, { success: true, total: out.length, clients: out });
}

function getClient(id) {
  var backup = readBackup();
  var client = findClient(backup, id);
  if (!client) return jsonResponse(404, { success: false, error: 'Cliente no encontrado: ' + id });
  return jsonResponse(200, { success: true, client: client });
}

function createClient(body) {
  var err = validateClientFields(body, true);
  if (err) return jsonResponse(400, { success: false, error: err });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonResponse(409, { success: false, error: 'El archivo está siendo modificado, inténtalo de nuevo' });
  }
  try {
    var backup = readBackup();
    var id = body.id ? String(body.id) : Utilities.getUuid();
    if (findClient(backup, id)) {
      return jsonResponse(409, { success: false, error: 'Ya existe un cliente con ese ID: ' + id });
    }
    var client = {
      id: id,
      name: String(body.name).trim(),
      phone: body.phone ? String(body.phone) : '',
      address: body.address ? String(body.address) : '',
      ip: body.ip ? String(body.ip) : '',
      location: String(body.location).trim(),
      day: parseInt(body.day, 10),
      amount: Number(body.amount),
      clientType: body.clientType ? String(body.clientType) : '',
      history: {},
      notes: body.notes ? String(body.notes) : ''
    };
    if (body.advanceCovered !== undefined) client.advanceCovered = body.advanceCovered;
    if (body.advanceThrough) client.advanceThrough = String(body.advanceThrough);
    if (body.prepaidPeriods) client.prepaidPeriods = body.prepaidPeriods;
    backup.data.clients.push(client);
    saveBackup(backup);
    return jsonResponse(201, { success: true, client: client });
  } finally {
    lock.releaseLock();
  }
}

function updateClient(id, body) {
  if (!body || typeof body !== 'object' || Object.keys(body).length === 0) {
    return jsonResponse(400, { success: false, error: 'Envía al menos un campo a modificar' });
  }
  var err = validateClientFields(body, false);
  if (err) return jsonResponse(400, { success: false, error: err });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonResponse(409, { success: false, error: 'El archivo está siendo modificado, inténtalo de nuevo' });
  }
  try {
    var backup = readBackup();
    var client = findClient(backup, id);
    if (!client) return jsonResponse(404, { success: false, error: 'Cliente no encontrado: ' + id });
    // Solo se modifican los campos enviados; id y history nunca.
    UPDATABLE_FIELDS.forEach(function (field) {
      if (body[field] === undefined) return;
      if (field === 'day') client.day = parseInt(body.day, 10);
      else if (field === 'amount') client.amount = Number(body.amount);
      else if (field === 'name' || field === 'location') client[field] = String(body[field]).trim();
      else if (typeof body[field] === 'string') client[field] = body[field];
      else client[field] = body[field];
    });
    saveBackup(backup);
    return jsonResponse(200, { success: true, client: client });
  } finally {
    lock.releaseLock();
  }
}

function listPayments(id) {
  var backup = readBackup();
  var client = findClient(backup, id);
  if (!client) return jsonResponse(404, { success: false, error: 'Cliente no encontrado: ' + id });
  var history = client.history || {};
  var payments = Object.keys(history).sort().map(function (month) {
    return { month: month, status: history[month] };
  });
  return jsonResponse(200, { success: true, clientId: client.id, name: client.name, payments: payments });
}

function registerPayment(id, body) {
  if (!body || !body.month || !body.status) {
    return jsonResponse(400, { success: false, error: 'Envía {month:"YYYY-MM", status:"paid"}' });
  }
  if (!isValidMonth(String(body.month))) {
    return jsonResponse(400, { success: false, error: 'El mes debe tener formato YYYY-MM, por ejemplo 2026-12' });
  }
  if (String(body.status) !== 'paid') {
    return jsonResponse(400, { success: false, error: 'Este endpoint solo registra pagos: status debe ser "paid"' });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonResponse(409, { success: false, error: 'El archivo está siendo modificado, inténtalo de nuevo' });
  }
  try {
    var backup = readBackup();
    var client = findClient(backup, id);
    if (!client) return jsonResponse(404, { success: false, error: 'Cliente no encontrado: ' + id });
    if (!client.history) client.history = {};
    // Sin duplicar: si el mes ya está pagado, no se vuelve a escribir.
    if (client.history[body.month] === 'paid') {
      return jsonResponse(409, { success: false, error: 'Ese mes ya está pagado, no se duplicó el pago', clientId: client.id, month: body.month, status: 'paid' });
    }
    client.history[body.month] = 'paid';
    saveBackup(backup);
    return jsonResponse(200, { success: true, clientId: client.id, name: client.name, month: body.month, status: 'paid' });
  } finally {
    lock.releaseLock();
  }
}

function handleSummary() {
  var backup = readBackup();
  var clients = backup.data.clients || [];
  var paid = 0;
  var pending = 0;
  var pendingAmount = 0;
  var pendingClients = {};
  var locations = {};
  clients.forEach(function (c) {
    locations[c.location] = true;
    Object.keys(c.history || {}).forEach(function (month) {
      if (c.history[month] === 'paid') paid++;
      else if (c.history[month] === 'pending') {
        pending++;
        pendingAmount += Number(c.amount) || 0;
        pendingClients[c.id] = true;
      }
    });
  });
  return jsonResponse(200, {
    success: true,
    totalClients: clients.length,
    totalHistory: paid + pending,
    paid: paid,
    pending: pending,
    pendingAmount: pendingAmount,
    pendingClients: Object.keys(pendingClients).length,
    locations: Object.keys(locations).sort(),
    backupVersion: backup.version,
    backupCreatedAt: backup.createdAt
  });
}

// ---------------------------------------------------------------------------
// Autenticación
// ---------------------------------------------------------------------------

function checkAuth(e, body) {
  var expected = PropertiesService.getScriptProperties().getProperty(API_KEY_PROPERTY);
  if (!expected) {
    return { ok: false, status: 500, error: 'API_KEY no configurada en Propiedades del proyecto de Apps Script' };
  }
  var provided = null;
  if (e.parameter) {
    provided = e.parameter.key || e.parameter.api_key || provided;
  }
  if (!provided && body && typeof body === 'object') {
    provided = body.apiKey || body.api_key || provided;
  }
  // Por si Apps Script expusiera encabezados en el futuro.
  if (!provided && e.headers && e.headers.Authorization) {
    provided = String(e.headers.Authorization).replace(/^Bearer\s+/i, '');
  }
  if (!provided || provided !== expected) {
    return { ok: false, status: 401, error: 'No autorizado: falta la API_KEY o es incorrecta' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Lectura / escritura del respaldo en Drive
// ---------------------------------------------------------------------------

function readBackup() {
  var content = DriveApp.getFileById(BACKUP_FILE_ID).getBlob().getDataAsString();
  var backup = JSON.parse(content);
  // Defensa: el campo "retrieved_at" no existe en el respaldo real
  // (lo añade el CLI al descargar). Si apareciera, se ignora.
  if (backup.retrieved_at) delete backup.retrieved_at;
  if (!backup.data || !Array.isArray(backup.data.clients)) {
    throw new Error('El respaldo no tiene la estructura esperada (data.clients)');
  }
  return backup;
}

function saveBackup(backup) {
  // Se conserva todo lo demás intacto: company, settings, trash, images.
  backup.app = backup.app || 'Internet Powerful';
  backup.version = BACKUP_VERSION;
  backup.createdAt = new Date().toISOString();
  if (backup.retrieved_at) delete backup.retrieved_at;
  DriveApp.getFileById(BACKUP_FILE_ID).setContent(JSON.stringify(backup));
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function normalizeRoute(e) {
  var raw = '';
  if (e.parameter && e.parameter.route) raw = String(e.parameter.route);
  else if (e.pathInfo) raw = String(e.pathInfo);
  raw = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  // Aceptar con o sin el prefijo api/v1/
  raw = raw.replace(/^api\/v1\//, '').replace(/^api\//, '');
  if (!raw) return [];
  return raw.split('/').filter(function (s) { return s !== ''; });
}

function parseBody(e) {
  if (!e.postData || !e.postData.contents) return {};
  try {
    var parsed = JSON.parse(e.postData.contents);
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (err) {
    return {};
  }
}

function findClient(backup, id) {
  var clients = backup.data.clients || [];
  for (var i = 0; i < clients.length; i++) {
    if (String(clients[i].id) === String(id)) return clients[i];
  }
  return null;
}

function hasPending(client) {
  var history = client.history || {};
  return Object.keys(history).some(function (m) { return history[m] === 'pending'; });
}

function isValidMonth(month) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

function isValidUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value));
}

// Validación de campos de cliente. required=true solo al crear.
// Devuelve un mensaje de error o null si todo está bien.
function validateClientFields(body, required) {
  if (!body || typeof body !== 'object') return 'Cuerpo JSON inválido';
  if (required) {
    if (!body.name || !String(body.name).trim()) return 'El campo name es obligatorio';
    if (!body.location || !String(body.location).trim()) return 'El campo location es obligatorio';
    if (body.day === undefined || body.day === null) return 'El campo day es obligatorio';
    if (body.amount === undefined || body.amount === null) return 'El campo amount es obligatorio';
  }
  if (body.name !== undefined && !String(body.name).trim()) return 'El campo name no puede estar vacío';
  if (body.location !== undefined && !String(body.location).trim()) return 'El campo location no puede estar vacío';
  if (body.day !== undefined) {
    var day = parseInt(body.day, 10);
    if (isNaN(day) || day < 1 || day > 31) return 'El campo day debe ser un día del 1 al 31';
  }
  if (body.amount !== undefined) {
    var amount = Number(body.amount);
    if (isNaN(amount) || amount <= 0) return 'El campo amount debe ser un número mayor que 0';
  }
  if (body.clientType !== undefined && CLIENT_TYPES.indexOf(String(body.clientType)) === -1) {
    return 'clientType debe ser regular, advance, prepaid o vacío';
  }
  if (body.id !== undefined && !isValidUuid(body.id)) {
    return 'El campo id debe ser un UUID válido';
  }
  return null;
}

function jsonResponse(status, obj) {
  var output = ContentService.createTextOutput(JSON.stringify(obj));
  output.setMimeType(ContentService.MimeType.JSON);
  // Apps Script no permite fijar el código HTTP de la respuesta de una
  // Web App de forma nativa; el código va también dentro del JSON.
  // Los clientes deben revisar obj.success y el campo "status" de abajo.
  obj.status = status;
  output.setContent(JSON.stringify(obj));
  return output;
}
