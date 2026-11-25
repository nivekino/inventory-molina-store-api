#!/usr/bin/env bun
/**
 * Gate automatico (Nivel A) del harness de inventory-molina-store-api. Heredado
 * de arancode-api (2026-10-06), extendido con los checks de arquitectura (4b, 5d)
 * y migrado a Bun el mismo dia (runtime, gestor y corredor de pruebas; ver
 * docs/verifications.md seccion 6).
 *
 * Valida integridad ESTRUCTURAL del harness, TRAZABILIDAD criterio<->test,
 * DISCIPLINA TDD y la ESTRUCTURA de la arquitectura limpia, y despues corre la
 * cadena completa de calidad: build, typecheck, lint (que incluye la regla de
 * dependencia entre capas), pruebas unitarias y cobertura. NO valida
 * comportamiento contra PostgreSQL real, las migraciones aplicadas ni el contrato
 * publicado en Swagger: eso es Nivel B (ver docs/verifications.md).
 *
 * El gate ENTIENDE la fase RED: con una feature en estado `red` (modo `nuevo`), los
 * fallos de typecheck, lint y pruebas se toleran SOLO en los archivos declarados
 * en su `tdd_contract`. Cualquier fallo fuera de ellos sigue siendo error, y una
 * bateria en verde durante la fase RED tambien lo es (o el test no prueba nada, o
 * el comportamiento ya existia). Asi el gate puede correr en [OK] durante todo el
 * ciclo sin bajar la guardia.
 *
 * Uso (SIEMPRE con Bun: el CHECK 2 lo exige):
 *   bun run harness:verify               # Nivel A completo
 *   bun run harness:estructura           # solo estructura (rapido, sin node_modules)
 *
 * Salida: [OK] (exit 0) o [FAIL] (exit 1).
 *
 * Nota: todo corre local, no envia datos a servicios externos.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOLO_ESTRUCTURA = process.argv.includes('--estructura');

// ---------------------------------------------------------------------------
// Tool de shell de ESTE harness -- UNICA FUENTE DE VERDAD del CHECK 1b.
//
// Este repo se opera en Windows/PowerShell. El tool de shell se llama
// "PowerShell": declarar "Bash" en el frontmatter de un subagente NO le da un
// shell alterno, lo deja SIN shell, y falla en silencio. Consecuencia medida en
// un portafolio previo de proyectos (2026-08-02): el leader no podia correr el gate
// -- paso 1 de su propio ciclo -- y el reviewer tampoco, que es su razon de
// existir. Si el equipo migra a Linux/macOS, se cambia AQUI y en ningun otro
// lado.
// ---------------------------------------------------------------------------
const SHELL_TOOL = 'PowerShell';
const SHELL_TOOL_PROHIBIDO = 'Bash';

const TOOLS_CONOCIDOS = [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'PowerShell',
  'Bash',
  'Agent',
  'WebFetch',
  'WebSearch',
  'TodoWrite',
  'NotebookEdit',
  'Skill',
];

// Agente -> tools que su flujo EXIGE. Si el flujo de un rol cambia, actualiza
// este mapa en la misma pasada.
const TOOLS_REQUERIDOS = {
  leader: [SHELL_TOOL, 'Agent'],
  planner: ['Read', 'Write'],
  implementer: ['Read', 'Edit', 'Write', SHELL_TOOL],
  reviewer: ['Read', 'Write', SHELL_TOOL],
};

// Agente -> tools que su flujo PROHIBE, y por que. No es higiene: es el limite
// de autoridad del rol, y sin el gate se erosiona sin que nadie lo note.
const TOOLS_PROHIBIDOS = {
  planner: { Edit: 'el planner disena, no implementa: con Edit puede tocar src/' },
  reviewer: { Edit: 'el reviewer no corrige lo que revisa; solo CREA su propio review_ con Write' },
  leader: { Edit: 'el leader orquesta y no edita src/ ni test/' },
};

// Andamiaje minimo del harness + toolchain. Si falta uno, el gate no puede
// garantizar lo que promete (p. ej. sin bunfig.toml se vuelven a ejecutar los
// scripts de instalacion de terceros; sin eslint.config.mjs el CHECK 5c no tiene
// reglas que aplicar).
const ARCHIVOS_BASE = [
  'CLAUDE.md',
  'AGENTS.MD',
  'CHECKPOINTS.MD',
  'feature_list.json',
  'docs/verifications.md',
  '.claude/agents/leader.md',
  '.claude/agents/planner.md',
  '.claude/agents/implementer.md',
  '.claude/agents/reviewer.md',
  '.claude/commands/feature.md',
  '.claude/commands/design.md',
  '.claude/settings.json',
  'scripts/harness/check-changed.mjs',
  'scripts/db/migrar.mjs',
  'sql/README.md',
  'src/common/domain/domain-error.ts',
  'progress/current.md',
  'progress/history.md',
  'package.json',
  'bun.lock',
  'bunfig.toml',
  '.gitattributes',
  '.prettierrc',
  'eslint.config.mjs',
  'tsconfig.json',
  'test/tsconfig.json',
];

const ESTADOS_VALIDOS = new Set(['pending', 'red', 'green', 'in_review', 'done', 'blocked']);
const ESTADOS_ACTIVOS = new Set(['red', 'green', 'in_review']);
// Estados en los que la feature ya tiene bateria escrita y, por tanto, contrato y
// evidencia RED. Incluye `red`: la fase RED termina precisamente con esos dos
// artefactos en disco.
const ESTADOS_CON_CONTRATO = new Set(['red', 'green', 'in_review', 'done']);
// Como se demostro el rojo:
//   nuevo           -> la bateria FALLA en disco ahora mismo (comportamiento nuevo).
//   caracterizacion -> el comportamiento ya existia; la bateria pasa en disco y el
//                      rojo se demostro ROMPIENDO el codigo a proposito (mutacion)
//                      y capturando la salida antes de restaurarlo.
const RED_MODOS = new Set(['nuevo', 'caracterizacion']);

const C = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

const errores = [];
const advertencias = []; // { msg, deuda }
const infos = [];

const addErr = (m) => errores.push(m);
/**
 * @param deuda  true  = deuda del proyecto, CUENTA para el baseline.
 *               false = estado del entorno o de la sesion, NO cuenta.
 * Mezclarlas haria que el baseline cambiara solo por no tener feature activa,
 * y un baseline que se mueve por si solo es un baseline que nadie lee.
 */
const addWarn = (m, deuda = true) => advertencias.push({ msg: m, deuda });
const addInfo = (m) => infos.push(m);

const ok = (m) => console.log(`${C.green}[OK]${C.reset} ${m}`);
const step = (m) => console.log(`\n${C.cyan}==> ${m}${C.reset}`);

/**
 * Lector unico del gate. Quita el BOM antes de devolver el texto.
 *
 * No es cosmetico: en Windows cualquier editor (o un `Set-Content -Encoding UTF8`
 * de PowerShell 5.1) guarda con BOM, y con BOM al inicio el regex del frontmatter
 * NO casa y `JSON.parse` truena. Medido el 2026-08-31 haciendo la prueba negativa
 * del CHECK 1b: el gate degradaba a "sin frontmatter; no se pudo validar su
 * toolset" -- una ADVERTENCIA -- en vez de detectar que al agente le habian
 * quitado el shell. O sea, el BOM apagaba en silencio justo la verificacion que
 * existe para que nada se apague en silencio. Todo el gate lee por aqui.
 */
const leerAbs = (abs) => {
  const txt = readFileSync(abs, 'utf8');
  return txt.charCodeAt(0) === 0xfeff ? txt.slice(1) : txt;
};
const leer = (rel) => leerAbs(join(ROOT, rel));

