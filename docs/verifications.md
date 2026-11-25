# Verificación — el gate de dos niveles

> **Regla de oro:** el agente no dice "funciona", lo **demuestra**. Y `[OK]` no significa "probado":
> significa "el Nivel A pasó". Lo que el script no puede probar no se sustituye, se **declara**.

Este documento es la **única fuente de verdad** de: qué verifica el gate, qué **no** verifica, cuál es
la **línea base** de advertencias vigente, cuál es el **piso de cobertura**, y qué techos tiene el
toolchain. Los agentes y los slash commands **apuntan aquí y no repiten los números**.

El gate se heredó de `arancode-api` el 2026-10-06, se extendió con dos checks de arquitectura (4b y
5d) y el mismo día se **migró a Bun** (runtime, gestor y corredor de pruebas), con tres checks que
compensan los puntos ciegos de `bun test` (2, 6 y 6c reescritos o nuevos). Las entradas de la bitácora
(§5) marcadas como *heredadas* se midieron en arancode-api y siguen aplicando aquí.

---

## 1. Los dos niveles

### Nivel A — automático (`bun run harness:verify` → `[OK]`)

Ejecutable, determinista, corre en cualquier máquina con la versión de Bun de `packageManager` (y en
CI, `.github/workflows/gate.yml`). Es la puerta que **nunca** se salta. Corre **con Bun**: lanzado
con Node, el CHECK 2 lo rechaza.

```
bun run harness:verify        # Nivel A completo (estructura + capas + build + typecheck + lint + pruebas + cobertura)
bun run harness:estructura    # solo estructura: rápido, no necesita node_modules
```

`--estructura` sirve para **iterar** sobre el andamiaje del harness. **No cierra una feature:** build,
typecheck, lint, pruebas y cobertura no se ejecutaron, así que el Nivel A queda incompleto y el propio
gate lo advierte.

#### El gate entiende la fase RED

En TDD la batería **debe** estar en rojo entre la fase RED y la fase GREEN. Un gate que solo supiera
decir "hay tests fallando → `[FAIL]`" sería inútil durante la mitad del ciclo, y un gate inútil se deja
de correr. Por eso, con la feature activa en estado `red`:

| `red_modo` | Qué espera el gate | Qué sigue siendo error |
|---|---|---|
| **`nuevo`** (por omisión) | Fallos de typecheck, lint y pruebas **solo** en los archivos `nivel: "A"` del `tdd_contract`, y **al menos uno** (un spec de la batería que no carga porque su módulo todavía no existe cuenta como fallo). La cobertura y el CHECK 6c no se evalúan. | Cualquier fallo fuera de esos archivos; una batería completamente verde ("o el test no prueba nada, o el comportamiento ya existía"). |
| **`caracterizacion`** | Todo en verde (el código ya existe). El rojo vive en la *Evidencia RED*, demostrado por **mutación**. | Una evidencia que no describa la mutación (CHECK 3d). |

Fuera de `red` (`green`, `in_review`, sin feature activa) no hay tolerancia alguna. Verificado con
Bun simulando una feature en rojo (§5).

### Nivel B — manual, contra PostgreSQL real (**declarado**, no opcional)

El Nivel A corre con dobles. Hay cosas que por construcción no puede probar, y son justo donde está el
riesgo:

