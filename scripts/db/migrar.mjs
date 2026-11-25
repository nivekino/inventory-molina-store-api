#!/usr/bin/env bun
/**
 * Aplica las migraciones versionadas de sql/ en PostgreSQL. Es el UNICO camino
 * para cambiar el esquema: la aplicacion nunca modifica su propia base al
 * arrancar (ver `synchronize: false` en app.module.ts).
 *
 *   bun run db:migrar                  # aplica las pendientes, en orden
 *   bun run db:migrar --estado         # solo informa; no escribe nada
 *
 * Las variables DB_* salen del entorno, y Bun carga `.env` automaticamente: en
 * desarrollo basta el `.env` de la maquina. Quien necesita que NO se lea (la
 * suite e2e, que trae su propia base) lanza este script con `--no-env-file`.
 *
 * Reglas (la explicacion completa esta en sql/README.md):
 *   - Una migracion es `sql/NNN-descripcion.sql` (tres digitos, minusculas y
 *     guiones). Se aplica UNA vez, en orden de NNN, cada una en su propia
 *     transaccion junto con su registro en `schema_migrations`: o queda aplicada
 *     y registrada, o no queda nada.
 *   - Una migracion aplicada NO se edita. Se guarda su checksum, y si el archivo
 *     cambia despues, este script se detiene: la base y el repositorio ya no
 *     describirian el mismo esquema. El cambio se hace con una migracion NUEVA.
 *   - Una migracion pendiente con numero MENOR que la ultima aplicada tambien
 *     detiene el script: aplicarla fuera de orden produce una base que ninguna
 *     otra maquina reproduce.
 *
 * Mejora respecto a arancode-api (2026-10-06): alla un `001-esquema.sql`
 * idempotente se reaplicaba completo. Funciona mientras todo cambio sea
 * `IF NOT EXISTS`; deja de funcionar con la primera transformacion de datos
 * reales (renombrar, partir una columna), que solo debe correr una vez.
 *
 * Usa el driver `pg` y no el binario `psql`: psql no viene con Bun ni con
 * Docker Desktop, y este repo ya depende de `pg` para la aplicacion.
 *
 * Seguridad de datos: la conexion se arma con las variables DB_* y la contrasena
 * NUNCA se imprime. Los errores de PostgreSQL se reportan con su mensaje, que
 * puede citar un valor: eso va a la consola de quien lo corre, no a un log en
 * disco.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR_SQL = join(ROOT, 'sql');
const SOLO_ESTADO = process.argv.includes('--estado');

/** Nombre canonico de una migracion. Es el mismo patron que permite .gitignore. */
const PATRON_MIGRACION = /^(\d{3})-[a-z0-9]+(?:-[a-z0-9]+)*\.sql$/;

/**
 * Llave del candado consultivo de PostgreSQL. Dos `db:migrar` simultaneos (dos
 * despliegues, o un despliegue y una persona) aplicarian la misma migracion dos
 * veces; con el candado, el segundo espera a que el primero termine.
 */
const LLAVE_DEL_CANDADO = 7_310_042;

const C = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};
const paso = (m) => console.log(`\n${C.cyan}==> ${m}${C.reset}`);
const ok = (m) => console.log(`${C.green}[OK]${C.reset} ${m}`);
const aviso = (m) => console.log(`${C.yellow}[AVISO]${C.reset} ${m}`);
const fallo = (m) => console.log(`${C.red}[FAIL]${C.reset} ${m}`);

/**
 * Checksum del contenido con finales de linea normalizados. `.gitattributes`
 * ya fuerza LF, pero un editor de Windows que guarde en CRLF no debe hacer que
 * una migracion intacta parezca editada.
 */
const checksum = (texto) =>
  createHash('sha256').update(texto.replace(/\r\n/g, '\n'), 'utf8').digest('hex');

const cfg = {
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5433),
  user: process.env.DB_USER ?? 'postgres',
  password: process.env.DB_PASS ?? '',
  database: process.env.DB_NAME ?? 'inventario',
};

// Se reporta a donde se conecta SIN la contrasena: quien corre esto necesita
// confirmar que no le esta pegando a la base equivocada.
console.log(`${C.cyan}== db:migrar${SOLO_ESTADO ? ' --estado' : ''} ==${C.reset}`);
console.log(`${C.gray}Destino: ${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}${C.reset}`);

// ---------------------------------------------------------------------------
// 1. Migraciones en disco
// ---------------------------------------------------------------------------
const enDisco = [];
if (existsSync(DIR_SQL)) {
  for (const archivo of readdirSync(DIR_SQL).sort()) {
    if (!archivo.endsWith('.sql')) continue;
    const m = archivo.match(PATRON_MIGRACION);
    if (!m) {
      aviso(
        `sql/${archivo} no tiene el nombre de una migracion (NNN-descripcion.sql): NO se aplica. ` +
          'Si es un respaldo o un volcado de datos, no pertenece a esta carpeta.',
      );
      continue;
    }
    const sql = readFileSync(join(DIR_SQL, archivo), 'utf8');
    enDisco.push({ version: m[1], archivo, sql, checksum: checksum(sql) });
  }
}
const versiones = new Map();
for (const mig of enDisco) {
  if (versiones.has(mig.version)) {
    fallo(
      `Dos migraciones con el numero ${mig.version}: ${versiones.get(mig.version)} y ${mig.archivo}. ` +
        'Renumera la que todavia no se ha aplicado en ningun lado.',
    );
    process.exit(1);
  }
  versiones.set(mig.version, mig.archivo);
}

