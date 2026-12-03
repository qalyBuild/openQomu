/**
 * Modo de acceso de la instancia.
 *
 * - `open`: cualquiera con sesión puede crear su espacio y unirse con un
 *   código de invitación. Es el comportamiento por defecto.
 * - `invite_only`: instancia cerrada. Solo entra quien tiene una invitación
 *   ligada a su correo (`accessInvites/{email}`), no existe el onboarding y
 *   los espacios se crean desde la consola de Firebase, no desde la app.
 *
 * El compilado con `VITE_ACCESS_MODE=invite_only` solo cambia la interfaz;
 * el cerramiento real lo aplican las reglas de Firestore leyendo el
 * documento `config/access` (`{ mode: 'invite_only' }`). Despliega ese
 * documento antes de abrir una instancia cerrada a internet.
 */
export type AccessMode = 'open' | 'invite_only'

export const ACCESS_MODE: AccessMode =
  import.meta.env.VITE_ACCESS_MODE === 'invite_only' ? 'invite_only' : 'open'

export function isInviteOnly(): boolean {
  return ACCESS_MODE === 'invite_only'
}