| Qué | Por qué el Nivel A no lo alcanza |
|---|---|
| **Las migraciones sobre una base limpia** | El aplicador y el SQL no pasan por `bun test`. Que el repositorio pueda reconstruir el esquema desde cero solo se prueba aplicándolo. |
| **El enlace puerto → adaptador** | Los specs construyen cada caso de uso con `new` y un doble del puerto. Un `{ provide: TOKEN, useClass }` olvidado compila, pasa todo el Nivel A y truena **al arrancar** (*"Nest can't resolve dependencies"*). |
| **La cadena real de Express** | Los parsers y los middleware de `configureApp` corren **antes** que NestJS. Los dos defectos del 2026-10-06 (§5: el 404 en HTML y el JSON malformado citado en el error) vivían ahí, y ningún spec unitario los podía ver. |
| **La entidad de persistencia contra su migración** | TypeORM no verifica que la clase y la tabla coincidan: una columna mal nombrada es un error **en ejecución**. |
| **Restricciones y transacciones del motor** | `UNIQUE`, `CHECK`, llaves foráneas, `ROLLBACK`: un doble devuelve lo que conviene. |
| **El contrato publicado en `/api/docs`** | Un esquema de zod que no se puede convertir a JSON Schema hace fallar el arranque al construir el documento, no los tests. |
| **La imagen** | Que la imagen `distroless` arranque (necesita `tsconfig.json` junto a `src/`, §5) y responda sana solo se ve construyéndola: `docker-smoke` en CI. |

**Cómo se ejecuta:**

```
bun run test:e2e:docker                                 # en un paso: PostgreSQL 17 desechable + migraciones + e2e + down -v
bun run test:e2e:docker --keep                          # igual, pero deja la base arriba para los casos manuales
docker compose up -d --wait db && bun run db:migrar     # base + esquema, para los casos manuales
docker compose --profile app up -d --build --wait       # además la API en su imagen (PORT=xxxx si el 3000 está ocupado)
docker compose --profile app down -v                    # apaga y borra todo
```

La suite e2e **solo corre con `E2E_BASE_DESECHABLE=1`** (y `DB_*`), que pone el script de arriba y el
job de CI; sin la bandera se omite completa. Es la defensa contra que Bun cargue un `.env` de
desarrollo y la suite ataque una base que no es la desechable (acoplamiento 21 de `planner.md`).

La base de `compose.yaml` vive en **tmpfs**, escucha en el puerto **5433** del host y muere con
`down -v`. La suite no depende de datos previos.

⚠️ **Nunca se apunta el Nivel B a una base con los datos reales de la tienda.** La base desechable nace
vacía por construcción.

**Cómo se declara:** en `progress/impl_<name>.md`, sección *Prueba Nivel B* — qué caso, qué comando,
contra qué base, y el resultado (o el pendiente asignado a una persona). **Sin esa declaración el
reviewer no aprueba**, aunque el Nivel A esté en verde.

---

## 2. Catálogo de checks del Nivel A

