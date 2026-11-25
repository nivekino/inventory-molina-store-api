# Bitácora — features cerradas y mantenimientos del harness

Archivo **append-only**. Se escribe al cerrar una feature, moviendo aquí el resumen de
`progress/current.md`. Sirve para no re-litigar decisiones ya tomadas.

---

## 2026-10-06 — Arranque del harness y feature #1: `base_del_producto` → `done`

### El encargo

Kevin pidió copiar el harness de `arancode-api` para esta nueva API —el inventario de la tienda
Molina, un negocio familiar—, con **el mismo stack siempre** y con el foco en **buenas prácticas,
arquitectura limpia y SOLID**, corrigiendo lo que hiciera falta en el camino.

### Lo que se heredó tal cual

Los cuatro roles (`leader`, `planner`, `implementer`, `reviewer`) y su ciclo TDD con puerta humana;
`/feature` y `/design`; el gate de dos niveles con todos sus checks (incluidos el 1b de toolsets, el 3c
de trazabilidad y el 3d de evidencia RED); los hooks; el toolchain completo con sus versiones exactas
(se partió del lockfile de arancode-api para no re-litigar versiones ya verificadas) y la
infraestructura transversal (`ResponseInterceptor`, `HttpExceptionFilter`, `ZodValidationPipe`,
conversor de zod a Swagger, `WinstonLoggerService`, validación del entorno con zod).

### Las decisiones que cambiaron, y por qué

1. **Arquitectura limpia por features y capas, verificada por el gate.** arancode-api usaba
   `controller → service → repositorio de TypeORM` en una carpeta por feature. Aquí cada feature se
   reparte en `domain/`, `application/` (casos de uso + puertos), `infrastructure/` y
   `presentation/`, con la regla de dependencia hacia adentro. No se dejó como convención de papel:
   la hace cumplir el lint (`no-restricted-imports` por capa), el **CHECK 4b** exige que todo archivo
   viva en una capa (sin eso, un archivo suelto escapa a la regla) y el **CHECK 5d** autoprueba la
   regla en cada corrida (sin eso, borrar la regla deja el lint en verde). El precedente de la casa es
   `src/health/`.
2. **`DomainError` y un filtro cerrado a modificación.** El filtro de arancode-api tenía dentro un mapa
   de restricciones del dominio arancelario (`uq_tariffs_code` → "Ya existe un arancel…"): cada feature
   tenía que editar código transversal (viola abierto/cerrado). Ahora el dominio y los casos de uso
   lanzan `DomainError` con un `kind` (404/409/422), los adaptadores traducen sus propias restricciones,
   y el filtro solo conserva la red genérica de PostgreSQL. Además el mensaje de 23503 cubre los dos
   casos reales (referencia inexistente **o** registro que todavía se usa).
3. **Migraciones versionadas en vez de un esquema idempotente.** arancode-api reaplicaba completo un
   `001-esquema.sql` con `IF NOT EXISTS`. Para una base que va a acumular el inventario real, eso deja
   de funcionar con la primera transformación de datos. `scripts/db/migrar.mjs` aplica `sql/NNN-*.sql`
   una vez, en orden, cada una en su transacción con su registro en `schema_migrations`, con checksum
   (una migración aplicada no se edita) y candado consultivo. Reglas en `sql/README.md`.
4. **La cadena HTTP en una sola función.** `configureApp` (`src/app.setup.ts`) la usan `main.ts` y la
   suite e2e; en arancode-api la e2e replicaba el arranque a mano, y una copia del arranque prueba una
   aplicación parecida a la que se despliega, no la misma.

Ajustes menores con el mismo criterio: `SERVICE_NAME` en un solo lugar (log + salud + smoke); los
disparadores de diseño suman **D11 (dinero y cantidades)** y **D12 (dependencia entre features)**,
pensados para una tienda; las lecciones de arancode-api que aún no aplican (better-auth, archivos,
correo, búsqueda sin acentos) quedaron en `planner.md` como *lecciones heredadas*, listas para cuando
llegue cada pieza; el puerto de la base desechable es 5433 para convivir con la de arancode-api.

