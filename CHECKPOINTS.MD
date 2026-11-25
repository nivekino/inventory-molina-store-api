# CHECKPOINTS.MD — Definición de "Hecho"

> Criterios que **toda** feature debe cumplir antes de marcarse `done` en `feature_list.json`. El
> detalle de cada chequeo vive en [docs/verifications.md](docs/verifications.md); este archivo es la
> lista de puertas que el `reviewer` valida. Una feature que no cumple todos los puntos aplicables
> **no se aprueba**.

## Gate de dos niveles (ambos obligatorios)

### Nivel A — automático (`bun run harness:verify` → `[OK]`)

- [ ] El gate termina en `[OK]` (exit 0). **Nunca se cierra una feature con `[FAIL]`.**
- [ ] Una corrida con `--estructura` **no cuenta**: build, typecheck, lint, pruebas y cobertura no se
      ejecutaron.
- [ ] `bun build` acepta y resuelve todo el grafo de `main.ts` (CHECK 5) y `tsc --noEmit` pasa sobre
      `src/` **y** `test/` (CHECK 5b): Bun transpila sin verificar tipos, así que `tsc` es la única
      puerta de tipos, también para los specs y los e2e.
- [ ] `eslint . --max-warnings=0` sin hallazgos (CHECK 5c): reglas `strictTypeChecked` +
      `stylisticTypeChecked`, `eslint-plugin-jest`, Prettier y la **regla de dependencia entre
      capas**. Sin `eslint-disable` nuevos salvo con motivo escrito al lado; nunca para apagar
      `no-unsafe-*`, `no-explicit-any`, `jest/no-conditional-expect` ni `no-restricted-imports`.
- [ ] **La regla de dependencia sigue viva (CHECK 5d):** la autoprueba confirma que los imports
      prohibidos de cada capa fallan y los permitidos pasan.
- [ ] **Arquitectura por capas (CHECK 4b):** todo `.ts` de una feature vive en `domain/`,
      `application/`, `infrastructure/` o `presentation/`, o es su `<feature>.module.ts`.
- [ ] `bun test` pasa al 100% y **todos los specs en disco cargaron** (CHECK 6: el reporte de Bun
      omite en silencio un spec que no carga), la cobertura de líneas y funciones está sobre el piso de
      `rules.cobertura_minima` (CHECK 6b) y **todo archivo de producción con código lo carga alguna
      prueba** (CHECK 6c: Bun no cuenta los archivos que nadie carga). El piso es un **trinquete**: si
      el gate informa holgura, se sube en la misma pasada.
- [ ] **Toolset de los agentes (CHECK 1b):** ningún agente declara `Bash` (aquí el shell se llama
      `PowerShell`; `Bash` deja al agente **sin shell** y sin poder correr este gate), cada rol declara
      los tools que su flujo exige, y ninguno declara los que su rol prohíbe.
- [ ] **Bun en la versión acordada (CHECK 2):** el gate corrió con Bun, en o sobre el piso de
      `engines.bun`. Con Node, o por debajo del piso, el gate es `[FAIL]`, no advertencia.
- [ ] **Una sola feature activa** (`red` / `green` / `in_review`).
- [ ] **Bandera `needs_design` (CHECK 3b):** la feature está clasificada, y si es `true` su motivo
      **cita el disparador** de [`planner.md` §Disparadores](.claude/agents/planner.md) (única fuente de
      verdad) y existe su `progress/design_<name>.md`.
- [ ] **`tdd: true` (CHECK 3e):** toda feature nace así. La única excepción es la lista explícita
      `rules.tdd_exentas_legacy`, con motivo.
- [ ] **Conteo de advertencias de deuda** igual al baseline vigente de
      [docs/verifications.md](docs/verifications.md) sección 4. **Léelo del documento, no de memoria.**
      Advertencias nuevas = **RECHAZADO**, salvo justificación explícita y aceptada.

### Nivel B — manual, contra PostgreSQL real (**declarado**)

- [ ] El caso se ejecutó (o quedó asignado a una persona) con `bun run test:e2e:docker` contra la
      base **desechable**, con todas las migraciones aplicadas desde cero.
