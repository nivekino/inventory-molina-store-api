import { z } from 'zod';

/**
 * Respuesta de `GET /api/`. Es el endpoint que usan el healthcheck del
 * contenedor y el smoke de CI: si cambia su forma, el `Dockerfile` y el job de CI
 * dejan de reconocer una API sana y el despliegue se marca como fallido estando
 * bien.
 *
 * Un solo esquema da la forma, el tipo (`z.infer`) y la documentacion de Swagger
 * (`esquemaSwaggerSalida`).
 */
export const healthSchema = z.object({
  msg: z.string(),
  service: z.string(),
  /** Si la base responde. Es lo que distingue "la API vive" de "la API sirve". */
  database: z.enum(['up', 'down']),
});
export type HealthDto = z.infer<typeof healthSchema>;
