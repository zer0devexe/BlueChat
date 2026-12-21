// Servidor MCP mínimo (stdio, sin dependencias) que Claude Code usa como --permission-prompt-tool.
// Cuando el CLI necesita permiso para una herramienta, llama a `approve`; aquí se reenvía la petición
// al servidor de BlueChat, que la muestra en la web y espera la respuesta del usuario.
// Con BLUECHAT_ACTION_URL también ofrece herramientas de BlueChat al modelo, como `create_project`.
import http from 'http';
import readline from 'readline';

const CALLBACK_URL = process.env.BLUECHAT_PERMISSION_URL;
const SECRET = process.env.BLUECHAT_PERMISSION_SECRET;
const ACTION_URL = process.env.BLUECHAT_ACTION_URL;
const SECRET_ENABLED = process.env.BLUECHAT_SECRET_ENABLED === '1';

const TOOL = {
  name: 'approve',
  description: 'Uso interno de BlueChat: pide al usuario permiso para ejecutar una herramienta. No lo llames directamente.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      input: { type: 'object' },
      tool_use_id: { type: 'string' }
    },
    required: ['tool_name', 'input']
  }
};

const SECRET_TOOL = {
  name: 'request_secret',
  description: 'Solicita una contraseña, token o clave API en un formulario privado del chat. Devuelve exclusivamente la ruta de un archivo temporal con el valor, válido durante esta tarea. Usa la ruta directamente sin imprimir el contenido, copiarlo al chat ni registrarlo en logs.',
  inputSchema: {
    type: 'object',
    properties: {
      label: { type: 'string', description: 'Nombre del dato, por ejemplo GITHUB_TOKEN', maxLength: 120 },
      reason: { type: 'string', description: 'Explica para qué necesitas el secreto', maxLength: 1000 }
    },
    required: ['label', 'reason'],
    additionalProperties: false
  }
};

const PROJECT_TOOL = {
  name: 'create_project',
  description: 'Crea un proyecto nuevo de BlueChat y mueve esta conversación a él. Úsala cuando el usuario pida crear algo nuevo '
    + '(una app, una web, un juego…) y la conversación no esté ya en la carpeta de proyecto adecuada. Sin `folder` crea una '
    + 'carpeta nueva en la carpeta de proyectos con git, README.md y un primer commit; con `folder` usa esa carpeta existente. '
    + 'Devuelve la ruta del proyecto: a partir de ahí trabaja en ella con rutas absolutas (y cd en la terminal).',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Nombre corto y claro del proyecto, por ejemplo «App de notas»' },
      description: { type: 'string', description: 'Una o dos frases sobre el proyecto (va al README)' },
      folder: { type: 'string', description: 'Opcional: ruta absoluta de una carpeta existente que usar como proyecto' }
    },
    required: ['name']
  }
};

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

function postJson(url, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-bluechat-secret': SECRET }
    }, (res) => {
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { reject(new Error('Respuesta no válida del servidor de BlueChat.')); }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function createProject(args) {
  if (!ACTION_URL || !SECRET) throw new Error('Esta tarea no puede crear proyectos.');
  const result = await postJson(ACTION_URL, { action: 'create_project', args });
  if (!result?.ok) throw new Error(result?.error || 'No se pudo crear el proyecto.');
  return result;
}

// http en vez de fetch: la espera puede durar minutos y fetch corta a los 5 min sin cabeceras
function askServer(payload) {
  return new Promise((resolve) => {
    const deny = (message) => resolve({ behavior: 'deny', message });
    if (!CALLBACK_URL || !SECRET) return deny('BlueChat no ha configurado el puente de permisos.');

    const body = JSON.stringify(payload);
    const req = http.request(CALLBACK_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'x-bluechat-secret': SECRET
      }
    }, (res) => {
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const decision = JSON.parse(data);
          if (decision && (decision.behavior === 'allow' || decision.behavior === 'deny')) return resolve(decision);
        } catch {
          // respuesta no válida: se deniega abajo
        }
        deny('Respuesta no válida del servidor de BlueChat.');
      });
    });
    req.on('error', (err) => deny(`No se pudo contactar con BlueChat: ${err.message}`));
    req.end(body);
  });
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notificaciones

  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'bluechat', version: '1.0.0' }
        }
      });
    case 'ping':
      return send({ id, result: {} });
    case 'tools/list':
      return send({ id, result: { tools: [TOOL, ...(SECRET_ENABLED ? [SECRET_TOOL] : []), ...(ACTION_URL ? [PROJECT_TOOL] : [])] } });
    case 'tools/call': {
      if (params?.name === SECRET_TOOL.name && SECRET_ENABLED) {
        const decision = await askServer({ tool_name: SECRET_TOOL.name, input: params.arguments || {} });
        const content = decision.behavior === 'allow'
          ? 'Archivo temporal privado: ' + decision.updatedInput.path + '. Utiliza su ruta directamente; evita imprimir o registrar su contenido. Se elimina al terminar la tarea.'
          : decision.message;
        return send({ id, result: { isError: decision.behavior !== 'allow', content: [{ type: 'text', text: content }] } });
      }
      if (params?.name === PROJECT_TOOL.name && ACTION_URL) {
        try {
          const r = await createProject(params.arguments || {});
          const lines = [
            `Proyecto «${r.name}» ${r.created ? 'creado' : 'elegido'} en ${r.dir}. Esta conversación ya está en ese proyecto.`,
            r.created ? (r.git ? (r.commitError ? `Repositorio git creado, pero el primer commit falló: ${r.commitError}` : 'Tiene git (rama main), README.md y un primer commit.') : 'No se pudo iniciar git.') : null,
            `Trabaja a partir de ahora en ${r.dir}: usa rutas absolutas y, en la terminal, entra antes con cd "${r.dir}".`
          ].filter(Boolean);
          return send({ id, result: { content: [{ type: 'text', text: lines.join('\n') }] } });
        } catch (err) {
          return send({ id, result: { isError: true, content: [{ type: 'text', text: err.message }] } });
        }
      }
      if (params?.name !== TOOL.name) {
        return send({ id, error: { code: -32602, message: `Herramienta desconocida: ${params?.name}` } });
      }
      const args = params.arguments || {};
      const decision = await askServer({
        tool_name: args.tool_name,
        input: args.input || {},
        tool_use_id: args.tool_use_id || null
      });
      if (decision.behavior === 'allow' && !decision.updatedInput) decision.updatedInput = args.input || {};
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(decision) }] } });
    }
    default:
      return send({ id, error: { code: -32601, message: `Método no soportado: ${method}` } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handle(msg).catch((err) => {
    if (msg.id !== undefined) send({ id: msg.id, error: { code: -32603, message: err.message } });
  });
});
rl.on('close', () => process.exit(0));
