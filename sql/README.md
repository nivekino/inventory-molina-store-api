# Migraciones del esquema

El esquema de la base lo definen **los archivos de esta carpeta**, no las entidades de TypeORM:
`synchronize` está apagado siempre (ver `src/app.module.ts`). Se aplican con:

```
bun run db:migrar                 # aplica las pendientes, en orden
bun run db:migrar --estado         # solo informa; no escribe nada
```

El aplicador es [`scripts/db/migrar.mjs`](../scripts/db/migrar.mjs) y lleva el registro en la tabla
`schema_migrations` (versión, archivo, checksum, fecha).

## Reglas

| Regla | Por qué |
|---|---|
| El nombre es `NNN-descripcion.sql`: tres dígitos, minúsculas y guiones (`001-productos.sql`). | Es el orden de aplicación, y es el **único** patrón que `.gitignore` deja subir. Cualquier otro `.sql` (un respaldo, un volcado) queda fuera del repositorio y el aplicador lo ignora con un aviso. |
| Una migración **aplicada no se edita ni se borra**. | El aplicador guarda su checksum y se detiene si el archivo cambia: la base y el repositorio ya no describirían el mismo esquema. El cambio va en una migración **nueva**. |
| El número de una migración nueva es **mayor** que el de la última aplicada. | Una migración aplicada fuera de orden produce una base que ninguna otra máquina reproduce. El aplicador la rechaza. |
| **Sin `BEGIN` ni `COMMIT`** dentro del archivo. | El aplicador envuelve cada migración en una transacción junto con su registro: o queda aplicada y registrada, o no queda nada. Un `COMMIT` propio rompería esa garantía a la mitad. |
| Nada que no pueda correr en una transacción (`CREATE INDEX CONCURRENTLY`, `VACUUM`). | Por la regla anterior. Si algún día hace falta, se resuelve con un diseño explícito (disparador D4), no con una excepción silenciosa. |
| **Sin datos reales** en una migración. | Una migración se versiona en git. Los catálogos de arranque (unidades de medida, categorías) sí pueden ir; datos de personas, precios de proveedor o inventario real, nunca. |
| Nombres de tablas y columnas en `snake_case`, restricciones con nombre explícito (`uq_products_sku`, `fk_…`, `ck_…`). | El nombre de la restricción es lo que el adaptador de infraestructura usa para traducir una violación a un `DomainError` con mensaje de negocio. Una restricción con nombre autogenerado no se puede reconocer de forma estable. |

## Cómo llega un cambio a producción

1. Se escribe la migración nueva y se prueba contra la base **desechable** de `compose.yaml`
   (`bun run test:e2e:docker` la aplica desde cero).
2. Se respalda la base real.
3. `bun run db:migrar --estado` contra la base real: confirma qué se va a aplicar.
4. `bun run db:migrar`.

⚠️ La suite e2e **nunca** se apunta a la base real.
