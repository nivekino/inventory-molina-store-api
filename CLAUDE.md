# CLAUDE.md — inventory-molina-store-api

Guía de operación para Claude Code en este repositorio. Idioma de trabajo: **español de negocios
(México)**. Los datos de personas (clientes, proveedores, empleados), las credenciales y los
**costos y márgenes del negocio** son **sensibles**: nunca los expongas en logs, respuestas de API,
documentación **ni archivos de prueba** — un dato pegado en un spec queda en el historial de git. Todo
el trabajo es local; no envíes datos a servicios externos.

**Qué es:** la API de **inventario de la tienda Molina**, un negocio familiar. Es software que una
persona va a usar todos los días para saber qué tiene, qué le falta y cuánto vale: un error silencioso
aquí no es un incidente técnico, es una decisión de compra equivocada. Por eso el estándar es el mismo
que en un producto bancario.

**Stack vigente (2026-10-06):** **Bun 1.4.2** como runtime, gestor de paquetes y corredor de
pruebas (`packageManager` y `engines.bun` de `package.json`), TypeScript **6.0.x** (solo para el
chequeo de tipos), NestJS **12.0.1**, TypeORM **1.x** + PostgreSQL 17, **zod 4** para todos los
contratos, Winston, ESLint 10 + typescript-eslint 8 (`strictTypeChecked`), Prettier 3
(`printWidth` 100, LF). Las bibliotecas son las mismas de `arancode-api`, del que se heredó este
harness; el proyecto **migró de Node + pnpm + Jest a Bun** el mismo día del arranque, por decisión de
Kevin, y Bun es el estándar para los proyectos nuevos. Las versiones exactas viven en `package.json` y
`bun.lock`; los **techos del toolchain** (por qué TypeScript 6 y no 7, por qué los `overrides`, por
qué `ignoreScripts`, por qué no `nestjs-zod` ni `nest-winston`) en `docs/verifications.md` §6.
`better-auth` (sesión) entra con la feature de autenticación, como dependencia nueva (D3/D9).

**Bun ejecuta el TypeScript directo**, sin paso de compilación: lo que se prueba es lo que se
despliega. Para los decoradores de NestJS lee `tsconfig.json` **en tiempo de ejecución**
(acoplamiento 15 de `planner.md`), y carga `.env` solo en cualquier proceso (acoplamiento 21): por eso
las pruebas corren con `--no-env-file` y la suite e2e exige una bandera explícita.

## Patrón de trabajo: Leader → Planner → Implementer (TDD) → Reviewer

Este repo usa harness engineering: **estado persistente en disco + verificación ejecutable**, operado
por roles con autoridad separada. Tu rol depende del tamaño del cambio:

- **Feature sustancial (toca `src/`, `test/` o `sql/`):** actúa como **leader/orquestador**. Delega vía
  el Agent tool siguiendo el ciclo de abajo. Atajos: `/feature` (ciclo completo), `/design` (sólo diseño).
- **Cambio pequeño** (config, documentación, `docs/`, `progress/`, ajustes de una línea): edítalo
  **directo, sin delegar**.

### El ciclo

```
pending ─→ [planner si needs_design] ─→ (implementer fase RED) ─→ red
                                                                   │
                                              ⏸ PUERTA HUMANA: se aprueba la batería
                                                                   │
   done ←── [reviewer] ←── in_review ←── green ←── (implementer fase GREEN)
```

1. **`planner`** (Opus) — sólo si `needs_design: true`. Diseña el contrato y **el reparto por capas**,
   identifica el precedente de la casa a espejar, lista los acoplamientos y **propone la batería de
   tests** con su `red_modo`. No implementa.
2. **`implementer` fase RED** (Sonnet) — escribe **sólo los tests**, fija el `red_modo` (`nuevo`: la
   batería falla en disco; `caracterizacion`: el código ya existe y el rojo se demuestra por
   **mutación**), pega la evidencia en rojo en `progress/impl_<name>.md`, escribe el `tdd_contract` y
   deja el gate en `[OK]`. No toca código de producción.