- [ ] La declaración —qué caso, qué comando, contra qué base, resultado— quedó escrita en
      `progress/impl_<name>.md`.
- [ ] ⚠️ Requiere **Bun** (la versión de `packageManager`) y Docker: es el mismo piso que el CHECK 2
      exige para el Nivel A. La suite e2e solo corre con `E2E_BASE_DESECHABLE=1`, que pone el script.

**El Nivel B no se sustituye con mocks.** Si un criterio depende de PostgreSQL, de una migración, de
una restricción o transacción del motor, o del enlace puerto → adaptador al arrancar, va en Nivel B —
no simulado con un mock que devuelve lo que conviene.

## Disciplina TDD (lo que distingue esta puerta de una revisión de código normal)

- [ ] **Evidencia RED presente y creíble (CHECK 3d):** `progress/impl_<name>.md` tiene su sección
      *Evidencia RED* con la salida **literal** de `bun test` fallando **antes** de escribir el código.
      Menciona **cada archivo** de la batería y contiene un fallo reconocible (`(fail)`, `N fail`,
      `error: Cannot find module`, `error TSxxxx`). Una salida que no menciona los tests de la feature,
      o que ya venía en verde, **no es evidencia**.
- [ ] **`red_modo` correcto:** `nuevo` si la batería falló en disco; `caracterizacion` si el código ya
      existía y el rojo se demostró por **mutación** (la evidencia describe qué se rompió, qué test cayó
      y el verde tras restaurar; el código de producción quedó idéntico).
- [ ] **El gate entendió la fase RED:** con la feature en `red`, `bun run harness:verify` dio `[OK]`
      tolerando fallos **solo** en los archivos del `tdd_contract` (modo `nuevo`), o todo en verde con la
      mutación documentada (modo `caracterizacion`).
- [ ] **La puerta humana se respetó:** el usuario aprobó la batería de tests en rojo antes de que se
      implementara una sola línea.
- [ ] **Trazabilidad completa (CHECK 3c):** cada criterio de `acceptance` tiene su entrada en
      `tdd_contract`, y el `it()` declarado **existe con ese texto exacto** en el archivo declarado.
- [ ] **Los tests prueban resultado**, no ausencia de excepción. `jest/expect-expect` exige un `expect`
      por test; el `reviewer` exige que sea el `expect` **correcto**.
- [ ] **Cada capa probada con lo suyo:** dominio sin dobles; caso de uso con un doble del **puerto**
      (nunca del ORM); adaptador con un doble mínimo de TypeORM; controlador con un doble del caso de uso.
- [ ] **Dobles tipados** (`Mocked<Puerto>`, `Mocked<Pick<Clase, 'metodo'>>` de
      `src/common/testing/mocked.ts`, o `mock<(a: A) => R>()`), sin `any` ni aserciones a `Mock`.
- [ ] **Una prueba por cada rama de una regla de negocio:** la cobertura de Bun no mide ramas, así
      que un `if` de negocio sin su prueba no baja ningún número. El `reviewer` lo busca a mano.
- [ ] **Ningún criterio en `pendiente`** en una feature `tdd: true`.
- [ ] El refactor se hizo **con la batería en verde**, no antes.

## Arquitectura limpia y convenciones

- [ ] **La lógica de negocio vive en `domain/`**: las invariantes las protege la entidad, no el
      controlador ni el repositorio. Un `if` de negocio en `presentation/` o `infrastructure/` pasa el
      lint y viola la arquitectura.
- [ ] **Un caso de uso por clase** (`*.use-case.ts`, método `execute`), dependiente de **puertos**
      (interfaz + token `Symbol` en `application/ports/`), nunca de TypeORM.
- [ ] **El enlace puerto → adaptador vive solo en el `<feature>.module.ts`** (`useClass`), y el
      Nivel B demostró que la aplicación arranca con él.
- [ ] **Errores de negocio como `DomainError`** con el `kind` correcto; ninguna excepción HTTP en
      `domain/` ni `application/`; ningún dato sensible en su `message`.
