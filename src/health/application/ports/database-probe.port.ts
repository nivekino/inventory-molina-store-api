/**
 * Puerto de salida: "¿la base de datos responde?".
 *
 * Lo declara la capa de aplicacion porque es ella quien lo NECESITA (inversion
 * de dependencias): `CheckHealthUseCase` depende de esta interfaz, no de
 * TypeORM. El adaptador que la implementa vive en `infrastructure/` y el modulo
 * los enlaza con el token de abajo.
 *
 * Es el precedente de la casa para todo puerto: interfaz + token `Symbol` en el
 * mismo archivo, y un adaptador por tecnologia.
 */
export interface DatabaseProbe {
  /**
   * `true` si la base contesta una consulta trivial. Nunca lanza: el motivo del
   * fallo cita la cadena de conexion y no debe viajar hacia arriba.
   */
  isReachable(): Promise<boolean>;
}

/**
 * Token de inyeccion del puerto. Un `Symbol` y no una cadena: dos features no
 * pueden chocar por usar el mismo nombre por accidente.
 */
export const DATABASE_PROBE = Symbol('DATABASE_PROBE');
