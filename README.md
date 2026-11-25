# inventory-molina-store-api

API de **inventario de la tienda Molina**: el sistema con el que el negocio sabe qué tiene, qué le
falta y cuánto vale.

**NestJS 12 + TypeORM/PostgreSQL sobre Bun**, con **arquitectura limpia por capas** verificada por
el gate y **zod** para todos los contratos. Comparte bibliotecas y harness de ingeniería con
`arancode-api`.

| | |
|---|---|
| **Runtime, gestor y pruebas** | Bun 1.4.2 (fijado en `packageManager` de `package.json`) |
| **Tipos** | TypeScript 6.0 (solo `tsc --noEmit`: Bun ejecuta el TypeScript directo) |
| **Framework** | NestJS 12 · TypeORM 1.x · PostgreSQL 17 |
| **Contratos** | zod 4 — validación, tipos y Swagger salen del mismo esquema |
| **Esquema** | Migraciones SQL versionadas (`sql/`, `bun run db:migrar`) |

---

## Puesta en marcha

```bash
bun install --frozen-lockfile
cp .env.example .env

docker compose up -d --wait db    # PostgreSQL 17 desechable (puerto 5433)
bun run db:migrar                 # aplica las migraciones pendientes
bun run start:dev                 # http://localhost:3000/api/docs
```

La base de `compose.yaml` es **desechable** (vive en memoria y muere con `docker compose down -v`):
sirve para desarrollar y para el Nivel B. No guardes ahí nada que quieras conservar.

---

## Comandos

| Comando | Qué hace |
|---|---|
| `bun run start:dev` | API en modo watch |
| `bun run harness:verify` | **Nivel A completo**: estructura + capas + build + typecheck + lint + pruebas + cobertura |
| `bun run harness:estructura` | Solo estructura (rápido). **No cierra una feature** |
| `bun run test` / `bun run test:cov` | Pruebas unitarias / con cobertura (usa los scripts: ignoran tu `.env`) |
| `bun run test:e2e:docker` | **Nivel B** contra PostgreSQL desechable, con todas las migraciones desde cero |
| `bun run lint` / `lint:check` | Autocorrige / verifica con `--max-warnings=0` |
| `bun run typecheck` | `tsc --noEmit` sobre `src/` **y** `test/` |
| `bun run db:migrar` | Aplica las migraciones pendientes (`--estado` solo informa). Lee tu `.env` |

---

## Arquitectura

```
src/
├─ main.ts              arranque
├─ app.setup.ts         la cadena HTTP (CORS, helmet, parsers, prefijo, Swagger); la usa también la e2e
├─ app.module.ts        raíz de composición: config, TypeORM (synchronize: false), filtro e interceptor globales
├─ config/              esquema de entorno con zod, nombre del servicio
├─ common/              lo transversal: DomainError, filtro, interceptor, errores del parser, pipe de zod,
│                       Swagger, logger, y el tipo Mocked<T> de las pruebas
└─ <feature>/           una carpeta por feature, en capas:
   ├─ domain/           entidades, objetos de valor, invariantes, DomainError       (TypeScript puro)
   ├─ application/      casos de uso + ports/ (interfaces que el caso de uso necesita)
   ├─ infrastructure/   adaptadores: repositorios TypeORM, entidades de persistencia, mappers
   ├─ presentation/     controladores + DTOs de zod
   └─ <feature>.module.ts   enlaza cada puerto con su adaptador
```

La dependencia apunta siempre **hacia adentro** (`presentation`/`infrastructure` → `application` →
`domain`). No es una convención de papel: el lint rechaza los imports que la violan y el gate verifica
que la regla siga existiendo y que todo archivo viva en una capa. El ejemplo de referencia es
`src/health/`.

---

## Documentación

| Documento | Contenido |
|---|---|
| [`CLAUDE.md`](CLAUDE.md) | Rol, patrón de trabajo, arquitectura, convenciones y reglas de negocio críticas |
| [`AGENTS.MD`](AGENTS.MD) | Mapa de navegación: qué leer y cuándo |
| [`CHECKPOINTS.MD`](CHECKPOINTS.MD) | Definición de "Hecho" |
| [`docs/verifications.md`](docs/verifications.md) | El gate de dos niveles, la línea base, la bitácora de pruebas negativas y los techos del toolchain |
| [`.claude/agents/planner.md`](.claude/agents/planner.md) | Disparadores de diseño, tabla de capas y **acoplamientos ocultos** del proyecto |
| [`sql/README.md`](sql/README.md) | Reglas de las migraciones |

---

## Verificación

El repositorio usa un **gate de dos niveles**:

- **Nivel A** (`bun run harness:verify`): automático, determinista, es la puerta que nunca se salta.
- **Nivel B** (`bun run test:e2e:docker`): comportamiento contra PostgreSQL real. No se sustituye con
  mocks; se **declara** en `progress/impl_<name>.md`.

`[OK]` no significa "probado": significa "el Nivel A pasó".