### Lo que encontró el Nivel B (y ningún spec unitario podía ver)

La primera corrida de `pnpm run test:e2e:docker` falló, y fue la mejor noticia del día:

| Hallazgo | Corrección |
|---|---|
| Una ruta inexistente respondía **404 en HTML** de Express, sin el formato estándar ni el filtro. NestJS 12.0.1 monta su 404 con el prefijo global **tal cual**, y Express 5 no casa `'api'` contra `/api/...`. | `setGlobalPrefix('/api')`; lo fija el caso B2. |
| Un **JSON malformado** respondía el mensaje crudo de V8, que **cita los primeros caracteres del cuerpo** — al cliente y al log en disco. | `manejarErrorDelParser` justo después de los parsers; lo fijan su spec y el caso B5. |
| El log del filtro registraba la ruta **relativa al montaje** y habría escrito la **cadena de consulta** (datos de personas). | `originalUrl` sin consulta, con dos pruebas. |

Revisando a la par se encontraron dos más que venían de arancode-api: el `HEALTHCHECK` del
`Dockerfile` declaraba sano un contenedor con la base caída, y el lockfile heredado tenía **11 avisos
de auditoría** publicados después de que arancode-api midiera 0 (uno crítico en `proxy-addr`). Los dos
quedaron corregidos; el detalle está en `docs/verifications.md` §5.

**Pendiente de comunicar a arancode-api** (no se tocó ese repositorio): medido, hoy tiene **14**
avisos de auditoría (1 crítico); leyendo su código, tiene el mismo `HEALTHCHECK` optimista y, por usar
`setGlobalPrefix('api')` y `express.json()` sobre la misma versión de NestJS, casi seguro el mismo 404
en HTML y el mismo JSON malformado citado en el error — esos dos **no se ejecutaron allá** y hay que
confirmarlos con su propio Nivel B.

### Verificación al cierre

- Nivel A: `pnpm run harness:verify` → `[OK]`, 0 advertencias de deuda, 73 pruebas en 10 suites,
  cobertura 98.23 / 98.38 / 100 / 84.53 sobre un piso de 94 / 94 / 96 / 80.
- Nivel B: 6/6 casos de `test/app.e2e-spec.ts` contra PostgreSQL 17 desechable con
  `pnpm run test:e2e:docker` (migraciones aplicadas desde cero).
- Auditoría: 0 en producción; 1 de desarrollo sin corrección publicada, ignorada de forma explícita.

### Por qué la feature #1 es `tdd: false`

Su código y sus pruebas nacieron en la misma pasada (heredados y adaptados), así que no hay evidencia
RED y no puede producirse retroactivamente; fabricarla sería peor que declararla ausente. Los arreglos
del Nivel B sí se hicieron prueba primero (spec en rojo, luego el código), pero dentro de la misma
pasada de la base. La trazabilidad de sus siete criterios es verificable y el CHECK 3c la comprueba.
Toda feature posterior nace con `tdd: true`.

### Siguiente paso

El backlog de la tienda está vacío a propósito: el negocio lo define Kevin. La primera feature con
dominio servirá además para estrenar el ciclo completo con la puerta humana.

---

## 2026-10-06 — Mantenimiento del harness: migración a Bun

### La decisión

Kevin pidió migrar el inventario a Bun. Antes de tocar nada se midió, sin modificar el repositorio:
72 de 73 pruebas pasaban con `bun test` tal cual, la API arrancaba sobre Bun directo desde el
TypeScript, y la suite e2e pasaba 6/6 (en 1.5 s, contra unos 13 s con Jest). El costo medido: la
cobertura de Bun solo mide **líneas y funciones**, y NestJS no soporta Bun oficialmente. Con eso a la
vista, Kevin eligió **Bun completo** (runtime, gestor de paquetes y corredor de pruebas; fuera Node,
pnpm y Jest) y lo fijó como **estándar para sus proyectos nuevos**.

### Lo que cambió