| Check | Qué valida | Nivel |
|---|---|---|
| **1 — archivos base** | Existen los archivos del andamiaje (harness + toolchain + aplicador de migraciones + `DomainError`), listados en `ARCHIVOS_BASE` de `verify.mjs`. Si falta uno, el gate no puede garantizar lo que promete. | `ERR` |
| **1b — toolset de subagentes** | Frontmatter de cada agente: prohíbe `Bash` (aquí el shell se llama `PowerShell`), exige los tools que el flujo de cada rol necesita, y **prohíbe** los que su rol no debe tener (`Edit` en `planner`, `reviewer` y `leader`). **La verificación más importante del harness: protege la capacidad de verificar.** | `ERR` |
| **2 — versión de Bun** | El gate corre **con Bun** (con Node → `ERR`), en o sobre `engines.bun`. Otra versión distinta de la de `packageManager` → advertencia de **entorno** (no cuenta para el baseline). | `ERR` / `WARN` |
| **3 — `feature_list.json`** | Estados válidos, **una sola feature activa**, `red_modo` válido, y **reporta el conteo** por estado. | `ERR` |
| **3b — bandera `needs_design`** | Toda feature está clasificada; si es `true`, su motivo **cita el disparador** (`D1`…`D13`) y existe `progress/design_<name>.md` cuando ya salió de `pending`. | `ERR` + `WARN` |
| **3c — trazabilidad criterio ↔ test** | Desde `red`: cada criterio de `acceptance` tiene entrada en `tdd_contract`, y para Nivel A el **texto exacto del `it()` se busca en el archivo declarado**. | `ERR` |
| **3d — evidencia RED creíble** | Desde `red`, features `tdd: true`: `progress/impl_<name>.md` tiene una sección *Evidencia RED* que (a) contiene un fallo reconocible de `bun test` o del compilador (`(fail)`, `N fail`, `Cannot find module`, `error TSxxxx`), (b) **menciona cada archivo** nivel A del contrato, y (c) en `caracterizacion` describe la **mutación**. | `ERR` |
| **3e — TDD obligatorio** | Toda feature tiene `tdd: true`. Única excepción: `rules.tdd_exentas_legacy` (lista explícita `{ id, motivo }`). | `ERR` |
| **4 — higiene de `src/` y `test/`** | Producción sin `console.log`/`console.debug`; `TODO`/`FIXME` (como marcador de comentario) informativos. Pruebas sin `.only(` (**error**) ni `xit`/`.skip(` (deuda). | `ERR` / `WARN` + `INFO` |
| **4b — arquitectura por capas** | Todo `.ts` de `src/<feature>/` vive en `domain/`, `application/`, `infrastructure/` o `presentation/`, o es `<feature>.module.ts`; en la raíz de `src/` solo los archivos de arranque. Cierra el hueco de la regla de dependencia: a un archivo fuera de capa no lo alcanza ninguna restricción del lint. | `ERR` |
| **5 — build** | `bun build src/main.ts`: el transpilador de **Bun** —el mismo que ejecuta la aplicación— acepta todo el código de producción y resuelve cada import. La salida no se despliega. Debe pasar también en RED. | `ERR` |
| **5b — typecheck** | `tsc --noEmit` sobre `tsconfig.json` (src + specs) **y** `test/tsconfig.json` (e2e). Bun transpila sin verificar tipos: es la **única** puerta de tipos. RED-aware. | `ERR` |
| **5c — lint** | `eslint . --max-warnings=0 --format json`, **sin `--fix`** (el gate verifica, no modifica). Incluye la **regla de dependencia entre capas** (`eslint.config.mjs`, sección 3) y las reglas de pruebas sobre `bun:test`. RED-aware. | `ERR` |
| **5d — autoprueba de la regla de dependencia** | Toma la regla `no-restricted-imports` que ESLint **realmente** aplica a un archivo de cada capa y la ejercita con imports conocidos: los prohibidos deben reportarse y los permitidos no. Detecta que alguien borre, apague o rompa la regla con un glob mal escrito — lo que el 5c no puede ver, porque sin regla el lint sigue verde. | `ERR` |
| **6 — pruebas** | `bun test --no-env-file src` con reporte JUnit, para distinguir **dónde** falló cada prueba. Además compara los specs **en disco** contra los del reporte: el JUnit de Bun **omite** un spec que no carga, así que un spec ausente es un spec roto. RED-aware (ver §1). | `ERR` |
| **6b — cobertura mínima** | Suma `coverage/lcov.info` (solo archivos de `src/`) y compara **líneas y funciones** contra `rules.cobertura_minima` (§4). Bun no mide ramas ni sentencias. Trinquete: si la holgura es ≥ 5 puntos, `INFO` para subir el piso. No se evalúa en `red` modo `nuevo`. | `ERR` / `INFO` |
| **6c — ningún archivo sin prueba** | Todo archivo de producción con código ejecutable aparece en el reporte de cobertura. Bun solo mide los archivos que algún test **carga**: un archivo sin pruebas sería invisible para el 6b. Los archivos de solo tipos se reconocen con `Bun.Transpiler` (salida vacía). Fuera: `main.ts`, `app.setup.ts`, `*.module.ts`. No se evalúa en `red` modo `nuevo`. | `ERR` |
| **7 — recordatorio Nivel B** | Línea informativa con lo que el script **no** valida. Evita que `[OK]` se lea como "probado". | `INFO` |
| **baseline** | Compara las advertencias de **deuda** contra §4. No suma a la cuenta: informa. | `WARN` |

### Advertencias de **deuda** vs. de **entorno**

El baseline cuenta **solo la deuda del proyecto**. Las advertencias de entorno o de estado de sesión
(versión de Bun distinta de la acordada, "sin feature activa", "modo `--estructura`") se marcan
`(entorno)` y **no cuentan**.