// ---------------------------------------------------------------------------
// 2. Conexion
// ---------------------------------------------------------------------------
const cliente = new pg.Client(cfg);
try {
  await cliente.connect();
} catch (e) {
  fallo(`No se pudo conectar a PostgreSQL: ${e.message}`);
  console.log(
    `${C.gray}Revisa las variables DB_HOST/DB_PORT/DB_USER/DB_PASS/DB_NAME, o levanta la base\n` +
      `desechable con: docker compose up -d --wait db${C.reset}`,
  );
  process.exit(1);
}

let salida = 0;
try {
  await cliente.query('SELECT pg_advisory_lock($1)', [LLAVE_DEL_CANDADO]);

  if (!SOLO_ESTADO) {
    await cliente.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text        PRIMARY KEY,
        archivo    text        NOT NULL,
        checksum   text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  const existeTabla = await cliente.query(
    `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS existe`,
  );
  const aplicadas = existeTabla.rows[0]?.existe
    ? (
        await cliente.query(
          'SELECT version, archivo, checksum FROM schema_migrations ORDER BY version',
        )
      ).rows
    : [];

  // -------------------------------------------------------------------------
  // 3. Coherencia entre lo aplicado y lo que hay en disco
  // -------------------------------------------------------------------------
  paso('Coherencia entre la base y sql/');
  const problemas = [];
  for (const a of aplicadas) {
    const local = enDisco.find((m) => m.version === a.version);
    if (!local) {
      problemas.push(
        `La migracion ${a.version} (${a.archivo}) esta aplicada en la base pero ya no existe en sql/. ` +
          'Una migracion aplicada no se borra: el repositorio dejaria de poder reconstruir esta base.',
      );
    } else if (local.checksum !== a.checksum) {
      problemas.push(
        `${local.archivo} CAMBIO despues de aplicarse (checksum distinto). Una migracion aplicada no ` +
          'se edita: revierte el archivo y escribe el cambio en una migracion NUEVA.',
      );
    }
  }
  const ultimaAplicada = aplicadas.at(-1)?.version ?? null;
  const pendientes = enDisco.filter((m) => !aplicadas.some((a) => a.version === m.version));
  for (const p of pendientes) {
    if (ultimaAplicada !== null && p.version < ultimaAplicada) {
      problemas.push(
        `${p.archivo} esta pendiente pero su numero es MENOR que la ultima aplicada (${ultimaAplicada}). ` +
          'Aplicarla fuera de orden produce una base que ninguna otra maquina reproduce: renumerala ' +
          'despues de la ultima.',
      );
    }
  }
  if (problemas.length > 0) {
    for (const p of problemas) fallo(p);
    salida = 1;
  } else {
    ok(
      `${aplicadas.length} aplicada(s), ${pendientes.length} pendiente(s)` +
        `${ultimaAplicada ? `; ultima aplicada: ${ultimaAplicada}` : ''}.`,
    );
  }

  // -------------------------------------------------------------------------
  // 4. Aplicacion
  // -------------------------------------------------------------------------
  if (salida === 0 && SOLO_ESTADO) {
    for (const p of pendientes) console.log(`  pendiente: ${p.archivo}`);
  } else if (salida === 0) {
    if (pendientes.length === 0) {
      ok('Nada que aplicar: la base esta al dia.');
    }
    for (const mig of pendientes) {
      paso(`Aplicando ${mig.archivo}`);
      const inicio = Date.now();
      try {
        await cliente.query('BEGIN');
        // El protocolo de consulta simple de `pg` ejecuta varias sentencias en
        // una llamada, incluidos los bloques DO $...$. No se parte el archivo por
        // ';': partirlo romperia justo esos bloques.
        await cliente.query(mig.sql);
        await cliente.query(
          'INSERT INTO schema_migrations (version, archivo, checksum) VALUES ($1, $2, $3)',
          [mig.version, mig.archivo, mig.checksum],
        );
        await cliente.query('COMMIT');
        ok(`${mig.archivo}: ${((Date.now() - inicio) / 1000).toFixed(1)} s`);
      } catch (e) {
        await cliente.query('ROLLBACK').catch(() => undefined);
        fallo(`PostgreSQL rechazo ${mig.archivo}: ${e.message}`);
        if (e.detail) console.log(`${C.gray}Detalle: ${e.detail}${C.reset}`);
        if (e.hint) console.log(`${C.gray}Sugerencia: ${e.hint}${C.reset}`);
        console.log(
          `${C.gray}La migracion corrio dentro de una transaccion: la base quedo como estaba antes ` +
            `de ${mig.archivo}. Las anteriores siguen aplicadas.${C.reset}`,
        );
        salida = 1;
        break;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. Inventario de tablas (verificacion visible para quien lo corre)
  // -------------------------------------------------------------------------
  if (salida === 0) {
    paso('Tablas en el esquema public');
    const { rows } = await cliente.query(`
      SELECT c.relname AS tabla, c.reltuples::bigint AS filas_aprox
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY 1
    `);
    if (rows.length === 0) console.log('  (ninguna)');
    // Conteo APROXIMADO (estadisticas del planificador): un count(*) por tabla
    // seria exacto y, sobre tablas grandes, lento. Aqui solo se confirma que las
    // tablas existen.
    for (const r of rows) {
      console.log(`  ${r.tabla.padEnd(40)} ~${Math.max(Number(r.filas_aprox), 0)}`);
    }
  }
} finally {
  await cliente.query('SELECT pg_advisory_unlock($1)', [LLAVE_DEL_CANDADO]).catch(() => undefined);
  await cliente.end();
}

console.log('');
if (salida === 0) ok(SOLO_ESTADO ? 'Estado reportado.' : 'Migraciones al dia.');
process.exit(salida);
