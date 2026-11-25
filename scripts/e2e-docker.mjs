#!/usr/bin/env bun
/**
 * Nivel B local en un paso: levanta el PostgreSQL DESECHABLE de compose.yaml, le
 * aplica las migraciones, corre la suite e2e (test/app.e2e-spec.ts) contra el y
 * lo apaga borrando sus datos.
 *
 *   bun run test:e2e:docker           # up db -> migrar -> e2e -> down -v
 *   bun run test:e2e:docker --keep    # deja la base arriba para los casos manuales
 *
 * Por que un script y no una linea en package.json: las variables de entorno inline se
 * escriben distinto en PowerShell, cmd y bash, y este repo se opera en los tres (local
 * Windows, git-bash, CI Ubuntu). Aqui se fijan en process.env una sola vez y se heredan a
 * `docker compose` (sustitucion de compose.yaml), al aplicador de migraciones y a `bun test`.
 * Asi la base que se levanta, la que se migra y la que la suite ataca reciben SIEMPRE las
 * mismas credenciales.
 *
 * `E2E_BASE_DESECHABLE=1` es la bandera que habilita la suite (ver test/app.e2e-spec.ts):
 * la pone ESTE script, que acaba de levantar una base vacia, y el job de CI. Los procesos
 * hijos corren con `--no-env-file`: Bun cargaria `.env` solo, y un `.env` de desarrollo no
 * debe decidir contra que base corre la suite.
 *
 * Seguridad de datos: los valores por omision son de un contenedor local que nace vacio y
 * muere al terminar. No son secretos y no se registran en ningun log.
 */
import { spawnSync } from 'node:child_process';

const KEEP = process.argv.includes('--keep');

const env = {
  ...process.env,
  NODE_ENV: 'test',
  E2E_BASE_DESECHABLE: '1',
  DB_HOST: process.env.DB_HOST ?? '127.0.0.1',
  DB_PORT: process.env.DB_PORT ?? '5433',
  DB_USER: process.env.DB_USER ?? 'postgres',
  DB_PASS: process.env.DB_PASS ?? 'solo-local',
  DB_NAME: process.env.DB_NAME ?? 'inventario',
  CORS_ORIGINS: process.env.CORS_ORIGINS ?? 'http://localhost:5173',
};

// Sin `shell: true`: docker se resuelve por PATH en los tres shells, y Bun se lanza por su
// ruta (process.execPath), que con shell se partiria en un espacio.
function correr(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env });
  if (r.error) {
    console.error(`[FAIL] No se pudo ejecutar ${cmd}: ${r.error.message}`);
    return 1;
  }
  return r.status ?? 1;
}

const apagar = () => {
  if (KEEP) {
    console.log('==> --keep: la base sigue arriba. Apagala con `docker compose down -v`.');
  } else {
    console.log('==> docker compose down -v');
    correr('docker', ['compose', 'down', '-v']);
  }
};

console.log('==> docker compose up -d --wait db');
const up = correr('docker', ['compose', 'up', '-d', '--wait', 'db']);
if (up !== 0) {
  console.error('[FAIL] No se pudo levantar PostgreSQL. Esta Docker Desktop encendido?');
  process.exit(up);
}

// Las migraciones PRIMERO. La base de compose.yaml usa tmpfs: nace VACIA cada vez, y ni la
// suite ni la aplicacion crean tablas (`synchronize: false` siempre). Ademas, aplicar TODAS
// las migraciones sobre una base limpia es en si mismo una prueba: demuestra que el
// repositorio puede reconstruir el esquema desde cero.
console.log('==> migraciones sobre la base desechable');
const migrar = correr(process.execPath, ['--no-env-file', 'scripts/db/migrar.mjs']);
if (migrar !== 0) {
  console.error(
    '[FAIL] No se pudieron aplicar las migraciones. La suite no puede correr sin esquema.',
  );
  apagar();
  process.exit(migrar);
}

// Misma invocacion que el script `test:e2e` de package.json.
console.log('==> bun test e2e contra PostgreSQL en ' + env.DB_HOST + ':' + env.DB_PORT);
const pruebas = correr(process.execPath, ['test', '--no-env-file', './test/app.e2e-spec.ts']);

apagar();
process.exit(pruebas);