El motivo es concreto: si contaran, el baseline cambiaría solo por no tener una feature en curso, y un
baseline que se mueve por sí solo es un baseline que nadie lee.

---

## 3. Por qué el baseline vive en un solo lugar

En un harness hermano, `feature_list.json` y la documentación decían **9 advertencias**; los agentes y
el slash command seguían diciendo **6**, citando causas ya resueltas. Con ese número obsoleto el
`leader` se detiene diciendo *"algo nuevo se introdujo"* y el `reviewer` rechaza — **con el repo en
estado correcto**.

**Regla:** el baseline y el piso de cobertura viven en **§4 de este documento** y se reflejan en
`feature_list.json → rules.baseline_advertencias` y `rules.cobertura_minima`. Los agentes los **leen de
aquí**. La instrucción es explícita en las cuatro definiciones de rol: **no los cites de memoria.**

---

## 4. Línea base vigente

**Medida el 2026-10-06**, al cerrar la migración a Bun.

| | |
|---|---|
| **Advertencias de deuda** | **0** |
| **Errores** | 0 |
| **Advertencias de entorno** (no cuentan) | sin feature activa (según el momento del ciclo) |
| **Piso de cobertura** (`rules.cobertura_minima`) | líneas **96** · funciones **96** |
| **Cobertura medida** | líneas **100** · funciones **100** (16 archivos de `src/`; 73 pruebas en 10 specs) |
| **Nivel B** | **6/6** casos de `test/app.e2e-spec.ts` contra PostgreSQL 17 desechable con `bun run test:e2e:docker`, más el *smoke* de la imagen `distroless` en local (sana, uid 65532, sin shell) |
| **Vulnerabilidades de `bun audit`** | **0**, sin excepciones |

### Histórico de la línea base

