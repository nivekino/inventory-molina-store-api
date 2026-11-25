# syntax=docker/dockerfile:1
#
# Imagen de la API para pruebas de Nivel B y despliegue. Dos etapas:
#   dependencias - `bun install --frozen-lockfile --production` sobre la imagen
#                  slim (tiene shell, la instalacion lo necesita).
#   runtime      - imagen DISTROLESS de Bun: sin shell, sin gestor de paquetes
#                  del sistema, solo el binario de Bun. Es la respuesta a la
#                  decision pendiente de docs/verifications.md seccion 6.8: las
#                  vulnerabilidades que el analisis reportaba eran del sistema
#                  operativo de bookworm-slim, y aqui ese sistema no existe.
#
# NO hay paso de compilacion: Bun ejecuta src/ directamente, con el mismo
# transpilador que usan las pruebas y la suite e2e. Lo que se prueba es lo que se
# despliega.
#
# La version de Bun es la de "packageManager" en package.json (1.4.2). Al
# moverla se cambia aqui, en package.json (packageManager y engines.bun) y CI lo
# toma solo de package.json.
#
# Seguridad de datos: la imagen NO contiene .env, logs, archivos de datos ni
# secretos (ver .dockerignore). Toda la configuracion entra por variables de
# entorno en tiempo de ejecucion.

FROM oven/bun:1.4.2-slim AS dependencias
WORKDIR /app

# ⚠️ `bunfig.toml` ANTES de instalar, y no es opcional: ahi vive
# `ignoreScripts = true`. Sin el, Bun ejecuta los scripts de instalacion de su
# lista de confianza por omision, que incluye la telemetria de `@scarf/scarf`
# (entra por @nestjs/swagger): cada construccion de la imagen mandaria datos a un
# tercero. Medido el 2026-10-06 (docs/verifications.md seccion 5).
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile --production

# winston escribe en ./logs (rotacion diaria). La imagen distroless no tiene
# shell para crear el directorio, asi que se crea aqui y se copia con su dueno.
RUN mkdir -p /app/logs

FROM oven/bun:1.4.2-distroless AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Usuario sin privilegios por NUMERO (el `nonroot` de distroless): no depende de
# que exista una entrada en /etc/passwd.
COPY --from=dependencias --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=dependencias --chown=65532:65532 /app/logs ./logs
COPY --chown=65532:65532 package.json ./

# ⚠️ tsconfig.json NO es solo para el editor: Bun lo lee EN TIEMPO DE EJECUCION
# para transpilar los decoradores con sus metadatos (`emitDecoratorMetadata`).
# Sin el, NestJS no recibe los tipos de los constructores y la inyeccion de
# dependencias no arranca. Verificado con prueba negativa el 2026-10-06
# (docs/verifications.md seccion 5).
COPY --chown=65532:65532 tsconfig.json ./
COPY --chown=65532:65532 src ./src
USER 65532:65532

EXPOSE 3000

# Sin shell en distroless: el healthcheck es forma exec con el propio Bun.
#
# Revisa el CUERPO, no solo el codigo: `GET /api/` responde 200 aunque la base
# este caida (el estado viaja como dato, `resource.database`). Comprobar solo
# `r.ok` declararia "sano" un contenedor que no puede consultar nada. Asi,
# `docker compose --wait` espera a que la API de verdad sirva.
HEALTHCHECK --interval=5s --timeout=3s --start-period=15s --retries=12 \
  CMD ["/usr/local/bin/bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/').then((r) => r.json()).then((b) => process.exit(b && b.resource && b.resource.database === 'up' ? 0 : 1)).catch(() => process.exit(1))"]

# El ENTRYPOINT de la imagen ya es `bun`.
CMD ["src/main.ts"]