- `package.json` fija `packageManager: bun@1.4.2` y `engines.bun`; `bun.lock` reemplaza a
  `pnpm-lock.yaml` (migrado conservando las versiones exactas, incluidas las corregidas al arrancar).
  `pnpm-workspace.yaml`, `.npmrc`, `.nvmrc`, `nest-cli.json`, `tsconfig.build.json` y
  `test/jest-e2e.json` se retiraron; `bunfig.toml` concentra las decisiones del gestor.
- Sin paso de compilación: Bun ejecuta `src/` directo, en las pruebas, en la e2e y en la imagen.
- Las pruebas importan de `'bun:test'`; `Mocked<T>` propio porque Bun no publica `jest.Mocked`.
- El gate se adaptó: CHECK 2 exige Bun, CHECK 5 usa `bun build`, CHECK 6 lee el JUnit de Bun y
  compara contra los specs en disco, CHECK 6b mide líneas y funciones desde `lcov.info`, y el CHECK 6c
  es nuevo.
- `Dockerfile` en dos etapas con la imagen de ejecución `distroless` (resolvió la decisión pendiente
  de las vulnerabilidades del sistema operativo); CI sobre `oven-sh/setup-bun`, sin Node.

### Lo que encontró la migración (y no estaba en ningún plan)

| Hallazgo | Corrección |
|---|---|
| `trustedDependencies: []` **no** apaga la lista de confianza por omisión de Bun: el `postinstall` de `@scarf/scarf` (telemetría, entra por `@nestjs/swagger`) **corrió** en la primera instalación y en la reinstalación de verificación. Mandó datos básicos de instalación, nada de la tienda. | `ignoreScripts = true` en `bunfig.toml` (verificado: reinstalado sin correr), `scarfSettings.enabled: false`, y el `Dockerfile` copia `bunfig.toml` antes de instalar. |
| Sin `settings.jest.globalPackage: 'bun:test'`, **ninguna** regla de `eslint-plugin-jest` aplica a las pruebas de Bun y el lint queda en verde. | Ajuste en `eslint.config.mjs`, verificado con prueba negativa. |
| El JUnit de `bun test` **omite** un spec que no carga (y dice `failures="0"`). | El CHECK 6 compara los specs en disco contra el reporte. |
| La cobertura de Bun **no cuenta** los archivos que ningún test carga. | CHECK 6c: todo archivo de producción con código lo carga alguna prueba. |
| Bun carga `.env` solo: la suite e2e podía correr contra la base de un `.env` de desarrollo. | `--no-env-file` en las pruebas y la bandera `E2E_BASE_DESECHABLE=1`. |
| Sin `tsconfig.json` en la imagen, el proceso **muere al cargar** (Bun usa decoradores estándar). | El `Dockerfile` lo copia; documentado como acoplamiento 15. |
| `bun test` corre en UTC. | Acoplamiento 25: las fechas de negocio fijan su zona horaria. |

Todas las comprobaciones están en `docs/verifications.md` §5. Los acoplamientos 15 y 19-26 de
`planner.md` son nuevos o se reescribieron.

### Lo que se perdió, dicho claro

La medición de **ramas** y **sentencias**. No se bajó un piso: dejó de existir la medición. Lo
compensan el CHECK 6c y una regla nueva de la casa: la batería nombra una prueba por cada rama de una
regla de negocio, y el `reviewer` las busca a mano.

### Verificación al cierre

- Nivel A: `bun run harness:verify` → `[OK]`, 0 advertencias de deuda, 73 pruebas en 10 specs,
  cobertura 100 / 100 (líneas/funciones) sobre un piso de 96 / 96. La fase RED se verificó simulando
  una feature en rojo.
- Nivel B: 6/6 con `bun run test:e2e:docker`; *smoke* local de la imagen `distroless` (sana, uid
  65532, sin shell).
- Auditoría: `bun audit` en 0, sin excepciones.

### Pendiente

- Reiniciar VS Code para que los hooks encuentren `bun` en el `PATH` (se instaló con el editor
  abierto).
- CI no ha corrido todavía: el repositorio no se ha publicado.