| Fecha | Cobertura medida | Piso resultante | Motivo |
|---|---|---|---|
| 2026-10-06 | Jest: 98.23 / 98.38 / 100 / 84.53 (líneas/sentencias/funciones/ramas) | 94 / 94 / 96 / 80 | Base del producto (feature #1), sobre Node + Jest. |
| 2026-10-06 | Bun: 100 / 100 (líneas/funciones) | **96 / 96** (líneas/funciones) | Migración a Bun. Bun mide **dos** métricas, y las mide distinto: su conteo de líneas da 100% donde Jest daba 98.23 (cuenta como ejecutables menos líneas). Los pisos de sentencias y ramas **desaparecen porque ya no hay medición**, no porque se hayan bajado; su hueco lo cubren el CHECK 6c y la regla de una prueba por rama de negocio (`CHECKPOINTS.MD`). El piso nuevo queda a menos de 5 puntos de lo medido, como pide el trinquete. |

### Qué queda fuera de la medición, y por qué

| Archivo | Motivo |
|---|---|
| `main.ts`, `app.setup.ts` | Son el arranque y la cadena HTTP: se prueban levantándolos, y eso es Nivel B (la suite e2e usa `configureApp` tal cual). Excluidos en `fueraDeCobertura` de `verify.mjs`. |
| `*.module.ts` | Raíz de composición. Que el enlace puerto → adaptador funcione solo se ve al arrancar (Nivel B). |
| Archivos de solo tipos (`api-response.interface.ts`, `testing/mocked.ts`) | No tienen código ejecutable: Bun no los carga ni hay nada que medir. El CHECK 6c los reconoce por su salida vacía al transpilar. |
| Ramas en general | Bun no las mide. El caso que Jest marcaba sin cubrir en `http-exception.filter.ts` (una `HttpException` cuyo cuerpo es un objeto sin `message`) sigue existiendo como red de seguridad que ninguna pieza produce hoy. |

### Cuando el conteo se mueve

- **Sube** → algo nuevo se introdujo. Investígalo **antes** de avanzar; no lo normalices subiendo el número.
- **Baja** → se resolvió deuda. **Actualiza §4 y `feature_list.json` en la misma pasada**, o el
  siguiente `leader` se detendrá con el repo correcto.
- **Cobertura con holgura ≥ 5 puntos** → sube el piso (`rules.cobertura_minima` y esta tabla). El piso
  es un **trinquete**: solo sube.

---

## 5. Bitácora de pruebas negativas

Un check que nunca se vio fallar no es un check: es una línea de código que se supone que funciona. Aquí
se registra cada verificación que se **rompió a propósito** —o que falló sola por primera vez— para
confirmar que detecta lo que promete.

### Medidas en este repositorio — migración a Bun

| Qué se rompió | Qué debía pasar | Qué pasó | Fecha |
|---|---|---|---|
| Las 73 pruebas existentes, **sin cambios**, con `bun test` | Que pasaran | **72/73.** La que falló afirmaba el texto del mensaje de V8 para un JSON malformado; Bun usa JavaScriptCore (`JSON Parse error: Unexpected identifier "password"`). **También cita el cuerpo**, así que la protección sigue siendo necesaria; la prueba pasó a afirmar la propiedad común, no la redacción de un motor (acoplamiento 24). | 2026-10-06 |
| `trustedDependencies: []` en `package.json`, reinstalando `@scarf/scarf` | Que su `postinstall` no corriera | **Corrió** (`[Scripts] Starting scripts for "@scarf/scarf"`): Bun conserva su lista de confianza **por omisión** y Scarf está en ella. También había corrido en la primera instalación con Bun: mandó a Scarf los datos básicos de instalación (paquete, versión, sistema; nada de la tienda). Con `ignoreScripts = true` en `bunfig.toml` se reinstaló y **no corrió**; además `scarfSettings.enabled: false` en `package.json`. El `Dockerfile` copia `bunfig.toml` antes de instalar, y la construcción de la imagen se verificó sin scripts. | 2026-10-06 |
| Un spec sin `expect`, importando de `bun:test`, con y sin `settings.jest.globalPackage` | Error de `jest/expect-expect` | **Con el ajuste: error. Sin el ajuste: ninguna regla de `eslint-plugin-jest` dijo nada** y el lint quedaba en verde. Medido escribiendo el spec en disco (con una ruta virtual el análisis con tipos no llega a las reglas, y la primera medición dio un falso "nada" en los dos casos). | 2026-10-06 |
| Un spec que importa un módulo inexistente, en el reporte JUnit de `bun test` | Que apareciera como fallo | **Desapareció del reporte**, que incluso decía `failures="0"`; solo la consola mostraba `1 error`. El CHECK 6 compara ahora los specs en disco contra el reporte; con el spec roto el gate dio `[ERR] … no aparece en el reporte: no cargo`. | 2026-10-06 |
| Un archivo de producción sin ninguna prueba | Que bajara la cobertura | **No la bajó:** Bun solo mide los archivos que algún test carga. El CHECK 6c nuevo lo reportó: `[ERR] Archivo(s) de produccion que NINGUNA prueba carga`. | 2026-10-06 |
| El gate lanzado con Node | Rechazo | `[ERR] El gate corrio con Node 24.20.0, no con Bun`. Se vio también **en vivo**: el hook de la sesión todavía decía `node …` y el gate se rechazó a sí mismo hasta que `.claude/settings.json` pasó a `bun`. | 2026-10-06 |
| Una feature simulada en `red` (modo `nuevo`) cuyo spec importa un módulo que aún no existe | `[OK]` tolerando el fallo solo en la batería | **`[OK]`**: tipos, lint y el spec que no carga quedaron tolerados por estar en el `tdd_contract`, y la cobertura y el 6c se pospusieron. El estado se restauró. | 2026-10-06 |
| La imagen **sin `tsconfig.json`** | Que fallara la inyección de dependencias | **Peor: el proceso murió al cargar** `@nestjs/swagger` (`undefined is not an object (evaluating 'descriptor.value')`, salida 1). Sin el archivo, Bun usa decoradores estándar en vez de los *legacy*. Por eso el `Dockerfile` lo copia (acoplamiento 15). | 2026-10-06 |
| La suite e2e con `DB_*` en el entorno pero **sin** `E2E_BASE_DESECHABLE` | Que no corriera | **0 ejecutadas, todas omitidas.** Es el escenario de un `.env` de desarrollo cargado por Bun (acoplamiento 21). | 2026-10-06 |
| `docker compose --profile app up` con el puerto 3000 ocupado por otra aplicación de la máquina | — | El contenedor no pudo publicar el puerto. Se repitió con `PORT=3097` (compose publica `${PORT:-3000}`); la otra aplicación no se tocó. | 2026-10-06 |

### Medidas en este repositorio — arranque del harness (Node + pnpm + Jest)

| Qué se rompió | Qué debía pasar | Qué pasó | Fecha |
|---|---|---|---|
| **Regla de dependencia entre capas**: una feature temporal con siete imports prohibidos y uno permitido | Siete errores y ningún falso positivo | **Confirmado: 7 de 7**, y el permitido pasó. Quedó **permanente** como CHECK 5d (15 casos en cada corrida); sigue pasando sobre Bun. | 2026-10-06 |
| Importar la **interfaz** de un puerto sin `type` en una firma decorada | Error de compilación | **Confirmado: TS1272.** Acoplamiento 2 de `planner.md`. | 2026-10-06 |
| **Primera ejecución del Nivel B**: una ruta inexistente | 404 con el formato estándar de error | **Respondió 404 en HTML** de Express: NestJS 12.0.1 monta su 404 con el prefijo global **tal cual**, y Express 5 nunca casa `'api'` contra `/api/...`. Se corrigió con `setGlobalPrefix('/api')`; lo fija el caso B2 (acoplamiento 19). **arancode-api casi seguro tiene el mismo defecto** (inferido leyendo su código, no ejecutado allá). | 2026-10-06 |
| **Primera ejecución del Nivel B**, JSON malformado | 400 con mensaje de negocio | **Respondió el mensaje crudo del motor, que cita el inicio del cuerpo**, y el filtro lo escribía al log. Se agregó `manejarErrorDelParser`; lo fijan su spec y el caso B5 (acoplamiento 20). | 2026-10-06 |
| El **log del filtro** en esa misma corrida | `GET /api/ruta-que-no-existe -> 404` | Decía `GET /ruta-que-no-existe` (ruta relativa al montaje) y habría escrito la **cadena de consulta**. Ahora registra `originalUrl` sin consulta. | 2026-10-06 |
| El `HEALTHCHECK` heredado del `Dockerfile` | "Sano" solo si la base responde | **Lo declaraba sano con la base caída** (revisaba `r.ok`). Ahora revisa `resource.database === 'up'`. | 2026-10-06 |
| El **CHECK 4** sobre el código heredado | Ningún `TODO` | **Reportó dos falsos**: la palabra en mayúsculas de énfasis en español. Ahora solo reconoce el marcador de comentario. | 2026-10-06 |
| `pnpm audit` con el lockfile heredado | 0 vulnerabilidades | **11** (1 crítica en `proxy-addr`). Se corrigieron subiendo transitivos y el override de `multer`; Bun conservó esas versiones al migrar el lockfile y su auditoría da **0**. **arancode-api tiene 14** (medido). | 2026-10-06 |
| `pnpm install` en Windows (`unrs-resolver`, *"Acceso denegado (os error 5)"*) | Instalar | Falló hasta borrar el paquete a medio importar. **Obsoleto con Bun** (ni pnpm ni Jest, que traía `unrs-resolver`). | 2026-10-06 |

### Heredadas de arancode-api (siguen aplicando)

| Qué se rompió | Qué pasó | Fecha (allá) |
|---|---|---|
| `CORS_ORIGINS=localhost:5173` (sin `http://`) | `z.url()` lo acepta como URL válida. Se endureció a `z.url({ protocol: /^https?$/, hostname: /.+/ })`; aquí lo fija `env.validation.spec.ts`. | 2026-09-10 |
| `n as TipoNumerico` en un bucle aritmético, con `eslint --fix` | El fix **borró** la aserción (`no-unnecessary-type-assertion`) y dejó el archivo sin compilar. El hook `PostToolUse` corre `--fix` en cada guardado. Acoplamiento 13. | 2026-09-10 |
| Dependencia usada en el código pero no declarada (`express`) | Una instalación plana la resolvía por accidente. Aquí la instalación es **aislada** (`linker = "isolated"` en `bunfig.toml`) para que eso sea un error inmediato. | 2026-09-10 |
| `repo.insert({ id, ... })` sobre una `@PrimaryGeneratedColumn` | TypeORM **descarta el id** y la secuencia asigna otro. Lección para cualquier operación de restaurar o deshacer. | 2026-09-18 |
| Un informe calculado sobre el estado previo de un lote | Reportó 0 donde el lote real borraba 106. Lección para cualquier operación masiva con vista previa. | 2026-09-18 |

---

## 6. Techos del toolchain

### 6.1 Bun

**1.4.2**, acordada en `packageManager` (la leen CI con `oven-sh/setup-bun` y, a mano, el
`Dockerfile`) y como piso en `engines.bun`. El CHECK 2 lo verifica como **error**. Moverla toca
`package.json` (los dos campos) y las dos imágenes del `Dockerfile` **en la misma pasada** (D8).

Bun es runtime, gestor de paquetes y corredor de pruebas. Node no es parte del proyecto: los scripts
corren con `bun`, y `[run] bun = true` en `bunfig.toml` hace que `bun run` ejecute con Bun también los
binarios que declaran `#!/usr/bin/env node` (tsc, eslint, prettier).

**Soporte de NestJS:** NestJS no declara soporte oficial para Bun. Lo que sostiene la decisión es
medido, no supuesto: la API arranca y responde igual (Nivel B y *smoke* de la imagen), y el gate, CI y
la imagen corren todos sobre Bun, así que una incompatibilidad futura aparece en el Nivel A o B, no en
producción. Una actualización mayor de NestJS es D9.

### 6.2 TypeScript: 6.0.x, y el techo lo pone el linter

`typescript: ~6.0.3`. Solo verifica tipos (`tsc --noEmit`): Bun transpila por su cuenta. **TypeScript 7
ya existe** y no se puede usar: `typescript-eslint` 8.70.0 declara `typescript >=4.8.4 <6.1.0`, y subir
el compilador deja al linter sin parser. **Condición para subir:** que typescript-eslint publique una
versión que declare `<7.1.0`. (Con Jest había un segundo techo, `ts-jest <7`; ya no aplica.)

Lo mismo con `lib`: solo `ES2024`, sin las entradas `ESNext.*`. Bajo TypeScript 6, `ESNext.Iterator` se
expande a `es2025.iterator` y typescript-eslint 8 no conoce ese valor: falla con *"Invalid value for lib
provided"* en **todos** los archivos.

### 6.3 Auditoría: `overrides` de `package.json`

```json
"overrides": { "multer": "^2.4.0" }
```

- **`multer`**: `@nestjs/platform-express` 12.0.1 lo fija en **2.2.0 exacto** (6 avisos altos), y la
  2.3.0 acumuló uno moderado en 2026-10. Hoy ningún endpoint recibe archivos, pero multer se carga con
  la plataforma de Express de todos modos. Verificado en `bun.lock`: 2.4.0.
- Los transitivos corregidos al arrancar (`proxy-addr` 2.0.8, `moment` 2.31.0, `brace-expansion`) se
  conservaron al migrar el lockfile a `bun.lock`.
- **`bun audit --audit-level=low` da 0, sin excepciones.** La única excepción que había con pnpm
  (`sprintf-js`, sin corrección publicada) llegaba con la cobertura de Jest y desapareció con él.

**Una excepción de auditoría es un aviso concreto con su motivo** (`bun audit --ignore=GHSA-…` en CI y
su renglón aquí), nunca un nivel relajado para todo el árbol: eso escondería el siguiente aviso real.

### 6.4 `nestjs-zod` no se usa

Declara `peerDependencies: { "@nestjs/common": "^10.0.0 || ^11.0.0" }` y este repo corre NestJS 12.
Lo que aporta y aquí se necesita son las treinta líneas de `src/common/pipes/zod-validation.pipe.ts`
más el conversor de `src/common/swagger/zod-swagger.ts`.

### 6.5 `nest-winston` no se usa

Su peer declarado es `@nestjs/common ^5..^11`. El logger es un `WinstonLoggerService` propio en
`src/common/logger/`.

### 6.6 `SchemaObject` de `@nestjs/swagger` no es importable

Vive en `@nestjs/swagger/dist/interfaces/open-api-spec.interface`, y el mapa `exports` del paquete (v12)
solo publica `.` y `./plugin`. El tipo se **deriva** de la firma de `ApiBody`, con un `Extract` porque
`ApiBodyOptions` es una unión.

### 6.7 `bunfig.toml`: decisiones que no las toma la herramienta

| Clave | Qué decide | Qué pasa si se equivoca |
|---|---|---|
| `[install] linker = "isolated"` | Cada paquete ve solo sus dependencias declaradas | Con instalación plana, una dependencia no declarada resuelve por accidente y truena el día que el árbol cambia |
| `[install] ignoreScripts = true` | **Ningún** paquete ejecuta código al instalarse | Bun ejecuta su lista de confianza por omisión, que incluye la telemetría de `@scarf/scarf` (§5). Un paquete que de verdad necesite su script es una decisión D9 con motivo |
| `[run] bun = true` | `bun run` ejecuta con Bun los binarios con `#!/usr/bin/env node` | Las herramientas correrían en Node si está instalado, y el repo dependería en silencio de un segundo runtime |
| `[test] coverageSkipTestFiles = true` | La cobertura mide producción, no los specs | Los specs inflarían el porcentaje |

`bunfig.toml` es archivo base del CHECK 1, y el `Dockerfile` lo copia **antes** de `bun install`.

### 6.8 Imagen del `Dockerfile` — resuelta

La decisión pendiente (vulnerabilidades del **sistema operativo** en `node:24.21.0-bookworm-slim`) se
resolvió al migrar: la imagen de ejecución es **`oven/bun:1.4.2-distroless`**, sin shell ni gestor de
paquetes del sistema, y la instalación ocurre en una etapa `slim` aparte. Corre como **uid 65532**
(`nonroot`), y el healthcheck es forma *exec* con el propio Bun. Verificado en local (§5); el job
`docker-smoke` de CI lo repetirá en cada push, incluida la comprobación de que no corre como root
(todavía no ha corrido: el repositorio no se ha publicado).

---

## 7. Hooks y CI

`.claude/settings.json`:

- **`PostToolUse`** (`Edit|Write|MultiEdit`) → `bun scripts/harness/check-changed.mjs`:
  - `.ts` de `src/`/`test/` o `.mjs` de `scripts/` → `eslint --fix` de ese archivo, **no bloqueante**.
    ⚠️ Ver §5: este fix ha borrado código necesario. La verificación dura es el CHECK 5c.
  - `.claude/agents/*.md` o `feature_list.json` → **gate estructural, bloqueante** (exit 2).
- **`SessionEnd`** → `bun scripts/harness/verify.mjs` completo.
- Los hooks necesitan `bun` en el `PATH` del editor. Si se instaló Bun con el editor abierto, hay que
  reiniciarlo.

`.github/workflows/gate.yml` corre cuatro trabajos independientes, todos sobre Bun y ninguno con Node:
`nivel-a` (el gate), `nivel-b-e2e` (todas las migraciones sobre un PostgreSQL 17 efímero vacío y la
suite e2e con `E2E_BASE_DESECHABLE=1`), `docker-smoke` (construye la imagen `distroless`, migra,
levanta API + base y comprueba `GET /api/` sano, `/api/docs`, el 404 con formato estándar, que el error
no filtre detalle y que el contenedor no corra como root) y `auditoria` (`bun audit`).