- [ ] **Precedente espejado:** la feature sigue la forma de `src/health/` (o del precedente que citó el
      diseño), sin inventar una variante.
- [ ] DI nativa de NestJS (`@Injectable`, `@Module`, `@Inject(TOKEN)`); ningún `new` de una
      dependencia dentro de un método.
- [ ] Contratos declarados con **un solo** esquema de zod: validación (`ZodValidationPipe`), tipo
      (`z.infer`) y Swagger (`esquemaSwagger`) salen de ahí. **No hay pipe global:** cada endpoint
      declara el suyo, o acepta cualquier cuerpo.
- [ ] Endpoints nuevos respetan el prefijo `/api` y están documentados en Swagger (`/api/docs`). **No
      declaran `@ApiBearerAuth`.**
- [ ] **El controller no arma su propio envoltorio de respuesta:** el `ResponseInterceptor` global ya lo
      hace, y hacerlo dos veces produce doble envoltura. Los errores salen por el `HttpExceptionFilter`.
- [ ] **La entidad no sale por la API** (ni la de dominio ni la de persistencia): se mapea a DTO
      enumerando lo que sale.
- [ ] **TypeORM 1.x:** `select` como objeto por columna; ningún `update`/`delete` con criterio que pueda
      quedar vacío (lanza). `bigint`/`numeric` convertidos una sola vez, en el mapper.
- [ ] **Si se tocó el esquema:** existe la **migración nueva** (`sql/NNN-*.sql`) que respalda la entidad
      de persistencia, con restricciones de nombre explícito; **ninguna migración aplicada se editó**;
      el documento dice si transforma datos existentes y cómo llega a producción (`sql/README.md`).
      `synchronize` está apagado **siempre**. Sin esa respuesta → **RECHAZADO**.

## Reglas de negocio (no romper)

- [ ] Las reglas registradas en [`CLAUDE.md` §Reglas de negocio](CLAUDE.md) siguen intactas.
- [ ] **El servidor decide** lo que puede deducir o validar: totales, existencias resultantes, estados.
- [ ] **Dinero y cantidades (D11):** ningún precio, costo o total pasa por `number` flotante.
- [ ] **Autorización (cuando exista):** todo endpoint de escritura declara su rol. Comprobar la sesión
      no es comprobar el rol, y un endpoint abierto por omisión no rompe ningún test.
- [ ] Sin datos sensibles (credenciales, secretos, cadenas de conexión, datos de contacto de personas,
      costos de proveedor) en logs, respuestas de API, documentación **ni archivos de prueba**.
      **Winston escribe a archivo rotado: lo logueado queda en disco**, y un dato pegado en un spec
      queda en el historial de git.

## Apego al diseño (sólo si hubo `progress/design_<name>.md`)

- [ ] La implementación siguió el desglose del [`planner`](.claude/agents/planner.md): mismos contratos,
      mismo reparto por capas, misma batería de tests, mismos acoplamientos atendidos.
- [ ] Las **desviaciones** están documentadas con su motivo en `progress/impl_<name>.md`. Ninguna
      desviación silenciosa en contratos (rutas, llaves de DTO, nombres de columna).
- [ ] Los **PENDIENTES** del diseño se resolvieron con confirmación real, o siguen marcados como tales.
- [ ] La implementación arrancó con el **"go" explícito del usuario**.

## Higiene y cierre

- [ ] Sin código de depuración (`console.log`), `.only`, tests deshabilitados ni TODOs sin contexto
      (CHECK 4).
- [ ] `progress/current.md` actualizado **durante** el trabajo, no al final.
- [ ] Al cerrar: resumen movido a `progress/history.md`, `current.md` reseteado a su plantilla, y el
      gate corrido una vez más en `[OK]`.
- [ ] Si el cambio resolvió una advertencia del baseline o dejó holgura de cobertura, **se actualizó en
      la misma pasada** en [docs/verifications.md](docs/verifications.md) sección 4 **y** en
      `feature_list.json`.
- [ ] Cada criterio de `acceptance` tiene cobertura demostrable (test de Nivel A verificado o Nivel B
      declarado).
- [ ] Veredicto del `reviewer` = **APROBADO**.
