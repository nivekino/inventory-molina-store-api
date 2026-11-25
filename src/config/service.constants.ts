/**
 * Nombre del servicio. Viaja en CADA linea de log (`defaultMeta` de winston) y en
 * la respuesta de `GET /api/`, que es lo que reconocen el healthcheck del
 * contenedor y el smoke de CI.
 *
 * Vive en un solo lugar a proposito: con dos copias, un cambio en una dejaria los
 * logs diciendo un nombre y el smoke esperando otro, y el despliegue se marcaria
 * fallido estando sano.
 */
export const SERVICE_NAME = 'inventory-molina-store-api';
