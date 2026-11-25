# Documentación de inventory-molina-store-api

| Documento | Contenido |
|---|---|
| [`verifications.md`](verifications.md) | **El gate de dos niveles del harness:** catálogo de checks (incluido el comportamiento en fase RED y los checks de arquitectura), línea base de advertencias y piso de cobertura vigentes (única fuente de verdad), **bitácora de pruebas negativas** y techos del toolchain. Es la definición operativa de "verificado". |

## Qué NO está aquí

- **Los disparadores de diseño, la tabla de capas y los acoplamientos ocultos** del proyecto (más las
  lecciones heredadas de arancode-api) viven en
  [`../.claude/agents/planner.md`](../.claude/agents/planner.md), que es su única fuente de verdad.
- **Las reglas de las migraciones** viven en [`../sql/README.md`](../sql/README.md).
- **El baseline y el piso de cobertura** se citan solo desde `verifications.md` §4. No los repitas en
  otro documento: una lista repetida en cinco lados se desalinea, y cuando se desalinea el paso deja de
  accionarse aun estando documentado en los cinco.