/** Ruta relativa a la raiz con separadores posix, para comparar sin importar el SO. */
const relPosix = (abs) => relative(ROOT, abs).replace(/\\/g, '/');
const normalizarRel = (rel) => rel.replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * El binario de Bun que ESTA corriendo este gate, entre comillas para el shell.
 * Las herramientas (tsc, eslint, bun test, bun build) se lanzan con el MISMO
 * ejecutable, por su ruta, y no con `npx` ni con lo que resuelva el PATH: asi
 * ninguna cae en Node por su `#!/usr/bin/env node` y todas ven la misma version
 * de Bun que valido el CHECK 2.
 */
const BUN = `"${process.execPath}"`;

/**
 * Corre un comando con shell, captura stdout y deja pasar stderr en vivo (ahi
 * imprimen su reporte tsc, eslint y bun test). Devuelve { status, stdout }.
 */
const correr = (cmd, extra = {}) => {
  const r = spawnSync(cmd, {
    cwd: ROOT,
    shell: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
    ...extra,
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? '' };
};

console.log(`${C.cyan}== verify.mjs - gate automatico (Nivel A) ==${C.reset}`);
console.log(`${C.gray}Raiz: ${ROOT}${C.reset}`);
if (SOLO_ESTRUCTURA) {
  console.log(
    `${C.gray}Modo --estructura: se omiten build, typecheck, lint, pruebas y cobertura.${C.reset}`,
  );
}

// ===========================================================================
// CHECK 1 - Archivos base del harness
// ===========================================================================
step('CHECK 1 - Archivos base del harness');
let faltantes = 0;
for (const rel of ARCHIVOS_BASE) {
  if (!existsSync(join(ROOT, rel))) {
    addErr(`Falta archivo base del harness: ${rel}`);
    faltantes++;
  }
}
if (faltantes === 0) ok(`Los ${ARCHIVOS_BASE.length} archivos base existen.`);

// ===========================================================================
// CHECK 1b - Toolset declarado por los subagentes
//   La verificacion mas importante del harness: protege la CAPACIDAD DE
//   VERIFICAR. Un rol sin shell no puede correr este gate; un rol sin Write no
//   puede persistir su propio veredicto; un rol con Edit de mas puede tocar
//   codigo que no le corresponde.
// ===========================================================================
step('CHECK 1b - Toolset de los subagentes');
const dirAgentes = join(ROOT, '.claude', 'agents');
if (!existsSync(dirAgentes)) {
  addErr('No existe .claude/agents: no se pudo validar el toolset de los subagentes.');
} else {
  const archivos = readdirSync(dirAgentes).filter((f) => f.endsWith('.md'));
  for (const archivo of archivos) {
    const nombre = archivo.replace(/\.md$/, '');
    const txt = leerAbs(join(dirAgentes, archivo));

    const fm = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) {
      addWarn(
        `Agente '${nombre}': sin frontmatter YAML delimitado por ---; no se pudo validar su toolset.`,
      );
      continue;
    }
    const fmText = fm[1];
    const lineaTools = fmText.match(/^tools:[ \t]*(.*)$/m);
    if (!lineaTools) {
      addInfo(`Agente '${nombre}': sin linea 'tools:' (hereda el toolset del padre).`);
      continue;
    }

    // 'tools:' admite dos formas YAML: inline separada por comas, o lista en
    // bloque con guiones. Se resuelven las dos.
    let declarados = [];
    const inline = lineaTools[1].trim();
    if (inline !== '') {
      declarados = inline
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
    } else {
      const resto = fmText.slice(lineaTools.index + lineaTools[0].length);
      for (const ln of resto.split(/\r?\n/)) {
        const m = ln.match(/^\s*-\s*(.+?)\s*$/);
        if (m) declarados.push(m[1]);
        else if (ln.trim() !== '') break;
      }
    }
    if (declarados.length === 0) {
      addWarn(
        `Agente '${nombre}': linea 'tools:' presente pero vacia; no se pudo determinar su toolset.`,
      );
      continue;
    }

    if (declarados.includes(SHELL_TOOL_PROHIBIDO)) {
      addErr(
        `Agente '${nombre}' declara '${SHELL_TOOL_PROHIBIDO}': en este harness el tool de shell se ` +
          `llama '${SHELL_TOOL}'. Declarar '${SHELL_TOOL_PROHIBIDO}' NO da un shell alterno, deja al ` +
          `agente SIN shell y sin poder correr este gate. Cambialo a '${SHELL_TOOL}'.`,
      );
    }
    for (const t of declarados) {
      if (!TOOLS_CONOCIDOS.includes(t)) {
        addWarn(
          `Agente '${nombre}': tool declarado '${t}' no reconocido; si no existe, el agente corre sin ` +
            'el (silenciosamente).',
        );
      }
    }
    if (TOOLS_REQUERIDOS[nombre]) {
      const falta = TOOLS_REQUERIDOS[nombre].filter((t) => !declarados.includes(t));
      if (falta.length > 0) {
        addErr(
          `Agente '${nombre}': su flujo exige ${falta.join(', ')} pero no lo declara en 'tools:'. Sin eso ` +
            'no puede cumplir su propia definicion (p. ej. escribir su archivo de progress/ o correr el gate).',
        );
      }
    }
    if (TOOLS_PROHIBIDOS[nombre]) {
      for (const [t, motivo] of Object.entries(TOOLS_PROHIBIDOS[nombre])) {
        if (declarados.includes(t)) {
          addErr(`Agente '${nombre}': declara '${t}' y su rol lo prohibe (${motivo}).`);
        }
      }
    }
  }
  ok(`Toolsets revisados: ${archivos.length} agente(s).`);
}

// ===========================================================================
// CHECK 2 - Version de Bun
//   El gate corre CON BUN (es el runtime de la aplicacion, de las pruebas y de
//   este script): si alguien lo lanza con Node, lo que reporte no describe el
//   runtime que se despliega. El piso es `engines.bun` de package.json y la
//   version ACORDADA es `packageManager` ("bun@X.Y.Z"), que tambien leen CI y el
//   Dockerfile. Por debajo del piso es error; en el piso pero en otro parche es
//   advertencia de ENTORNO (no cuenta para el baseline).
// ===========================================================================
step('CHECK 2 - Version de Bun');
const cmpSemver = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
};
{
  let pkg = null;
  try {
    pkg = JSON.parse(leer('package.json'));
  } catch (e) {
    addErr(`No se pudo leer/parsear package.json: ${e.message}`);
  }
  const acordada = /^bun@(\d+\.\d+\.\d+)$/.exec(pkg?.packageManager ?? '')?.[1];
  const piso = /^>=(\d+\.\d+\.\d+)$/.exec(pkg?.engines?.bun ?? '')?.[1];
  if (typeof Bun === 'undefined') {
    addErr(
      `El gate corrio con Node ${process.versions.node}, no con Bun. Este repositorio se ejecuta, se ` +
        'prueba y se despliega en Bun: corre `bun run harness:verify`.',
    );
  } else if (!acordada || !piso) {
    addErr(
      'package.json debe fijar la version de Bun en dos lugares: "packageManager": "bun@X.Y.Z" ' +
        '(la acordada, que leen CI y el Dockerfile) y "engines": { "bun": ">=X.Y.Z" } (el piso).',
    );
  } else if (cmpSemver(Bun.version, piso) < 0) {
    addErr(
      `Bun ${Bun.version} esta por debajo del piso del repo (${piso}, engines.bun de package.json). ` +
        `Lo que reporte este gate no es confiable: actualiza con \`bun upgrade\` a ${acordada}.`,
    );
  } else if (Bun.version !== acordada) {
    addWarn(
      `Bun ${Bun.version}: cumple el piso (${piso}) pero package.json acuerda ${acordada}. Trabaja con ` +
        'la misma version que CI y el Dockerfile, o mueve la acordada en todos esos lugares a la vez.',
      false,
    );
  } else {
    ok(`Bun ${Bun.version} (piso: ${piso}; acordada en packageManager: ${acordada}).`);
  }
}