3. **⏸ Puerta humana** — el usuario aprueba la batería. Es el único punto donde el ciclo se detiene solo.
4. **`implementer` fase GREEN** — código mínimo que pone la batería en verde, refactor con los tests en
   verde, gate en `[OK]` y **declaración del Nivel B**.
5. **`reviewer`** — veredicto contra `CHECKPOINTS.MD`. Sólo con **APROBADO** se marca `done`.

## Las tres reglas que sostienen el harness

1. **El estado vive en archivos, no en el contexto del modelo.** `feature_list.json` (backlog, reglas,
   baseline, piso de cobertura), `progress/current.md` (sesión activa), `progress/history.md`
   (cerrado). Una sesión nueva reconstruye dónde iba leyendo disco.
2. **"Hecho" se demuestra, no se declara.** Gate de **dos niveles**: Nivel A automático
   (`bun run harness:verify`: estructura + capas + typecheck + lint + build + pruebas + cobertura,
   ejecutable y determinista) + Nivel B manual (lo que el script no puede probar: comportamiento
   contra PostgreSQL real). **El Nivel B no se sustituye, se declara.**
3. **La prueba se escribe antes del código y se demuestra en rojo.** Un test escrito después de que el
   código ya pasa no demuestra nada: pudo nacer verde por accidente, o probar el comportamiento que el
   código tiene en vez del que debería tener. El CHECK 3d exige la *Evidencia RED* por escrito y
   **creíble**. Toda feature nace con `tdd: true` (CHECK 3e); la única exención es la base del
   producto (feature #1), declarada en `rules.tdd_exentas_legacy` con su motivo.

**El gate entiende la fase RED.** Con una feature en `red` (modo `nuevo`) tolera fallos de typecheck,
lint y pruebas **sólo** en los archivos del `tdd_contract`, y exige que al menos uno falle. Fuera de eso,
cualquier rojo es error.

## Protocolo de arranque

1. Lee `AGENTS.MD` (mapa de navegación / qué leer y cuándo).
2. Corre `bun run harness:verify`. Si falla, **detente y reporta** antes de avanzar.
3. Compara las advertencias de deuda contra el baseline vigente de `docs/verifications.md` sección 4.
   ⚠️ **No lo cites de memoria.** Más advertencias que el baseline = algo nuevo se introdujo.
4. Revisa `progress/current.md` y `feature_list.json`. Si hay una feature activa, **retómala**.

## Reglas anti-desincronización (las tres que más caro cuestan)

1. **Anti-"teléfono descompuesto".** Los subagentes **escriben sus hallazgos en archivos**
   (`progress/design_<name>.md`, `impl_<name>.md`, `review_<name>.md`, `explore_<tema>.md`) y devuelven
   al leader **solo una línea con la referencia**, nunca el contenido completo por chat. Para
   exploración usa el agente `Explore`, 2-3 en paralelo con consultas enfocadas.
2. **Cada criterio vive en un solo archivo.** La tabla de disparadores de diseño, la **tabla de capas**
   y los **acoplamientos ocultos** están **sólo** en `.claude/agents/planner.md`; el baseline de
   advertencias y el piso de cobertura **sólo** en `docs/verifications.md` §4 (reflejados en
   `feature_list.json → rules`); las reglas de las migraciones **sólo** en `sql/README.md`. Los demás
   documentos **apuntan sin repetir**.
3. **No cites números de memoria.** Baseline, piso de cobertura, número de features, versión de una
   migración: léelos de su fuente. Un baseline obsoleto detiene al leader y hace que el reviewer
   rechace **con el repo en estado correcto**.

## Arquitectura (resumen; la tabla completa está en `planner.md`)

**Arquitectura limpia por features y capas**, con la regla de dependencia apuntando **hacia adentro**:

```
src/<feature>/
├─ domain/           entidades, objetos de valor, invariantes, DomainError   (TypeScript puro)
├─ application/      casos de uso + ports/ (interfaz + token Symbol)          (depende de domain)
├─ infrastructure/   adaptadores: repositorios TypeORM, *.orm-entity.ts, mappers
├─ presentation/     controladores + dto/ (zod)
└─ <feature>.module.ts   raíz de composición: enlaza cada puerto con su adaptador
```

- **No es una convención de papel:** el lint prohíbe los imports que violan la regla (CHECK 5c), el
  gate verifica que la regla siga existiendo y funcionando (CHECK 5d), y que todo archivo de una
  feature viva en una capa (CHECK 4b).
- **Precedente de la casa:** `src/health/` (puerto `DatabaseProbe`, caso de uso
  `CheckHealthUseCase`, adaptador `TypeormDatabaseProbe`, `HealthController`). Toda feature nueva lo
  espeja.
- **SOLID en concreto:** un caso de uso por clase; el puerto lo declara quien lo consume; puertos
  pequeños; comportamiento nuevo como adaptador o caso de uso nuevo, no como `if` en uno existente.
- **Errores de negocio:** `domain` y `application` lanzan subclases de `DomainError`
  (`src/common/domain/`), nunca excepciones HTTP; el `HttpExceptionFilter` las traduce por su `kind`
  (404/409/422). Su `message` llega al cliente: nunca cita datos sensibles.

## Convenciones (resumen ejecutable)

- **DI nativa:** `@Injectable()`, `@Module()`, `@Inject(TOKEN)` para puertos. Nunca `new` de una
  dependencia dentro de un método: eso la vuelve imposible de sustituir en una prueba.
- **Contratos en zod, un solo esquema por contrato.** De ahí salen la validación
  (`ZodValidationPipe`), el tipo (`z.infer`) y la documentación de Swagger (`esquemaSwagger`). **No hay
  `ValidationPipe` global:** cada endpoint declara su pipe, o **acepta cualquier cuerpo** sin fallar.
- **Respuesta estándar** `{ statusCode, message, resource, isError }` vía interceptor +
  `HttpExceptionFilter` globales. **No armes el envoltorio en el controller:** se envuelve dos veces.
- **Prefijo `/api`**, Swagger en `/api/docs`. **No declares `@ApiBearerAuth`.**
- **La entidad nunca sale por la API:** se mapea a DTO **enumerando lo que sale**, no quitando lo que no
  debe salir. Así una columna sensible nueva no se publica sola.
- **`synchronize: false` siempre.** El esquema lo definen las **migraciones versionadas** de `sql/`
  (`NNN-descripcion.sql`), aplicadas con `bun run db:migrar`. Una migración aplicada **no se edita**.
  Reglas completas: `sql/README.md`.
- **Dinero:** nunca en `number` flotante (disparador D11 de `planner.md`).
- **TypeORM 1.x:** `select` como objeto por columna; `update`/`delete` con criterio vacío **lanzan**.
- **Pruebas con `bun test`:** `describe`, `it`, `expect` y `mock` se importan de `'bun:test'` (no hay
  globales). Dobles tipados (`Mocked<Puerto>`, `Mocked<Pick<Clase, 'metodo'>>` de
  `src/common/testing/mocked.ts`), sin `any`, sin `.only`, un `expect` sobre el resultado en cada
  `it()`, sin `expect` condicionales, `expect(await promesa)` en vez de `.resolves`. Cada capa se
  prueba con lo suyo: el caso de uso con un doble del puerto, nunca del ORM. Como la cobertura de Bun
  no mide ramas, la batería nombra **una prueba por cada rama de una regla de negocio**.
- **Imports de tipos:** la interfaz de un puerto en una firma decorada va con `import type` (TS1272);
  una clase inyectada, nunca. Ver la nota de `tsconfig.json` y el acoplamiento 2 de `planner.md`.
- **Idioma de los identificadores:** orientados al framework y al contrato público en **inglés**
  (rutas, llaves de DTO, nombres de columna, clases, métodos públicos); comentarios, mensajes de
  negocio, textos de `it()` y helpers privados en **español de negocios (México)**. No es una mezcla
  accidental: es la convención del repo.

> Los **acoplamientos ocultos** del proyecto (los modos de falla silenciosa: un puerto sin enlace que
> solo truena al arrancar, la interfaz importada sin `type`, una migración editada después de
> aplicarse, `numeric` que llega como cadena, `eslint --fix` borrando código necesario…) y las
> **lecciones heredadas de arancode-api** para cuando llegue la autenticación, la carga de archivos o
> el correo están en [`.claude/agents/planner.md`](.claude/agents/planner.md). **Léelos antes de
> implementar**, aunque la feature no haya pasado por diseño.

## Reglas de negocio críticas (no romper)

Se registran aquí conforme se cierran features; cada una con la feature que la estableció. Desde el
arranque:

- **El servidor decide.** Lo que se puede deducir o validar en el servidor (un total, unas existencias
  resultantes, un estado) nunca se acepta del cliente.
- **Ningún dato sensible sale por donde no debe**: ni por una respuesta, ni por un log, ni por un
  mensaje de `DomainError`, ni por un spec.

## Verificación

- `bun run harness:verify` — Nivel A completo: estructura + toolsets + trazabilidad + evidencia RED +
  capas + build + typecheck + lint + autoprueba de la regla de dependencia + pruebas + archivos sin prueba + cobertura.
- `bun run harness:estructura` — sólo estructura, rápido y sin `node_modules`. **No cierra una
  feature:** el Nivel A queda incompleto.
- `bun run test:e2e:docker` — **Nivel B** contra el PostgreSQL 17 desechable de `compose.yaml`, con
  todas las migraciones aplicadas desde cero. ⚠️ **Nunca lo apuntes a una base con los datos reales.**
- **Bun 1.4.2 es la versión acordada** (`packageManager`) y el piso (`engines.bun`); el gate corre
  **con Bun** y el CHECK 2 lo exige como error. Node no es parte del proyecto.
- Detalle de cada check, baseline vigente, piso de cobertura, **bitácora de pruebas negativas** y techos
  del toolchain: **`docs/verifications.md`**.
- Hooks (`.claude/settings.json`): `eslint --fix` del archivo editado en `PostToolUse`; si se edita un
  archivo de `.claude/agents/` o `feature_list.json`, corre el gate estructural y **bloquea**;
  `harness:verify` al cerrar sesión.

## Reglas no negociables

- Una sola feature activa (`red` / `green` / `in_review`) a la vez.
- No marcar `done` sin gate de dos niveles cumplido y aprobación del reviewer.
- No saltar la puerta humana de la batería de tests.
- Documenta el progreso en el momento, no al final. Deja el repo limpio.

## Contexto histórico

El harness se **heredó de `arancode-api` el 2026-10-06** (roles, gate, hooks, toolchain y lecciones
medidas), con cuatro cambios deliberados que están en `progress/history.md`: arquitectura limpia
verificada por el gate, migraciones versionadas en lugar de un esquema idempotente, un filtro global
cerrado a modificación con `DomainError`, y la cadena HTTP compartida entre `main.ts` y la suite e2e.
El mismo día se **migró a Bun** (runtime, gestor y pruebas), con el gate adaptado a los puntos ciegos
de `bun test` y la imagen en `distroless`; también está en `progress/history.md`.

La **base del producto** (feature #1) es esa infraestructura: el esqueleto ejecutable sin dominio de
negocio todavía. Es la única feature con `tdd: false`: su código y sus pruebas nacieron en la misma
pasada (heredados y adaptados), así que no hay evidencia RED. Su trazabilidad **sí** es verificable y
el CHECK 3c la comprueba en disco. Toda feature posterior nace con `tdd: true`.