// ===========================================================================
// CHECK 3 - feature_list.json: estados, una sola activa, conteo, modo RED
// ===========================================================================
step('CHECK 3 - feature_list.json');
let backlog = null;
try {
  backlog = JSON.parse(leer('feature_list.json'));
} catch (e) {
  addErr(`No se pudo leer/parsear feature_list.json: ${e.message}`);
}

// Contexto de la fase RED que usan los checks 5b, 5c y 6.
let activa = null;
let enRed = false;
let redModo = 'nuevo';
const archivosContrato = new Set(); // rutas posix relativas de los tests nivel A de la activa

if (backlog) {
  const features = Array.isArray(backlog.features) ? backlog.features : [];
  const invalidas = features.filter((f) => !ESTADOS_VALIDOS.has(f.status));
  const activas = features.filter((f) => ESTADOS_ACTIVOS.has(f.status));

  if (invalidas.length > 0) {
    addErr(
      `Estados invalidos: ${invalidas.map((f) => `#${f.id}:${f.status}`).join(', ')}. ` +
        `Validos: ${[...ESTADOS_VALIDOS].join(', ')}.`,
    );
  } else {
    // El conteo se REPORTA siempre: sin esta linea el operador no sabe si el
    // archivo se leyo de verdad.
    const porEstado = {};
    for (const f of features) porEstado[f.status] = (porEstado[f.status] ?? 0) + 1;
    const resumen = Object.entries(porEstado)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    ok(`${features.length} feature(s) con estado valido (${resumen}).`);
  }

  if (activas.length > 1) {
    addErr(
      `Hay ${activas.length} features en estado activo (${[...ESTADOS_ACTIVOS].join('/')}). Solo se ` +
        `permite una a la vez: ${activas.map((f) => `#${f.id} ${f.name} [${f.status}]`).join(', ')}.`,
    );
  } else if (activas.length === 1) {
    activa = activas[0];
    ok(`Feature activa: #${activa.id} ${activa.name} [${activa.status}].`);
    if (activa.status === 'red') {
      enRed = true;
      redModo = activa.red_modo ?? 'nuevo';
      if (!RED_MODOS.has(redModo)) {
        addErr(
          `Feature #${activa.id} ${activa.name}: 'red_modo' invalido ("${redModo}"). Validos: ` +
            `${[...RED_MODOS].join(', ')}.`,
        );
        redModo = 'nuevo';
      }
      for (const c of activa.tdd_contract ?? []) {
        if (c.nivel === 'A' && c.archivo) archivosContrato.add(normalizarRel(c.archivo));
      }
      addInfo(
        `#${activa.id} ${activa.name} esta en 'red' (modo ${redModo}): la bateria espera la APROBACION ` +
          'del usuario antes de implementar. No lances la fase GREEN sin su "go" explicito.',
      );
      if (redModo === 'nuevo') {
        addInfo(
          'Fase RED (nuevo): typecheck, lint y pruebas toleran fallos SOLO en los archivos del ' +
            `tdd_contract: ${[...archivosContrato].join(', ') || '(ninguno declarado)'}.`,
        );
      }
    }
  } else {
    addWarn('Sin feature activa. Selecciona la siguiente pending para trabajar.', false);
  }

  // =========================================================================
  // CHECK 3b - Bandera needs_design
  //   La decision de disenar NO es un juicio en tiempo de ejecucion: es una
  //   bandera que se escribe al registrar la feature. La tabla de disparadores
  //   vive SOLO en .claude/agents/planner.md.
  // =========================================================================
  step('CHECK 3b - Bandera needs_design');
  let sinClasificar = 0;
  for (const f of features) {
    if (typeof f.needs_design !== 'boolean') {
      addWarn(
        `Feature #${f.id} ${f.name}: sin bandera 'needs_design'. Clasificala con la tabla de ` +
          'disparadores de .claude/agents/planner.md (unica fuente de verdad) antes de arrancarla.',
      );
      sinClasificar++;
      continue;
    }
    if (f.needs_design === true) {
      if (!f.needs_design_motivo || !/D\d+/.test(f.needs_design_motivo)) {
        addErr(
          `Feature #${f.id} ${f.name}: 'needs_design: true' sin 'needs_design_motivo' que cite el ` +
            'disparador (p. ej. "D3 - ..."). Sin la cita no se puede auditar la decision.',
        );
      }
      if (f.status !== 'pending' && f.status !== 'blocked') {
        const diseno = `progress/design_${f.name}.md`;
        if (!existsSync(join(ROOT, diseno))) {
          if (f.design_waived_motivo) {
            addWarn(
              `Feature #${f.id} ${f.name}: salio de 'pending' sin ${diseno}, con dispensa declarada ` +
                `("${f.design_waived_motivo}").`,
            );
          } else {
            addErr(
              `Feature #${f.id} ${f.name}: 'needs_design: true' y estado '${f.status}', pero no existe ` +
                `${diseno} ni un 'design_waived_motivo' autorizado.`,
            );
          }
        }
      }
    }
  }
  if (sinClasificar === 0) ok('Todas las features estan clasificadas con needs_design.');

  // =========================================================================
  // CHECK 3c - Trazabilidad ejecutable criterio <-> test
  //   No basta declarar que existe un test: se busca el texto EXACTO del it()
  //   en el archivo declarado. Un contrato que nadie comprueba se desincroniza.
  //   Aplica desde `red`: la fase RED termina con la bateria y el contrato en disco.
  // =========================================================================
  step('CHECK 3c - Trazabilidad criterio <-> test');
  let criteriosA = 0;
  let criteriosB = 0;
  let criteriosPend = 0;
  for (const f of features) {
    if (!ESTADOS_CON_CONTRATO.has(f.status)) continue;
    const criterios = Array.isArray(f.acceptance) ? f.acceptance : [];
    const contrato = Array.isArray(f.tdd_contract) ? f.tdd_contract : null;
    const esTdd = f.tdd === true;

    if (!contrato) {
      const msg =
        `Feature #${f.id} ${f.name} [${f.status}]: sin 'tdd_contract'. Cada criterio de acceptance debe ` +
        'declarar el it() que lo prueba (o su nivel B / pendiente).';
      esTdd ? addErr(msg) : addWarn(msg);
      continue;
    }

    for (let i = 0; i < criterios.length; i++) {
      const entrada = contrato.find((c) => c.criterio === i + 1);
      if (!entrada) {
        const msg =
          `Feature #${f.id} ${f.name}: el criterio ${i + 1} no tiene entrada en 'tdd_contract'. ` +
          `Criterio: "${criterios[i].slice(0, 70)}..."`;
        esTdd ? addErr(msg) : addWarn(msg);
        continue;
      }
      if (entrada.nivel === 'A') {
        criteriosA++;
        if (!entrada.test || !entrada.archivo) {
          addErr(
            `Feature #${f.id} ${f.name}, criterio ${i + 1}: nivel A sin 'test' o 'archivo' declarado.`,
          );
          continue;
        }
        const ruta = join(ROOT, entrada.archivo);
        if (!existsSync(ruta)) {
          addErr(
            `Feature #${f.id} ${f.name}, criterio ${i + 1}: el archivo declarado no existe ` +
              `(${entrada.archivo}).`,
          );
          continue;
        }
        if (!leerAbs(ruta).includes(entrada.test)) {
          addErr(
            `Feature #${f.id} ${f.name}, criterio ${i + 1}: el test declarado NO existe en ` +
              `${entrada.archivo} -> "${entrada.test}". El contrato quedo desincronizado del codigo: ` +
              'renombraron el it() o el test se borro.',
          );
        }
      } else if (entrada.nivel === 'B') {
        criteriosB++;
      } else {
        criteriosPend++;
        const msg =
          `Feature #${f.id} ${f.name}, criterio ${i + 1}: sin cobertura ('${entrada.nivel}')` +
          `${entrada.nota ? ` - ${entrada.nota}` : ''}`;
        esTdd ? addErr(msg) : addWarn(msg);
      }
    }
  }
  ok(
    `Criterios con contrato: ${criteriosA} en Nivel A (verificados en disco), ${criteriosB} en Nivel B, ` +
      `${criteriosPend} sin cobertura.`,
  );

  // =========================================================================
  // CHECK 3d - Evidencia RED (features con tdd: true, desde `red`)
  //   Un test escrito DESPUES de que el codigo ya pasa no demuestra nada: pudo
  //   nacer verde por accidente. La evidencia de que fallo primero es la unica
  //   prueba de que el test prueba algo. Ademas de existir, la seccion tiene que
  //   ser CREIBLE: mencionar los archivos de la bateria y contener un fallo real
  //   de `bun test` o del compilador. Una seccion vacia o pegada de otra feature
  //   no pasa. En modo `caracterizacion` debe describir la mutacion aplicada.
  //   Los marcadores reconocen la salida de `bun test` (`(fail)`, `N fail`,
  //   `error: Cannot find module`) y tambien la de Jest, para no invalidar
  //   evidencia escrita antes de la migracion.
  // =========================================================================
  step('CHECK 3d - Evidencia RED');
  const MARCADOR_FALLO =
    /(\(fail\)|^\s*[1-9]\d* fail\b|✕|●|\bFAIL\b|Tests:\s+\d+\s+failed|error TS\d+|Cannot find|is not a function|does not exist on type|Expected|Received)/m;
  const seccionEvidencia = (md) => {
    const lineas = md.split(/\r?\n/);
    const i = lineas.findIndex((ln) => /^#{1,6}\s.*Evidencia RED/i.test(ln));
    if (i === -1) return /Evidencia RED/i.test(md) ? md : null;
    const nivel = lineas[i].match(/^#+/)[0].length;
    let j = i + 1;
    while (j < lineas.length && !new RegExp(`^#{1,${nivel}}\\s`).test(lineas[j])) j++;
    return lineas.slice(i, j).join('\n');
  };
  let revisadas = 0;
  for (const f of features) {
    if (f.tdd !== true) continue;
    if (!ESTADOS_CON_CONTRATO.has(f.status)) continue;
    revisadas++;
    const impl = `progress/impl_${f.name}.md`;
    if (!existsSync(join(ROOT, impl))) {
      addErr(`Feature #${f.id} ${f.name} [${f.status}]: falta ${impl} con su evidencia RED.`);
      continue;
    }
    const seccion = seccionEvidencia(leer(impl));
    if (!seccion) {
      addErr(
        `Feature #${f.id} ${f.name}: ${impl} no contiene una seccion "Evidencia RED" con la salida de ` +
          'bun test fallando ANTES de implementar. Sin ella no se puede distinguir TDD de un test escrito al final.',
      );
      continue;
    }
    if (!MARCADOR_FALLO.test(seccion)) {
      addErr(
        `Feature #${f.id} ${f.name}: la seccion "Evidencia RED" de ${impl} no contiene ningun fallo ` +
          'reconocible de bun test ni del compilador ((fail), "N fail", error TSxxxx...). Pega la salida literal.',
      );
    }
    const archivosA = (f.tdd_contract ?? []).filter((c) => c.nivel === 'A' && c.archivo);
    const noMencionados = archivosA
      .map((c) => basename(normalizarRel(c.archivo)))
      .filter((b, idx, arr) => arr.indexOf(b) === idx)
      .filter((b) => !seccion.includes(b));
    if (noMencionados.length > 0) {
      addErr(
        `Feature #${f.id} ${f.name}: la "Evidencia RED" de ${impl} no menciona ${noMencionados.join(', ')}. ` +
          'Cada archivo de la bateria (nivel A del tdd_contract) debe aparecer fallando en la salida pegada.',
      );
    }
    const modo = f.red_modo ?? 'nuevo';
    if (modo === 'caracterizacion' && !/mutaci/i.test(seccion)) {
      addErr(
        `Feature #${f.id} ${f.name}: red_modo 'caracterizacion' exige que la "Evidencia RED" describa la ` +
          'MUTACION aplicada al codigo (que se rompio, que test fallo, que se restauro).',
      );
    }
  }
  ok(
    revisadas === 0
      ? 'Sin features tdd:true con contrato (nada que exigir).'
      : `${revisadas} feature(s) tdd:true revisada(s).`,
  );

  // =========================================================================
  // CHECK 3e - TDD obligatorio
  //   Toda feature nace con tdd: true. La unica excepcion es la lista explicita
  //   rules.tdd_exentas_legacy (features cerradas antes de que existiera el
  //   ciclo TDD), cada una con su motivo. Una bandera `tdd: false` suelta era una
  //   salida de emergencia silenciosa; ahora la exencion se declara y se audita.
  // =========================================================================
  step('CHECK 3e - TDD obligatorio');
  const exentas = new Map();
  for (const e of backlog.rules?.tdd_exentas_legacy ?? []) {
    if (typeof e?.id === 'number' && typeof e?.motivo === 'string' && e.motivo.trim() !== '') {
      exentas.set(e.id, e.motivo);
    } else {
      addErr(
        `rules.tdd_exentas_legacy tiene una entrada invalida (se esperaba { id, motivo }): ${JSON.stringify(e)}`,
      );
    }
  }
  let sinTdd = 0;
  for (const f of features) {
    if (exentas.has(f.id)) {
      if (f.tdd === true) {
        addWarn(
          `Feature #${f.id} ${f.name}: esta en tdd_exentas_legacy pero ya es tdd:true. Quita la exencion.`,
        );
      }
      continue;
    }
    if (f.tdd !== true) {
      sinTdd++;
      addErr(
        `Feature #${f.id} ${f.name} [${f.status}]: 'tdd' no es true. Toda feature nace con tdd:true; si ` +
          'es legacy, registrala en rules.tdd_exentas_legacy con su motivo.',
      );
    }
  }
  if (sinTdd === 0) {
    ok(`Todas las features son tdd:true (exentas legacy declaradas: ${exentas.size}).`);
  }
}

// ===========================================================================
// CHECK 4 - Higiene del codigo y de las pruebas
//   Produccion: sin console.log/debug (el logger es Winston). TODO/FIXME se
//   listan como informativos, y solo como MARCADOR al inicio de un comentario
//   (`// TODO:`, `* FIXME`): este repo escribe en espanol con mayusculas de
//   enfasis ("Se valida TODO al arrancar"), y buscar la palabra suelta
//   reportaba pendientes que no existen. Un aviso que siempre miente se aprende
//   a ignorar, y entonces tampoco se lee el verdadero. Medido el 2026-10-06.
//   Pruebas: `.only(` es ERROR siempre -- reduce la bateria a un test y deja el
//   gate en verde con el resto sin correr. Tests deshabilitados (`xit`,
//   `it.skip(`) son deuda: esconden un rojo.
// ===========================================================================
step('CHECK 4 - Higiene de src/ y test/');
const archivosProd = [];
const archivosPrueba = [];
const recorrer = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) recorrer(p);
    else if (e.name.endsWith('.spec.ts') || e.name.endsWith('.e2e-spec.ts')) archivosPrueba.push(p);
    else if (e.name.endsWith('.ts')) archivosProd.push(p);
  }
};
if (existsSync(join(ROOT, 'src'))) recorrer(join(ROOT, 'src'));
if (existsSync(join(ROOT, 'test'))) recorrer(join(ROOT, 'test'));
let sucios = 0;
const pendientes = [];
for (const p of archivosProd) {
  const rel = relPosix(p);
  leerAbs(p)
    .split(/\r?\n/)
    .forEach((ln, i) => {
      if (/console\.(log|debug)\s*\(/.test(ln)) {
        addWarn(
          `${rel}:${i + 1} - console.log/debug en codigo de produccion (usar el logger de Winston).`,
        );
        sucios++;
      }
      if (/(\/\/|\/\*|^\s*\*)\s*(TODO|FIXME)\b/.test(ln)) pendientes.push(`${rel}:${i + 1}`);
    });
}
let enfocados = 0;
let deshabilitados = 0;
for (const p of archivosPrueba) {
  const rel = relPosix(p);
  leerAbs(p)
    .split(/\r?\n/)
    .forEach((ln, i) => {
      if (/\b(it|test|describe)\.only\s*\(/.test(ln)) {
        addErr(
          `${rel}:${i + 1} - '.only(' en una prueba: la bateria completa deja de correr y el verde miente.`,
        );
        enfocados++;
      }
      if (/\b(xit|xtest|xdescribe)\s*\(|\b(it|test|describe)\.skip\s*\(/.test(ln)) {
        addWarn(
          `${rel}:${i + 1} - prueba deshabilitada (skip/x*): esconde un rojo. Habilitala o borrala con motivo.`,
        );
        deshabilitados++;
      }
    });
}
if (pendientes.length > 0) {
  addInfo(
    `TODO/FIXME en src/ (${pendientes.length}): ${pendientes.join(', ')}. Deben citar su contexto.`,
  );
}
if (sucios === 0)
  ok(`${archivosProd.length} archivo(s) .ts de produccion sin codigo de depuracion.`);
if (enfocados === 0 && deshabilitados === 0) {
  ok(`${archivosPrueba.length} archivo(s) de prueba sin .only ni tests deshabilitados.`);
}

// ===========================================================================
// CHECK 4b - Arquitectura por capas
//   La regla de DEPENDENCIA (que capa puede importar a cual) la hace cumplir el
//   lint (eslint.config.mjs, seccion 3) dentro del CHECK 5c. Pero esa regla
//   solo aplica a archivos que viven DENTRO de una carpeta de capa: un
//   `src/products/products.service.ts` suelto no esta en ninguna, y por lo tanto
//   ninguna restriccion lo alcanza. Este check cierra ese hueco: todo .ts de una
//   feature vive en una capa, o es su modulo (la raiz de composicion).
//
//   Fuera de las features: `src/common/` (lo transversal, con su propio orden) y
//   `src/config/` quedan exentos; en la raiz de `src/` solo viven los archivos
//   de arranque.
// ===========================================================================
step('CHECK 4b - Arquitectura por capas (src/<feature>/<capa>/)');
const CAPAS = new Set(['domain', 'application', 'infrastructure', 'presentation']);
const CARPETAS_TRANSVERSALES = new Set(['common', 'config']);
const ARCHIVOS_DE_ARRANQUE = new Set(['main.ts', 'app.module.ts', 'app.setup.ts']);
{
  const dirSrc = join(ROOT, 'src');
  let features = 0;
  let fueraDeCapa = 0;
  if (existsSync(dirSrc)) {
    for (const e of readdirSync(dirSrc, { withFileTypes: true })) {
      if (e.isFile()) {
        if (e.name.endsWith('.ts') && !ARCHIVOS_DE_ARRANQUE.has(e.name)) {
          addErr(
            `src/${e.name}: en la raiz de src/ solo viven ${[...ARCHIVOS_DE_ARRANQUE].join(', ')}. ` +
              'El codigo de una feature va en src/<feature>/<capa>/; lo transversal, en src/common/.',
          );
          fueraDeCapa++;
        }
        continue;
      }
      if (!e.isDirectory() || CARPETAS_TRANSVERSALES.has(e.name)) continue;
      features++;
      const feature = e.name;
      for (const hijo of readdirSync(join(dirSrc, feature), { withFileTypes: true })) {
        if (hijo.isDirectory()) {
          if (!CAPAS.has(hijo.name)) {
            addErr(
              `src/${feature}/${hijo.name}/: carpeta fuera de las capas permitidas ` +
                `(${[...CAPAS].join(', ')}). Ningun import de ahi estaria cubierto por la regla de ` +
                'dependencia del lint.',
            );
            fueraDeCapa++;
          }
        } else if (hijo.name.endsWith('.ts') && hijo.name !== `${feature}.module.ts`) {
          addErr(
            `src/${feature}/${hijo.name}: archivo fuera de capa. Junto a las capas solo vive ` +
              `${feature}.module.ts (la raiz de composicion); lo demas va en domain/, application/, ` +
              'infrastructure/ o presentation/.',
          );
          fueraDeCapa++;
        }
      }
    }
  }
  if (fueraDeCapa === 0) {
    ok(`${features} feature(s) con todo su codigo dentro de una capa (o en su *.module.ts).`);
  }
}

// ===========================================================================
// Helpers de la fase RED para los checks 5b, 5c y 6
//   Un fallo "tolerado" es el que ocurre en un archivo del tdd_contract de la
//   feature activa mientras esta en `red` modo `nuevo`. Todo lo demas es error.
// ===========================================================================
const toleradoEnRed = (relArchivo) =>
  enRed && redModo === 'nuevo' && archivosContrato.has(normalizarRel(relArchivo));
const enRedNuevo = () => enRed && redModo === 'nuevo';

// ===========================================================================
// CHECK 5, 5b, 5c y 6 - Build, typecheck, lint, pruebas y cobertura
// ===========================================================================
if (SOLO_ESTRUCTURA) {
  addWarn(
    'Modo --estructura: build, typecheck, lint, pruebas y cobertura NO se ejecutaron. El Nivel A quedo ' +
      'INCOMPLETO; no cierres una feature con esta corrida.',
    false,
  );
} else if (typeof Bun === 'undefined') {
  addWarn(
    'Sin Bun (ver CHECK 2): build, typecheck, lint, pruebas y cobertura NO se ejecutaron.',
    false,
  );
} else if (!existsSync(join(ROOT, 'node_modules'))) {
  addErr(
    'No existe node_modules: build, lint y pruebas no pueden correr. Ejecuta `bun install --frozen-lockfile` antes del gate. ' +
      'No es un fallo de codigo, es entorno sin instalar.',
  );
} else {
  // -------------------------------------------------------------------------
  // CHECK 5 - Build con el transpilador de BUN, el mismo que ejecuta la
  // aplicacion. `tsc` (CHECK 5b) verifica tipos con SU resolucion de modulos;
  // este paso confirma que Bun acepta todo el codigo de produccion y resuelve
  // cada import desde main.ts. La salida va a coverage/harness/ y NO se
  // despliega: la imagen ejecuta src/ directamente. Debe pasar incluso en fase
  // RED, porque los specs no forman parte del grafo de main.ts.
  // -------------------------------------------------------------------------
  step('CHECK 5 - Compilacion (bun build src/main.ts)');
  {
    const salidaBuild = join(ROOT, 'coverage', 'harness', 'build');
    rmSync(salidaBuild, { recursive: true, force: true });
    const r = correr(
      `${BUN} build src/main.ts --target=bun --packages=external --outdir="${salidaBuild}"`,
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    if (r.status === 0) ok('Build correcto: Bun transpila y resuelve todo el grafo de main.ts.');
    else addErr('El build fallo. Resuelve los errores de compilacion antes de avanzar.');
  }

  // -------------------------------------------------------------------------
  // CHECK 5b - Typecheck de TODO el codigo, specs y e2e incluidos. Bun transpila
  // SIN verificar tipos, asi que esta es la unica puerta de tipos del repo: sin
  // ella, un e2e con un error de tipos solo se descubre al correr el Nivel B.
  // En fase RED (nuevo) los errores dentro de los archivos del contrato SON el
  // rojo ("si el test no compila porque el metodo no existe, ese fallo es el rojo").
  // -------------------------------------------------------------------------
  step('CHECK 5b - Typecheck (tsc --noEmit: tsconfig.json + test/tsconfig.json)');
  const parsearTsc = (salida) => {
    const porArchivo = new Map();
    for (const ln of salida.split(/\r?\n/)) {
      const m = ln.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/);
      if (!m) continue;
      const rel = normalizarRel(m[1]);
      if (!porArchivo.has(rel)) porArchivo.set(rel, []);
      porArchivo.get(rel).push(`${rel}:${m[2]} ${m[4]} ${m[5]}`);
    }
    return porArchivo;
  };
  let tscFallos = 0;
  for (const proyecto of ['tsconfig.json', 'test/tsconfig.json']) {
    const r = correr(
      `${BUN} node_modules/typescript/bin/tsc --noEmit --pretty false -p ${proyecto}`,
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    if (r.status === 0) continue;
    const porArchivo = parsearTsc(r.stdout);
    if (porArchivo.size === 0) {
      addErr(
        `tsc -p ${proyecto} fallo sin errores parseables (exit ${r.status}). Correlo a mano para ver el detalle.`,
      );
      tscFallos++;
      continue;
    }
    for (const [rel, errs] of porArchivo) {
      if (toleradoEnRed(rel)) {
        addInfo(
          `Fase RED: ${errs.length} error(es) de tipos en ${rel} (tolerado: es parte de la bateria en rojo).`,
        );
      } else {
        tscFallos++;
        addErr(`Typecheck (${proyecto}): ${errs.length} error(es) en ${rel}. Primero: ${errs[0]}`);
      }
    }
  }
  if (tscFallos === 0) ok('Typecheck sin errores fuera de la fase RED.');

  // -------------------------------------------------------------------------
  // CHECK 5c - Lint con --max-warnings=0 y SIN --fix: el gate verifica, no
  // modifica. Las reglas viven en eslint.config.mjs (strictTypeChecked,
  // stylisticTypeChecked, eslint-plugin-jest, prettier).
  // -------------------------------------------------------------------------
  step('CHECK 5c - Lint (eslint . --max-warnings=0)');
  {
    const r = correr(`${BUN} node_modules/eslint/bin/eslint.js . --max-warnings=0 --format json`, {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let resultados;
    try {
      const inicio = r.stdout.indexOf('[');
      resultados = JSON.parse(r.stdout.slice(inicio));
    } catch {
      resultados = null;
    }
    if (!Array.isArray(resultados)) {
      addErr(
        `eslint no devolvio un reporte JSON parseable (exit ${r.status}). Correlo a mano: bun run lint:check`,
      );
    } else {
      let lintFallos = 0;
      let lintTolerados = 0;
      const detalle = [];
      for (const res of resultados) {
        const problemas = res.errorCount + res.warningCount;
        if (problemas === 0) continue;
        const rel = relPosix(res.filePath);
        if (toleradoEnRed(rel)) {
          lintTolerados += problemas;
          continue;
        }
        lintFallos += problemas;
        for (const m of res.messages.slice(0, 5)) {
          detalle.push(`  ${rel}:${m.line}:${m.column} ${m.ruleId ?? 'parse'} - ${m.message}`);
        }
      }
      if (lintTolerados > 0) {
        addInfo(
          `Fase RED: ${lintTolerados} hallazgo(s) de lint en archivos de la bateria (tolerados).`,
        );
      }
      if (lintFallos > 0) {
        addErr(
          `Lint: ${lintFallos} hallazgo(s) (errores + advertencias, --max-warnings=0). Corre \`bun run lint\` ` +
            `para autocorregir lo corregible y revisa el resto:\n${detalle.slice(0, 30).join('\n')}` +
            `${detalle.length > 30 ? `\n  ... y ${detalle.length - 30} mas` : ''}`,
        );
      } else {
        ok(`Lint limpio en ${resultados.length} archivo(s) (0 errores, 0 advertencias).`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // CHECK 5d - Regla de dependencia entre capas: AUTOPRUEBA.
  //   El CHECK 5c dice "nadie viola la regla"; no dice "la regla existe". Si
  //   alguien borra un bloque de eslint.config.mjs, escribe mal un glob
  //   (`src/**/domain` vs `src/*/domain`) o un bloque posterior la apaga, el lint
  //   sigue en verde y la arquitectura queda sin guardia — falla en silencio.
  //   Aqui se toma la regla REAL que ESLint calcula para un archivo de cada capa
  //   y se ejercita sobre imports conocidos: los prohibidos deben fallar y los
  //   permitidos no. Es la prueba negativa del 2026-10-06 (docs/verifications.md
  //   seccion 5), convertida en permanente. Sin informacion de tipos: solo esa
  //   regla, sobre codigo virtual que nunca toca el disco.
  // -------------------------------------------------------------------------
  step('CHECK 5d - Regla de dependencia entre capas (autoprueba)');
  {
    // [archivo virtual, codigo, debe reportarse]
    const CASOS_DE_CAPA = [
      ['src/zz/domain/x.ts', "import { Injectable } from '@nestjs/common';", true],
      ['src/zz/domain/x.ts', "import { Repository } from 'typeorm';", true],
      ['src/zz/domain/x.ts', "import { y } from '../application/y';", true],
      ['src/zz/domain/x.ts', "import { y } from '../../common/logger/logger.tokens';", true],
      [
        'src/zz/domain/x.ts',
        "import { DomainError } from '../../common/domain/domain-error';",
        false,
      ],
      ['src/zz/application/x.ts', "import { NotFoundException } from '@nestjs/common';", true],
      ['src/zz/application/x.ts', "import { y } from '../infrastructure/y';", true],
      ['src/zz/application/x.ts', "import { z } from 'zod';", true],
      ['src/zz/application/x.ts', "import { Inject, Injectable } from '@nestjs/common';", false],
      ['src/zz/application/x.ts', "import { y } from '../domain/y';", false],
      ['src/zz/presentation/x.ts', "import { DataSource } from 'typeorm';", true],
      ['src/zz/presentation/x.ts', "import { y } from '../infrastructure/y';", true],
      ['src/zz/presentation/x.ts', "import { y } from '../application/y';", false],
      ['src/zz/infrastructure/x.ts', "import { y } from '../presentation/y';", true],
      ['src/zz/infrastructure/x.ts', "import { Repository } from 'typeorm';", false],
    ];
    try {
      const { ESLint } = await import('eslint');
      const { default: tseslint } = await import('typescript-eslint');
      const real = new ESLint({ cwd: ROOT });
      const fallos = [];
      for (const [archivo, codigo, debeReportarse] of CASOS_DE_CAPA) {
        const abs = join(ROOT, archivo);
        const regla = (await real.calculateConfigForFile(abs))?.rules?.['no-restricted-imports'];
        const severidad = Array.isArray(regla) ? regla[0] : regla;
        if (severidad !== 2 && severidad !== 'error') {
          fallos.push(
            `${archivo}: eslint.config.mjs ya no aplica no-restricted-imports como error a esta capa.`,
          );
          continue;
        }
        const aislado = new ESLint({
          cwd: ROOT,
          overrideConfigFile: true,
          overrideConfig: [
            {
              files: ['**/*.ts'],
              languageOptions: { parser: tseslint.parser },
              rules: { 'no-restricted-imports': regla },
            },
          ],
        });
        const [resultado] = await aislado.lintText(codigo, { filePath: abs });
        const reportado = (resultado?.messages ?? []).some(
          (m) => m.ruleId === 'no-restricted-imports',
        );
        if (reportado !== debeReportarse) {
          fallos.push(
            `${archivo}: \`${codigo}\` ${debeReportarse ? 'DEBIA reportarse y paso' : 'debia permitirse y se reporto'}.`,
          );
        }
      }
      if (fallos.length > 0) {
        addErr(
          `La regla de dependencia entre capas no hace lo que promete (${fallos.length} caso(s)). ` +
            `Revisa la seccion 3 de eslint.config.mjs:\n  ${fallos.join('\n  ')}`,
        );
      } else {
        ok(
          `Regla de dependencia verificada: ${CASOS_DE_CAPA.length} casos (prohibidos fallan, permitidos pasan).`,
        );
      }
    } catch (e) {
      addErr(`No se pudo ejecutar la autoprueba de la regla de dependencia: ${e.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // CHECK 6 - Pruebas unitarias con `bun test`, leidas del reporte JUnit para
  // distinguir DONDE fallo cada prueba. Fuera de la fase RED todo debe pasar. En
  // RED (nuevo): los unicos fallos permitidos estan en los archivos del
  // contrato, y tiene que haber al menos uno (una bateria verde en RED no es
  // TDD). En RED (caracterizacion): todo pasa y el rojo esta en la evidencia.
  //
  // ⚠️ El JUnit de Bun NO registra un spec que no carga (un import que no
  // existe, un error de sintaxis): el archivo desaparece del reporte, que hasta
  // dice failures="0". Medido el 2026-10-06. Por eso el gate compara los specs
  // que EXISTEN en disco contra los que aparecen en el reporte: un spec ausente
  // es un spec roto. Sin esta comparacion, el rojo mas comun de TDD ("el modulo
  // todavia no existe") y un spec roto por accidente pasarian en silencio.
  //
  // `--no-env-file`: Bun carga `.env` solo, y las pruebas unitarias no deben
  // depender del entorno de la maquina de quien las corre.
  // -------------------------------------------------------------------------
  step('CHECK 6 - Pruebas unitarias (bun test --coverage)');
  const dirCobertura = join(ROOT, 'coverage');
  const dirHarness = join(dirCobertura, 'harness');
  const junit = join(dirHarness, 'junit.xml');
  rmSync(join(dirCobertura, 'lcov.info'), { force: true });
  rmSync(junit, { force: true });
  mkdirSync(dirHarness, { recursive: true });
  {
    const r = correr(
      `${BUN} test --no-env-file src --coverage --coverage-reporter=lcov --coverage-dir=coverage ` +
        `--reporter=junit --reporter-outfile="${junit}"`,
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const xml = existsSync(junit) ? leerAbs(junit) : null;
    if (!xml) {
      addErr(
        `bun test no dejo su reporte JUnit en ${relPosix(junit)} (exit ${r.status}). Correlo a mano: bun test src`,
      );
    } else {
      const ENTIDADES = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&', '#10': ' ' };
      const desescapar = (s) => s.replace(/&(quot|apos|lt|gt|amp|#10);/g, (_, e) => ENTIDADES[e]);
      const atributo = (attrs, nombre) =>
        desescapar(new RegExp(`\\b${nombre}="([^"]*)"`).exec(attrs)?.[1] ?? '');

      const fallosFuera = [];
      const fallosDentro = [];
      const enReporte = new Set();
      let total = 0;
      for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
        total++;
        const rel = normalizarRel(atributo(m[1], 'file'));
        enReporte.add(rel);
        if (!/<(failure|error)\b/.test(m[2] ?? '')) continue;
        const destino = toleradoEnRed(rel) ? fallosDentro : fallosFuera;
        destino.push(`${rel} -> "${atributo(m[1], 'name')}"`);
      }

      // Specs que existen y no aparecen: no cargaron (o no declaran ninguna prueba).
      const specsUnitarios = archivosPrueba
        .map(relPosix)
        .filter((rel) => rel.startsWith('src/') && rel.endsWith('.spec.ts'));
      for (const rel of specsUnitarios.filter((s) => !enReporte.has(s))) {
        (toleradoEnRed(rel) ? fallosDentro : fallosFuera).push(
          `${rel} (no aparece en el reporte: no cargo -error de compilacion o de import- o no declara pruebas)`,
        );
      }
      const fallidos = fallosFuera.length + fallosDentro.length;

      if (fallosFuera.length > 0) {
        addErr(
          `Pruebas en rojo fuera de la fase RED (${fallosFuera.length}):\n  ${fallosFuera.slice(0, 20).join('\n  ')}` +
            `${fallosFuera.length > 20 ? `\n  ... y ${fallosFuera.length - 20} mas` : ''}`,
        );
      }
      if (r.status !== 0 && fallidos === 0) {
        addErr(
          `bun test salio con codigo ${r.status} sin ningun fallo atribuible a un archivo. Correlo a mano ` +
            '(bun test src) para ver el error: el reporte no basta para saber que paso.',
        );
      }
      if (enRedNuevo()) {
        if (fallidos === 0) {
          addErr(
            `Feature #${activa.id} ${activa.name} esta en 'red' (modo nuevo) pero TODA la bateria pasa. O el test ` +
              'no prueba lo que crees, o el comportamiento ya existia: corrige el test, o declara ' +
              '"red_modo": "caracterizacion" con la evidencia por mutacion en progress/impl_<name>.md.',
          );
        } else if (fallosDentro.length > 0) {
          ok(
            `Fase RED: ${fallosDentro.length} fallo(s) esperado(s) dentro de la bateria:\n  ${fallosDentro.join('\n  ')}`,
          );
        }
      } else if (fallosFuera.length === 0 && r.status === 0) {
        ok(
          `Pruebas en verde: ${total}/${total} tests en ${enReporte.size} archivo(s); ` +
            `${specsUnitarios.length} spec(s) en disco, todos cargaron.`,
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // CHECK 6b - Cobertura minima (rules.cobertura_minima en feature_list.json,
  // documentada en docs/verifications.md seccion 4). Es un trinquete: solo sube.
  // En fase RED (nuevo) no se evalua: los tests rojos distorsionan la medida.
  //
  // Bun mide DOS metricas: lineas y funciones (no ramas ni sentencias). Se
  // calculan aqui desde coverage/lcov.info, contando SOLO los archivos de src/:
  // el reporte puede traer archivos ajenos que se cargaron en el proceso (una
  // extension del editor que se inyecta, por ejemplo — medido el 2026-10-06).
  // -------------------------------------------------------------------------
  step('CHECK 6b - Cobertura minima');
  const lcov = join(dirCobertura, 'lcov.info');
  const minimos = backlog?.rules?.cobertura_minima;
  const METRICAS = ['lineas', 'funciones'];
  // Fuera de la medicion, igual que en el CHECK 6c: el arranque y la raiz de
  // composicion se prueban levantando la aplicacion (Nivel B).
  const fueraDeCobertura = (rel) =>
    rel.endsWith('.spec.ts') ||
    rel.endsWith('.module.ts') ||
    rel === 'src/main.ts' ||
    rel === 'src/app.setup.ts';
  const cubiertos = new Set();
  if (!existsSync(lcov)) {
    addErr('bun test no genero coverage/lcov.info: no se puede evaluar la cobertura.');
  } else {
    const suma = { LF: 0, LH: 0, FNF: 0, FNH: 0 };
    for (const registro of leerAbs(lcov).split('end_of_record')) {
      const sf = /^SF:(.+)$/m.exec(registro)?.[1]?.trim();
      if (!sf) continue;
      const rel = /^([a-zA-Z]:)?[\\/]/.test(sf) ? relPosix(sf) : normalizarRel(sf);
      if (!rel.startsWith('src/') || fueraDeCobertura(rel)) continue;
      cubiertos.add(rel);
      for (const k of Object.keys(suma)) {
        suma[k] += Number(new RegExp(`^${k}:(\\d+)$`, 'm').exec(registro)?.[1] ?? 0);
      }
    }
    const pct = (hit, found) => (found === 0 ? 100 : Math.round((hit / found) * 10000) / 100);
    const medida = { lineas: pct(suma.LH, suma.LF), funciones: pct(suma.FNH, suma.FNF) };
    const texto = METRICAS.map((k) => `${k} ${medida[k]}%`).join(', ');
    if (!minimos || typeof minimos !== 'object') {
      addInfo(
        `Cobertura medida: ${texto}. Sin rules.cobertura_minima en feature_list.json: registrala (seccion 4 de docs/verifications.md).`,
      );
    } else if (enRedNuevo()) {
      addInfo(`Fase RED: cobertura no evaluada (${texto}); se exige al pasar a green.`);
    } else {
      const bajo = [];
      const holgura = [];
      for (const k of METRICAS) {
        if (typeof minimos[k] !== 'number') {
          addErr(
            `rules.cobertura_minima.${k} no esta registrado: el piso de ${k} no se puede evaluar.`,
          );
          continue;
        }
        if (medida[k] < minimos[k]) bajo.push(`${k} ${medida[k]}% < ${minimos[k]}%`);
        else if (medida[k] - minimos[k] >= 5)
          holgura.push(`${k} ${medida[k]}% (piso ${minimos[k]}%)`);
      }
      if (bajo.length > 0) {
        addErr(
          `Cobertura por debajo del minimo: ${bajo.join(', ')}. Escribe primero el test del codigo que agregaste.`,
        );
      } else {
        ok(`Cobertura sobre el minimo: ${texto} (${cubiertos.size} archivo(s) medido(s)).`);
        if (holgura.length > 0) {
          addInfo(
            `Cobertura con holgura >= 5 puntos en ${holgura.join(', ')}: sube el piso (trinquete) en feature_list.json y docs/verifications.md seccion 4.`,
          );
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // CHECK 6c - Ningun archivo de produccion sin pruebas.
  //   Bun solo mide cobertura de los archivos que algun test CARGA. Jest contaba
  //   con 0% un archivo que nadie probaba; Bun lo vuelve INVISIBLE, y un
  //   adaptador nuevo sin una sola prueba no bajaria el porcentaje ni un punto.
  //   Este check devuelve esa garantia: todo archivo de produccion con codigo
  //   ejecutable aparece en el reporte de cobertura. Los archivos que solo
  //   declaran tipos (interfaces, `Mocked<T>`) se reconocen con el transpilador
  //   de Bun —su salida es vacia— y quedan fuera: no hay nada que ejecutar.
  //   No se evalua en RED (nuevo), por la misma razon que el 6b.
  // -------------------------------------------------------------------------
  step('CHECK 6c - Todo archivo de produccion lo carga alguna prueba');
  if (!existsSync(lcov)) {
    addErr('Sin coverage/lcov.info no se puede saber que archivos cargaron las pruebas.');
  } else if (enRedNuevo()) {
    addInfo('Fase RED: el CHECK 6c no se evalua; se exige al pasar a green.');
  } else {
    const transpilador = new Bun.Transpiler({ loader: 'ts' });
    const tieneCodigo = (abs) => {
      try {
        return transpilador.transformSync(leerAbs(abs)).trim() !== '';
      } catch {
        return true; // Si no se pudo transpilar aislado, se trata como codigo.
      }
    };
    const sinPrueba = archivosProd
      .map((abs) => ({ abs, rel: relPosix(abs) }))
      .filter(({ rel }) => rel.startsWith('src/') && !fueraDeCobertura(rel))
      .filter(({ rel }) => !cubiertos.has(rel))
      .filter(({ abs }) => tieneCodigo(abs))
      .map(({ rel }) => rel);
    if (sinPrueba.length > 0) {
      addErr(
        `Archivo(s) de produccion que NINGUNA prueba carga (${sinPrueba.length}): ${sinPrueba.join(', ')}. ` +
          'Con Bun no restan cobertura: son invisibles para el CHECK 6b. Escribe su prueba, o si solo se ' +
          'prueba levantando la aplicacion, agregalo a fueraDeCobertura con su motivo en docs/verifications.md seccion 4.',
      );
    } else {
      ok('Todo archivo de produccion con codigo ejecutable lo carga al menos una prueba.');
    }
  }
}

// ===========================================================================
// CHECK 7 - Recordatorio de Nivel B (informativo, no bloqueante)
//   Evita que [OK] se lea como "probado".
// ===========================================================================
addInfo(
  'Nivel B (NO lo prueba este script): comportamiento contra PostgreSQL real, las migraciones de ' +
    'sql/ aplicadas sobre una base limpia, las restricciones y transacciones del motor, el orden ' +
    'real del middleware y el contrato publicado en /api/docs. Se DECLARA en ' +
    'progress/impl_<name>.md; no se sustituye. Ver docs/verifications.md.',
);

// ===========================================================================
// Resumen + baseline de advertencias
// ===========================================================================
console.log('');
for (const i of infos) console.log(`${C.cyan}[INFO]${C.reset} ${i}`);
for (const a of advertencias) {
  console.log(
    `${C.yellow}[WARN]${C.reset}${a.deuda ? '' : `${C.gray} (entorno)${C.reset}`} ${a.msg}`,
  );
}
for (const e of errores) console.log(`${C.red}[ERR ]${C.reset} ${e}`);

const deuda = advertencias.filter((a) => a.deuda).length;
const baseline = backlog?.rules?.baseline_advertencias;
console.log('');
if (typeof baseline !== 'number') {
  console.log(
    `${C.cyan}[INFO]${C.reset} Advertencias de deuda: ${deuda}. Sin baseline registrado: anotalo en ` +
      'docs/verifications.md seccion 4 y en feature_list.json (rules.baseline_advertencias).',
  );
} else if (deuda > baseline) {
  console.log(
    `${C.yellow}[BASELINE]${C.reset} ${deuda} advertencias de deuda vs. baseline ${baseline}: ` +
      'ALGO NUEVO SE INTRODUJO. Investigalo antes de avanzar (docs/verifications.md seccion 4).',
  );
} else if (deuda < baseline) {
  console.log(
    `${C.yellow}[BASELINE]${C.reset} ${deuda} advertencias de deuda vs. baseline ${baseline}: se resolvio ` +
      'deuda. ACTUALIZA el baseline en docs/verifications.md seccion 4 y en feature_list.json en esta misma pasada.',
  );
} else {
  console.log(
    `${C.green}[BASELINE]${C.reset} ${deuda} advertencias de deuda == baseline ${baseline}.`,
  );
}

console.log('');
if (errores.length > 0) {
  console.log(
    `${C.red}[FAIL]${C.reset} ${errores.length} error(es), ${advertencias.length} advertencia(s). ` +
      'El entorno NO esta listo.',
  );
  process.exit(1);
}
console.log(
  `${C.green}[OK]${C.reset} Entorno integro (Nivel A${SOLO_ESTRUCTURA ? ' parcial' : ''}). ` +
    `${advertencias.length} advertencia(s). Recuerda el Nivel B.`,
);
process.exit(0);
